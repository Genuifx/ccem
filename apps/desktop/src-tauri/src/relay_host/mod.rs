//! Self-hosted relay host: the desktop side of the CCEM relay protocol.
//! See `docs/architecture/relay-protocol.md`.
//!
//! Lifecycle: the host connects only when this instance has a relay config
//! that is enabled. Disconnect = stop the IO thread; delete `~/.ccem/relay/`
//! to reset the identity (every device must pair again).

mod connection;
pub mod devices;
mod notifier;
pub mod e2ee;
pub mod pairing;
mod rpc;
pub use rpc::prompt_origin;
pub mod settings;
pub mod route;
mod subscriptions;
pub mod uploads;

use crate::native_runtime::NativeRuntimeManager;
use connection::Outbound;
use devices::{DeviceStore, PairedDevice};
use pairing::{ActivePairing, PairingCheck, PairingView};
use serde::Serialize;
use settings::RelaySettings;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

pub const STATUS_EVENT: &str = "relay-status-changed";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ConnectionState {
    /// This instance has no relay identity directory (named dev instance).
    Unavailable,
    Unconfigured,
    Disconnected,
    Connecting,
    Online,
    Reconnecting,
    Superseded,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceView {
    pub device_id: String,
    pub label: String,
    pub created_at: String,
    pub last_seen_at: Option<String>,
    pub online: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayStatus {
    pub state: ConnectionState,
    pub error: Option<String>,
    pub relay_url: Option<String>,
    pub route: route::RelayRoute,
    pub host_id: Option<String>,
    pub host_label: String,
    pub allow_yolo: bool,
    pub pairing: Option<PairingView>,
    pub devices: Vec<DeviceView>,
}

struct Worker {
    stop: Arc<AtomicBool>,
    tx: Sender<Outbound>,
    join: Option<JoinHandle<()>>,
}

pub struct RelayHostManager {
    dir: Option<PathBuf>,
    settings: Mutex<Option<RelaySettings>>,
    state: Mutex<(ConnectionState, Option<String>)>,
    devices: Mutex<Option<DeviceStore>>,
    online_devices: Mutex<Vec<String>>,
    pairing: Mutex<Option<ActivePairing>>,
    worker: Mutex<Option<Worker>>,
    app: Mutex<Option<AppHandle>>,
    pub(crate) idempotency: rpc::IdempotencyCache,
}

impl RelayHostManager {
    pub fn new() -> Self {
        Self::with_dir(settings::resolve_host_dir())
    }

    pub fn with_dir(dir: Option<PathBuf>) -> Self {
        let loaded = dir.as_deref().and_then(|dir| match settings::load(dir) {
            Ok(loaded) => Some(loaded),
            Err(error) => {
                eprintln!("[relay] failed to load relay settings: {error}");
                None
            }
        });
        let devices = dir.as_deref().map(DeviceStore::open);
        let initial = match (&dir, &loaded) {
            (None, _) => ConnectionState::Unavailable,
            (Some(_), Some(s)) if s.is_configured() => ConnectionState::Disconnected,
            _ => ConnectionState::Unconfigured,
        };
        Self {
            dir,
            settings: Mutex::new(loaded),
            state: Mutex::new((initial, None)),
            devices: Mutex::new(devices),
            online_devices: Mutex::new(Vec::new()),
            pairing: Mutex::new(None),
            worker: Mutex::new(None),
            app: Mutex::new(None),
            idempotency: rpc::IdempotencyCache::default(),
        }
    }

    /// Called from app setup: connect if this instance was left enabled.
    pub fn start_if_enabled(self: &Arc<Self>, app: AppHandle) {
        *self.app.lock().unwrap() = Some(app.clone());
        let enabled = self
            .settings_snapshot()
            .is_some_and(|s| s.enabled && s.is_configured());
        if enabled {
            self.spawn_worker(app);
        }
    }

    pub fn settings_snapshot(&self) -> Option<RelaySettings> {
        self.settings.lock().ok()?.clone()
    }

    pub(crate) fn native_runtime(&self) -> Option<Arc<NativeRuntimeManager>> {
        let app = self.app.lock().ok()?.clone()?;
        app.try_state::<Arc<NativeRuntimeManager>>().map(|s| s.inner().clone())
    }

    fn require_dir(&self) -> Result<PathBuf, String> {
        self.dir.clone().ok_or_else(|| "RELAY_UNAVAILABLE_IN_DEV_INSTANCE".to_string())
    }

    pub fn host_label(&self) -> String {
        self.settings_snapshot().map(|s| s.label).unwrap_or_default()
    }

    pub fn allow_yolo(&self) -> bool {
        self.settings_snapshot().is_some_and(|s| s.allow_yolo)
    }

    pub(crate) fn set_state(&self, state: ConnectionState, error: Option<String>) {
        if let Ok(mut guard) = self.state.lock() {
            *guard = (state, error);
        }
        if state != ConnectionState::Online {
            self.set_online_devices(Vec::new());
        }
        self.emit_status();
    }

    pub(crate) fn set_online_devices(&self, ids: Vec<String>) {
        if let Ok(mut guard) = self.online_devices.lock() {
            if *guard == ids {
                return;
            }
            *guard = ids;
        }
        self.emit_status();
    }

    fn emit_status(&self) {
        let app = self.app.lock().ok().and_then(|a| a.clone());
        if let Some(app) = app {
            let _ = app.emit(STATUS_EVENT, self.status());
        }
    }

    pub fn status(&self) -> RelayStatus {
        let settings = self.settings_snapshot();
        let (state, error) = self.state.lock().map(|g| g.clone()).unwrap_or((ConnectionState::Error, None));
        let online = self.online_devices.lock().map(|g| g.clone()).unwrap_or_default();
        let now = chrono::Utc::now().timestamp_millis();
        let pairing = {
            let mut slot = self.pairing.lock().unwrap();
            if slot.as_ref().is_some_and(|p| p.expired(now)) || state != ConnectionState::Online {
                *slot = None;
            }
            slot.as_ref().map(ActivePairing::view)
        };
        let devices = self
            .devices
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(DeviceStore::active))
            .unwrap_or_default()
            .into_iter()
            .map(|d: PairedDevice| DeviceView {
                online: online.contains(&d.device_id),
                device_id: d.device_id,
                label: d.label,
                created_at: d.created_at,
                last_seen_at: d.last_seen_at,
            })
            .collect();
        RelayStatus {
            state,
            error,
            route: settings.as_ref().map(|s| s.route.clone()).unwrap_or_default(),
            relay_url: settings.as_ref().and_then(|s| s.relay_origin.clone()),
            host_id: settings.as_ref().map(|s| e2ee::host_id_from_public_key(&s.host_key.public)),
            host_label: settings.as_ref().map(|s| s.label.clone()).unwrap_or_default(),
            allow_yolo: settings.as_ref().is_some_and(|s| s.allow_yolo),
            pairing,
            devices,
        }
    }

    fn spawn_worker(self: &Arc<Self>, app: AppHandle) {
        self.stop_worker();
        // A route change must not expose pairing until the new socket authenticates.
        self.set_state(ConnectionState::Connecting, None);
        let stop = Arc::new(AtomicBool::new(false));
        let (tx, rx) = mpsc::channel();
        let manager = Arc::clone(self);
        let stop_for_thread = Arc::clone(&stop);
        let tx_for_thread = tx.clone();
        let join = std::thread::Builder::new()
            .name("ccem-relay-host".into())
            .spawn(move || connection::run(manager, app, stop_for_thread, rx, tx_for_thread))
            .ok();
        *self.worker.lock().unwrap() = Some(Worker { stop, tx, join });
    }

    fn stop_worker(&self) {
        let worker = self.worker.lock().unwrap().take();
        if let Some(mut worker) = worker {
            worker.stop.store(true, Ordering::SeqCst);
            if let Some(join) = worker.join.take() {
                let _ = join.join();
            }
        }
        *self.pairing.lock().unwrap() = None;
    }

    fn sender(&self) -> Option<Sender<Outbound>> {
        self.worker.lock().ok()?.as_ref().map(|w| w.tx.clone())
    }

    pub fn shutdown(&self) {
        self.stop_worker();
    }

    pub fn configure(self: &Arc<Self>, app: AppHandle, relay_url: &str, owner_token: &str, label: Option<String>, route: Option<route::RelayRoute>) -> Result<RelayStatus, String> {
        let dir = self.require_dir()?;
        let origin = settings::normalize_relay_origin(relay_url)?;
        settings::require_secure_origin(&origin)?;
        let mut next = self.settings_snapshot().map(Ok).unwrap_or_else(|| settings::load(&dir))?;
        // An empty token reconnects with the stored one (the UI never reads it back).
        let token = match owner_token.trim() {
            "" => next.owner_token.clone().filter(|t| !t.is_empty()).ok_or("RELAY_TOKEN_REQUIRED")?,
            token => token.to_string(),
        };
        next.route = route.unwrap_or_default().validate(&origin)?;
        next.relay_origin = Some(origin);
        next.owner_token = Some(token);
        if let Some(label) = label.map(|l| l.trim().to_string()).filter(|l| !l.is_empty()) {
            next.label = label;
        }
        next.enabled = true;
        settings::save(&dir, &next)?;
        *self.settings.lock().unwrap() = Some(next);
        *self.app.lock().unwrap() = Some(app.clone());
        // A config change invalidates any QR code currently on screen.
        self.spawn_worker(app);
        Ok(self.status())
    }

    pub fn update_preferences(&self, label: Option<String>, allow_yolo: Option<bool>) -> Result<RelayStatus, String> {
        let dir = self.require_dir()?;
        let mut next = self.settings_snapshot().ok_or("RELAY_UNCONFIGURED")?;
        if let Some(label) = label.map(|l| l.trim().chars().take(60).collect::<String>()).filter(|l| !l.is_empty()) {
            next.label = label;
        }
        if let Some(allow_yolo) = allow_yolo {
            next.allow_yolo = allow_yolo;
        }
        settings::save(&dir, &next)?;
        *self.settings.lock().unwrap() = Some(next);
        self.emit_status();
        Ok(self.status())
    }

    pub fn disconnect(&self) -> Result<RelayStatus, String> {
        let dir = self.require_dir()?;
        self.stop_worker();
        if let Some(mut next) = self.settings_snapshot() {
            next.enabled = false;
            settings::save(&dir, &next)?;
            *self.settings.lock().unwrap() = Some(next);
        }
        let state = if self.settings_snapshot().is_some_and(|s| s.is_configured()) {
            ConnectionState::Disconnected
        } else {
            ConnectionState::Unconfigured
        };
        self.set_state(state, None);
        Ok(self.status())
    }

    pub fn create_pairing(&self) -> Result<RelayStatus, String> {
        let settings = self.settings_snapshot().ok_or("RELAY_UNCONFIGURED")?;
        let origin = settings.relay_origin.clone().ok_or("RELAY_UNCONFIGURED")?;
        let tx = self.sender().ok_or("RELAY_OFFLINE")?;
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send(Outbound::InviteCreate { reply: reply_tx }).map_err(|_| "RELAY_OFFLINE".to_string())?;
        let (invite_token, expires_at) = reply_rx
            .recv_timeout(Duration::from_secs(10))
            .map_err(|_| "RELAY_TIMEOUT".to_string())??;
        let host_public = e2ee::b64(&settings.host_key.public);
        let host_id = e2ee::host_id_from_public_key(&settings.host_key.public);
        *self.pairing.lock().unwrap() = Some(ActivePairing::new(&origin, &host_id, &settings.label, &host_public, invite_token, expires_at));
        self.emit_status();
        Ok(self.status())
    }

    pub fn cancel_pairing(&self) -> RelayStatus {
        *self.pairing.lock().unwrap() = None;
        self.emit_status();
        self.status()
    }

    pub(crate) fn clear_pairing(&self) {
        *self.pairing.lock().unwrap() = None;
        self.emit_status();
    }

    pub(crate) fn check_pairing_code(&self, code: &str, now_ms: i64) -> PairingCheck {
        let result = pairing::check_code(&mut self.pairing.lock().unwrap(), code, now_ms);
        if matches!(result, PairingCheck::Exhausted) {
            self.emit_status();
        }
        result
    }

    pub fn revoke_device(&self, device_id: &str) -> Result<RelayStatus, String> {
        {
            let mut guard = self.devices.lock().unwrap();
            let store = guard.as_mut().ok_or("RELAY_UNAVAILABLE_IN_DEV_INSTANCE")?;
            if !store.revoke(device_id)? {
                return Err("DEVICE_NOT_FOUND".into());
            }
        }
        // Local revocation already blocks E2EE resume; tell the relay if we can,
        // otherwise the outbox is flushed on the next connection.
        if let Some(tx) = self.sender() {
            let _ = tx.send(Outbound::Revoke { device_id: device_id.to_string() });
        }
        self.emit_status();
        Ok(self.status())
    }

    pub(crate) fn add_device(&self, device_id: &str, label: &str, public_key: &str) -> Result<(), String> {
        let mut guard = self.devices.lock().unwrap();
        guard.as_mut().ok_or("RELAY_UNAVAILABLE_IN_DEV_INSTANCE")?.add(device_id, label, public_key)
    }

    pub(crate) fn active_device_ids(&self) -> Vec<String> {
        self.devices
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|s| s.active().into_iter().map(|d| d.device_id).collect()))
            .unwrap_or_default()
    }

    pub(crate) fn device_public_key(&self, device_id: &str) -> Option<String> {
        self.devices.lock().ok()?.as_ref()?.get_active(device_id).map(|d| d.public_key.clone())
    }

    pub(crate) fn device_label(&self, device_id: &str) -> Option<String> {
        self.devices.lock().ok()?.as_ref()?.get_active(device_id).map(|d| d.label.clone())
    }

    pub(crate) fn is_device_revoked(&self, device_id: &str) -> bool {
        self.devices.lock().ok().and_then(|g| g.as_ref().map(|s| s.is_revoked(device_id))).unwrap_or(false)
    }

    pub(crate) fn touch_device(&self, device_id: &str) {
        if let Some(store) = self.devices.lock().unwrap().as_mut() {
            store.touch(device_id);
        }
    }

    pub(crate) fn revoke_outbox(&self) -> Vec<String> {
        self.devices.lock().ok().and_then(|g| g.as_ref().map(DeviceStore::revoke_outbox)).unwrap_or_default()
    }

    pub(crate) fn revoke_delivered(&self, device_id: &str) {
        if let Some(store) = self.devices.lock().unwrap().as_mut() {
            store.revoke_delivered(device_id);
        }
    }
}

// ---- Tauri commands ----

#[tauri::command]
pub fn relay_get_status(manager: State<'_, Arc<RelayHostManager>>) -> RelayStatus {
    manager.status()
}

#[tauri::command]
pub async fn relay_configure(
    app: AppHandle,
    manager: State<'_, Arc<RelayHostManager>>,
    relay_url: String,
    owner_token: String,
    route: Option<route::RelayRoute>,
    label: Option<String>,
) -> Result<RelayStatus, String> {
    let manager = Arc::clone(manager.inner());
    tauri::async_runtime::spawn_blocking(move || manager.configure(app, &relay_url, &owner_token, label, route))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn relay_disconnect(manager: State<'_, Arc<RelayHostManager>>) -> Result<RelayStatus, String> {
    let manager = Arc::clone(manager.inner());
    tauri::async_runtime::spawn_blocking(move || manager.disconnect())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn relay_create_pairing(manager: State<'_, Arc<RelayHostManager>>) -> Result<RelayStatus, String> {
    let manager = Arc::clone(manager.inner());
    tauri::async_runtime::spawn_blocking(move || manager.create_pairing())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn relay_cancel_pairing(manager: State<'_, Arc<RelayHostManager>>) -> RelayStatus {
    manager.cancel_pairing()
}

#[tauri::command]
pub fn relay_list_devices(manager: State<'_, Arc<RelayHostManager>>) -> Vec<DeviceView> {
    manager.status().devices
}

#[tauri::command]
pub fn relay_revoke_device(manager: State<'_, Arc<RelayHostManager>>, device_id: String) -> Result<RelayStatus, String> {
    manager.revoke_device(&device_id)
}

#[tauri::command]
pub fn relay_update_preferences(
    manager: State<'_, Arc<RelayHostManager>>,
    label: Option<String>,
    allow_yolo: Option<bool>,
) -> Result<RelayStatus, String> {
    manager.update_preferences(label, allow_yolo)
}
