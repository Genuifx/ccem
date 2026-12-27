//! CCEM owns workspace policy, confirmations, operation state and the durable outbox.
mod bot_sessions;
mod connection_config;
mod conversation;
mod cron_notifications;
mod poll;
mod process;
mod session_handoff;
mod setup;
mod startup;
mod store;
#[cfg(test)]
pub(crate) mod test_support;
#[cfg(test)]
mod tests;

use crate::{
    config::{self, EnvironmentMutationCoordinator},
    crypto,
    external_control::ExternalControlManager,
    hermes_installer::{HermesInstaller, HermesRuntimeLease},
    native_runtime::{NativeRuntimeManager, NativeSessionSummary},
    remote_bridge::project_batch,
};
use process::GatewayProcess;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    thread,
    time::Duration,
};
use store::{
    digest, now, random_id, sanitize_bot_profile, BotProfile, ConnectionRecord, Delivery, Route,
    Source, Store,
};
use tauri::{AppHandle, Manager};

struct OwnedGateway {
    process: Arc<GatewayProcess>,
    token: String,
    _lease: HermesRuntimeLease,
}
impl Drop for OwnedGateway {
    fn drop(&mut self) {
        // Request clones may outlive the owner. Reap the child before releasing its lease.
        self.process.stop();
    }
}
pub struct HermesBridgeManager {
    root: PathBuf,
    pub installer: HermesInstaller,
    store: Mutex<Option<Store>>,
    discovery: Mutex<Option<OwnedGateway>>,
    gateways: Mutex<HashMap<String, OwnedGateway>>,
    connection_errors: Mutex<HashMap<String, String>>,
    failures: Mutex<HashMap<String, u32>>,
    polling: Mutex<HashSet<String>>,
    lifecycle: Mutex<()>,
    startup: startup::StartupQueue,
    native: Arc<NativeRuntimeManager>,
    environment: Arc<EnvironmentMutationCoordinator>,
    shutdown: AtomicBool,
    install_requested: AtomicBool,
    install_cancelled: AtomicBool,
    runtime_removing: AtomicBool,
    last_error: Mutex<Option<String>>,
    setup: Mutex<Option<setup::Setup>>,
    setup_workers: AtomicUsize,
    presented_inputs: Mutex<HashMap<String, conversation::PresentedInput>>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BridgeParams {
    source: Source,
    #[serde(default)]
    source_message_id: Option<String>,
    #[serde(default)]
    runtime_id: Option<String>,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    challenge: Option<String>,
    #[serde(default)]
    operation_id: Option<String>,
    #[serde(default)]
    cursor: Option<u64>,
    #[serde(default)]
    conversation_scope: Option<String>,
    #[serde(default)]
    delivery_key: Option<String>,
    #[serde(default)]
    received_at_ns: Option<u64>,
}

impl HermesBridgeManager {
    pub fn new(
        native: Arc<NativeRuntimeManager>,
        environment: Arc<EnvironmentMutationCoordinator>,
    ) -> Self {
        let root = config::get_ccem_dir().join("hermes");
        #[cfg(debug_assertions)]
        let root = std::env::var_os("CCEM_HERMES_STATE_DIR")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .unwrap_or(root);
        Self {
            installer: HermesInstaller::new(root.join("runtime")),
            root,
            store: Mutex::new(None),
            discovery: Mutex::new(None),
            gateways: Mutex::new(HashMap::new()),
            connection_errors: Mutex::new(HashMap::new()),
            failures: Mutex::new(HashMap::new()),
            polling: Mutex::new(HashSet::new()),
            lifecycle: Mutex::new(()),
            startup: startup::StartupQueue::default(),
            native,
            environment,
            shutdown: AtomicBool::new(false),
            install_requested: AtomicBool::new(false),
            install_cancelled: AtomicBool::new(false),
            runtime_removing: AtomicBool::new(false),
            last_error: Mutex::new(None),
            setup: Mutex::new(None),
            setup_workers: AtomicUsize::new(0),
            presented_inputs: Mutex::new(HashMap::new()),
        }
    }
    fn with_store<T>(&self, f: impl FnOnce(&mut Store) -> Result<T, String>) -> Result<T, String> {
        let mut store = self.store.lock().map_err(|_| "bridge_lock_poisoned")?;
        if store.is_none() {
            *store = Some(Store::open(&self.root)?)
        }
        f(store.as_mut().expect("initialized"))
    }
    fn account_for_token(&self, header: &str) -> Option<String> {
        let gateways = self.gateways.lock().unwrap();
        resolve_bearer(
            header,
            gateways
                .iter()
                .filter(|(_, g)| g.process.alive())
                .map(|(account, g)| (account.as_str(), g.token.as_str())),
        )
    }
    pub fn authorized_token(&self, header: &str) -> bool {
        self.account_for_token(header).is_some()
    }
    pub fn status(&self) -> Value {
        let mut gateway = self
            .host_process()
            .ok()
            .map(|p| p.snapshot())
            .unwrap_or(json!({"state":"stopped","platforms":[]}));
        if let Some(object) = gateway.as_object_mut() {
            object.remove("pending");
            object.remove("pairing");
        }
        if self.startup.discovery_pending() {
            gateway["state"] = json!("starting");
        }
        if let Some(error) = self.last_error.lock().unwrap().as_ref() {
            gateway["error"] = json!(error);
        }
        let mut result = json!({"installer":self.installer.status(),"gateway":gateway,"connections":[],"pending":[],"pairing":null,"routes":[],"operations":[],"deliveries":[],"workspaces":[],"setup":self.setup_snapshot()});
        if self.install_requested.load(Ordering::Acquire)
            && !self.runtime_removing.load(Ordering::Acquire)
            && ["not_installed", "installed", "error"]
                .contains(&result["installer"]["state"].as_str().unwrap_or(""))
        {
            result["installer"]["state"] = json!("checking");
        }
        if self.root.join("bridge.sqlite3").exists() {
            let live_snapshots: HashMap<String, Value> = self
                .gateways
                .lock()
                .unwrap()
                .iter()
                .map(|(acc, g)| (acc.clone(), g.process.snapshot()))
                .collect();
            let mut custom_avatars = HashSet::new();
            let records = self.with_store(|s| {
                let routes = s.routes()?;
                let conns = s.connections()?;
                let mut profiles = HashMap::new();
                for conn in &conns {
                    if s.custom_avatar(&conn.account_ref)?.is_some() {
                        custom_avatars.insert(conn.account_ref.clone());
                    }
                    let profile = resolve_bot_profile_in_store(
                        s,
                        conn,
                        live_snapshots.get(&conn.account_ref),
                    );
                    profiles.insert(conn.account_ref.clone(), profile);
                }
                result["operations"] = json!(s.operations()?.into_iter().take(30).map(|op| {
                    let route = routes.iter().find(|r| r.id == op.route_id);
                    let account = route.map(|r| &r.source.account_ref);
                    let conn = account.and_then(|acc| conns.iter().find(|c| &c.account_ref == acc));
                    let session_title = self.native.get_session_summary(&op.runtime_id).ok().flatten().and_then(|sum| sum.display_title);
                    json!({
                        "id": op.id,
                        "accountRef": account,
                        "botLabel": conn.map(|c| effective_bot_label(c, profiles.get(&c.account_ref))),
                        "platform": conn.map(|c| &c.platform).or_else(|| route.map(|r| &r.source.platform)),
                        "runtimeId": op.runtime_id,
                        "sessionTitle": session_title,
                        "state": op.state,
                        "detail": op.detail,
                        "updatedAt": op.updated_at
                    })
                }).collect::<Vec<_>>());
                result["routes"] = json!(routes);
                result["deliveries"] = json!(s.deliveries()?.into_iter().take(30).map(|d| {
                    let route = routes.iter().find(|r| r.id == d.route_id);
                    let conn = route.and_then(|r| conns.iter().find(|c| c.account_ref == r.source.account_ref));
                    let preview = if d.confirmation_preview.is_some() {
                        d.text.lines().next().unwrap_or("待确认操作预览").chars().take(80).collect::<String>()
                    } else {
                        d.text.lines().find(|line| !line.trim().is_empty()).unwrap_or("").chars().take(80).collect::<String>()
                    };
                    let retryable = d.status == "not_sent" && d.confirmation_preview.is_none();
                    json!({
                        "id": d.id,
                        "routeId": d.route_id,
                        "generation": d.generation,
                        "status": d.status,
                        "createdAt": d.created_at,
                        "botLabel": conn.map(|c| effective_bot_label(c, profiles.get(&c.account_ref))),
                        "platform": conn.map(|c| &c.platform).or_else(|| route.map(|r| &r.source.platform)),
                        "preview": preview,
                        "retryable": retryable,
                    })
                }).collect::<Vec<_>>());
                Ok((conns, profiles))
            });
            match records {
                Ok((records, profiles)) => {
                    result["connections"] = json!(records
                        .iter()
                        .map(|record| {
                            let mut public = record.public_status();
                            public["botProfile"] = profiles
                                .get(&record.account_ref)
                                .map(BotProfile::public_value)
                                .unwrap_or(Value::Null);
                            public["customAvatar"] = json!(custom_avatars.contains(&record.account_ref));
                            public["conversationModel"] = self.conversation_model(&record.account_ref).unwrap_or(Value::Null);
                            public["toolsMode"] = json!(self.conversation_tools_mode(&record.account_ref).unwrap_or_else(|_| "ccem".into()));
                            public["nativeToolsAvailable"] = json!(self.native_tools_available(&record.account_ref));
                            if let Some(snapshot) = live_snapshots.get(&record.account_ref) {
                                public["state"] = snapshot["state"].clone();
                                public["error"] = snapshot["error"].clone();
                                public["pending"] = snapshot["pending"]
                                    .as_array()
                                    .map(|v| json!(v))
                                    .unwrap_or(json!([]));
                                public["pairing"] = snapshot["pairing"].clone();
                            } else if record.enabled
                                && self.startup.connection_pending(&record.account_ref)
                            {
                                public["state"] = json!("starting");
                            }
                            if let Some(error) = self
                                .connection_errors
                                .lock()
                                .unwrap()
                                .get(&record.account_ref)
                            {
                                apply_connection_error(&mut public, error);
                            }
                            public
                        })
                        .collect::<Vec<_>>())
                }
                Err(error) => result["gateway"]["error"] = json!(error),
            }
        }
        let mut candidate_dirs: Vec<String> = self
            .native
            .list_sessions()
            .into_iter()
            .map(|s| s.project_dir)
            .collect();
        if let Ok(app_cfg) = config::read_app_config() {
            candidate_dirs.extend(app_cfg.favorites.into_iter().map(|f| f.path));
            candidate_dirs.extend(app_cfg.recent.into_iter().map(|r| r.path));
            candidate_dirs.extend(app_cfg.vscode_projects.into_iter().map(|p| p.path));
            candidate_dirs.extend(app_cfg.jetbrains_projects.into_iter().map(|p| p.path));
            if let Some(default_dir) = app_cfg.default_working_dir {
                candidate_dirs.push(default_dir);
            }
        }
        let mut workspaces: Vec<_> = candidate_dirs
            .into_iter()
            .filter(|p| !p.trim().is_empty() && std::path::Path::new(p).is_dir())
            .filter_map(|p| std::fs::canonicalize(&p).ok().map(|c| c.to_string_lossy().into_owned()).or(Some(p)))
            .collect();
        workspaces.sort();
        workspaces.dedup();
        result["workspaces"] = json!(workspaces);
        result["conversationModels"] = json!(session_handoff::available_models());
        result["unavailableModels"] = json!(session_handoff::unavailable_model_reasons());
        result
    }
    // Discovery has no registered bridge capability and never owns a connection.
    fn host_process(&self) -> Result<Arc<GatewayProcess>, String> {
        self.discovery
            .lock()
            .unwrap()
            .as_ref()
            .map(|g| g.process.clone())
            .ok_or_else(|| "gateway_not_running".into())
    }
    fn connection_process(&self, account: &str) -> Result<Arc<GatewayProcess>, String> {
        self.gateways
            .lock()
            .unwrap()
            .get(account)
            .map(|g| g.process.clone())
            .ok_or_else(|| "gateway_not_running".into())
    }
    fn stop_connection_locked(&self, account: &str) {
        self.startup.cancel_connection(account);
        let gateway = self.gateways.lock().unwrap().remove(account);
        drop(gateway); // Revoke the token before waiting on this exact child.
    }
    fn stop_locked(&self) {
        self.startup.cancel_all();
        let gateways = std::mem::take(&mut *self.gateways.lock().unwrap());
        let discovery = self.discovery.lock().unwrap().take();
        drop(gateways);
        drop(discovery);
    }
    fn ensure_bundled_host_scripts(&self) -> Result<PathBuf, String> {
        let dir = self.root.join("bundled-host");
        std::fs::create_dir_all(&dir).map_err(|e| format!("bundled_host_dir_failed: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
        }
        for (name, contents) in [
            (
                "ccem_gateway_host.py",
                include_str!("../../../../../scripts/hermes/ccem_gateway_host.py"),
            ),
            (
                "ccem_gateway_conversation.py",
                include_str!("../../../../../scripts/hermes/ccem_gateway_conversation.py"),
            ),
            (
                "ccem_gateway_onboarding.py",
                include_str!("../../../../../scripts/hermes/ccem_gateway_onboarding.py"),
            ),
        ] {
            let path = dir.join(name);
            let unchanged = std::fs::read_to_string(&path)
                .ok()
                .is_some_and(|existing| existing == contents);
            if !unchanged {
                let tmp = dir.join(format!(".{name}.{}.tmp", random_id()));
                std::fs::write(&tmp, contents.as_bytes())
                    .map_err(|e| format!("bundled_host_write_failed: {e}"))?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
                }
                std::fs::rename(&tmp, &path)
                    .map_err(|e| format!("bundled_host_rename_failed: {e}"))?;
            }
        }
        Ok(dir.join("ccem_gateway_host.py"))
    }

    fn spawn_gateway(
        &self,
        app: &AppHandle,
        connection: Option<&ConnectionRecord>,
        lease: HermesRuntimeLease,
    ) -> Result<OwnedGateway, String> {
        let port = app
            .state::<Arc<ExternalControlManager>>()
            .start(app.clone())?;
        let (instance, initial_profile) = self.with_store(|s| {
            let instance = s.setting("instance")?.unwrap_or_else(random_id);
            s.set_setting("instance", &instance)?;
            let profile = connection
                .and_then(|c| s.bot_profile(&c.account_ref).ok().flatten())
                .map(|p| json!(p))
                .unwrap_or(Value::Null);
            Ok((instance, profile))
        })?;
        let fields = connection
            .map(|c| decode_fields(&c.cipher))
            .transpose()?
            .map(|v| json!(v))
            .unwrap_or(json!({}));
        let account = connection
            .map(|c| c.account_ref.as_str())
            .unwrap_or("discovery");
        let token = random_id();
        let tools_mode = self.conversation_tools_mode(account)?;
        let boot = json!({"protocolVersion":1,"instanceId":instance,"accountRef":account,"endpoint":format!("http://127.0.0.1:{port}/rpc"),"token":token,"platform":connection.map(|c| &c.platform),"fields":fields,"connect":connection.is_some(),"toolsMode":tools_mode,"botProfile":initial_profile});
        let launch = &lease.launch;
        let host_script = if launch.host.starts_with(self.root.join("runtime")) {
            self.ensure_bundled_host_scripts()?
        } else {
            launch.host.clone()
        };
        let process = GatewayProcess::spawn(
            &launch.python,
            &host_script,
            &launch.source,
            &self.root.join("profiles").join(account),
            boot,
        )?;
        Ok(OwnedGateway {
            process: Arc::new(process),
            token,
            _lease: lease,
        })
    }
    pub fn action(
        self: &Arc<Self>,
        app: &AppHandle,
        action: &str,
        payload: Value,
    ) -> Result<Value, String> {
        if ["sessionBinding", "bindSession", "detachSession"].contains(&action) {
            return self.session_handoff_action(action, &payload);
        }
        if action == "cancelInstall" {
            self.installer.cancel();
            self.install_cancelled.store(true, Ordering::Release);
            self.startup.wake();
            return Ok(self.status());
        }
        if action == "removeRuntime" {
            return self.remove_runtime();
        }
        if action == "openPairing" || action == "approvePairing" {
            return self.pairing_action(app, action, &payload);
        }
        let _lifecycle =
            if ["cancelSetup", "stop", "removeChannel", "disableRoute"].contains(&action) {
                self.lifecycle.lock().map_err(|_| "bridge_lock_poisoned")?
            } else {
                idle_lifecycle(&self.lifecycle, &self.install_requested)?
            };
        match action {
            "configureConversation" => self.save_conversation_model(&payload)?,
            "configureTools" => {
                let account = payload["accountRef"].as_str().ok_or("account_ref_required")?;
                if self.save_conversation_tools(&payload)? && self.with_store(|s| s.connection(account))?.enabled {
                    self.start_connection_locked(app, account)?;
                }
            }
            "beginSetup" => {
                self.begin_setup_locked(
                    app,
                    payload["platform"].as_str().ok_or("platform_required")?,
                )?;
            }
            "cancelSetup" => {
                self.cancel_setup_locked(payload["id"].as_str().ok_or("setup_id_required")?)?;
            }
            "install" => {
                self.with_store(|_| Ok(()))?;
                if self.install_requested.load(Ordering::Acquire) {
                    return Err("installation_already_running".into());
                }
                let had_runtime = self.installer.status().launch.is_some();
                self.install_cancelled.store(false, Ordering::Release);
                let reservation = self
                    .installer
                    .prepare_install()
                    .map_err(|e| e.to_string())?;
                self.invalidate_setup_locked();
                self.install_requested.store(true, Ordering::Release);
                self.stop_locked();
                let manager = self.clone();
                let app = app.clone();
                thread::spawn(move || {
                    // An in-flight verifier may already own the old runtime's
                    // shared lease. Wait outside the lifecycle lock before the
                    // installer requests exclusive activation. Cancellation can
                    // settle immediately without attempting activation.
                    manager
                        .startup
                        .wait_idle(|| manager.install_cancelled.load(Ordering::Acquire));
                    let install_result = reservation.run().map_err(|e| e.to_string());
                    let _guard = manager.lifecycle.lock().unwrap();
                    manager.install_requested.store(false, Ordering::Release);
                    if !manager.shutdown.load(Ordering::Acquire)
                        && (had_runtime || install_result.is_ok())
                    {
                        // Explicit updates restore every enabled connection on
                        // either the new runtime or the intact previous runtime.
                        let _ = manager.start_discovery_locked(&app);
                        if let Ok(connections) = manager.with_store(|s| s.connections()) {
                            for connection in connections.into_iter().filter(|c| c.enabled) {
                                let _ =
                                    manager.start_connection_locked(&app, &connection.account_ref);
                            }
                        }
                    }
                    if let Err(error) = install_result {
                        *manager.last_error.lock().unwrap() = Some(error);
                    }
                });
            }
            "configureChannel" => {
                let account_ref = self.configure_channel_locked(app, &payload)?;
                let mut result = self.status();
                result["configuredAccountRef"] = json!(account_ref);
                return Ok(result);
            }
            "renameChannel" => {
                let account = payload["accountRef"]
                    .as_str()
                    .ok_or("account_ref_required")?;
                let label = payload["label"]
                    .as_str()
                    .ok_or("invalid_connection_label")?;
                self.with_store(|s| s.rename_connection(account, label).map(|_| ()))?;
            }
            "setBotAvatar" => {
                let account = payload["accountRef"]
                    .as_str()
                    .ok_or("account_ref_required")?;
                self.with_store(|s| s.save_custom_avatar(account, payload["avatarDataUrl"].as_str()))?;
            }
            "refreshPlatforms" => {
                if self.setup_in_progress() {
                    return Err("setup_in_progress".into());
                }
                self.start_discovery_locked(app)?;
            }
            "start" => {
                let account = payload["accountRef"]
                    .as_str()
                    .ok_or("account_ref_required")?;
                self.with_store(|s| s.set_connection_enabled(account, true))?;
                self.start_connection_locked(app, account)?;
            }
            "stop" => {
                let account = payload["accountRef"]
                    .as_str()
                    .ok_or("account_ref_required")?;
                self.invalidate_setup_for_account(account);
                self.with_store(|s| s.set_connection_enabled(account, false))?;
                self.stop_connection_locked(account);
                self.connection_errors.lock().unwrap().remove(account);
            }
            "removeChannel" => {
                let account = payload["accountRef"]
                    .as_str()
                    .ok_or("account_ref_required")?;
                self.invalidate_setup_for_account(account);
                self.with_store(|s| s.remove_connection(account))?;
                self.stop_connection_locked(account);
                self.connection_errors.lock().unwrap().remove(account);
                self.failures.lock().unwrap().remove(account);
            }
            "updateRoute" => {
                let baselines: Vec<_> = self
                    .native
                    .list_sessions()
                    .into_iter()
                    .map(|s| (s.runtime_id, s.project_dir, s.last_event_seq.unwrap_or(0)))
                    .collect();
                self.with_store(|s| {
                    s.update_route_access_with_options(
                        payload["accountRef"]
                            .as_str()
                            .ok_or("account_ref_required")?,
                        payload["id"].as_str().ok_or("route_id_required")?,
                        payload["generation"]
                            .as_i64()
                            .ok_or("route_generation_required")?,
                        payload["revision"].as_i64(),
                        serde_json::from_value(payload["workspaces"].clone())
                            .map_err(|_| "workspace_scope_required")?,
                        payload["allowInput"] == true,
                        payload.get("requireConfirmation").and_then(Value::as_bool),
                        payload["notifications"] != false,
                        &baselines,
                    )
                    .map(|_| ())
                })?;
            }
            "disableRoute" => {
                self.with_store(|s| {
                    s.disable_route(payload["id"].as_str().ok_or("route_id_required")?)
                })?;
            }
            "removeRoute" => {
                self.with_store(|s| {
                    s.remove_route(payload["id"].as_str().ok_or("route_id_required")?)
                })?;
            }
            "retryDelivery" => {
                let id = payload["id"].as_str().ok_or("delivery_id_required")?;
                let account = self.with_store(|s| {
                    let mut d = s.delivery(id)?.ok_or("delivery_not_found")?;
                    if d.status != "not_sent" || d.confirmation_preview.is_some() {
                        return Err("delivery_not_retryable".into());
                    }
                    let route = s
                        .routes()?
                        .into_iter()
                        .find(|r| r.id == d.route_id && r.generation == d.generation && r.enabled)
                        .ok_or("route_disabled")?;
                    d.status = "pending".into();
                    d.receipt = None;
                    s.save_delivery(&d)?;
                    Ok(route.source.account_ref)
                })?;
                drop(_lifecycle);
                self.schedule_poll(&account);
                return Ok(self.status());
            }
            _ => return Err("unknown_hermes_action".into()),
        }
        Ok(self.status())
    }
    fn remove_runtime(&self) -> Result<Value, String> {
        {
            let _guard = idle_lifecycle(&self.lifecycle, &self.install_requested)?;
            self.with_store(|s| {
                for connection in s.connections()? {
                    s.set_connection_enabled(&connection.account_ref, false)?;
                }
                Ok(())
            })?;
            self.runtime_removing.store(true, Ordering::Release);
            self.install_requested.store(true, Ordering::Release);
            self.invalidate_setup_locked();
            self.stop_locked();
        }
        // Preserve the synchronous remove action, while allowing stop/remove of
        // individual accounts and status reads during a previous verification.
        self.startup.wait_idle(|| false);
        let result = self.installer.remove_runtime().map_err(|e| e.to_string());
        let _guard = self.lifecycle.lock().unwrap();
        self.install_requested.store(false, Ordering::Release);
        self.runtime_removing.store(false, Ordering::Release);
        result?;
        Ok(self.status())
    }
    fn scoped_session(&self, route: &Route, id: &str) -> Result<NativeSessionSummary, String> {
        let session = self
            .native
            .get_session_summary(id)?
            .ok_or("session_not_found")?;
        if !route.permits(&session.project_dir)
            && self
                .with_store(|s| s.binding_for_route(route, id))?
                .is_none()
        {
            return Err("workspace_not_authorized".into());
        }
        Ok(session)
    }
    pub fn handle_rpc(
        self: &Arc<Self>,
        app: &AppHandle,
        authorization: &str,
        method: &str,
        params: Value,
    ) -> Result<Value, String> {
        // Calls cannot run while local approval/route revocation changes the policy generation.
        let _lifecycle = self.lifecycle.lock().map_err(|_| "bridge_lock_poisoned")?;
        let account = self
            .account_for_token(authorization)
            .ok_or("bridge_token_revoked")?;
        if ![
            "ccem.bridge.list",
            "ccem.bridge.chat",
            "ccem.bridge.status",
            "ccem.bridge.events",
            "ccem.bridge.input",
            "ccem.bridge.create",
            "ccem.bridge.confirm",
            "ccem.bridge.cancel",
            "ccem.bridge.cancelAll",
            "ccem.bridge.operation",
            "ccem.bridge.conversation",
            "ccem.bridge.validateConversation",
            "ccem.bridge.shortReply",
            "ccem.bridge.replyConversation",
        ]
        .contains(&method)
        {
            return Err("method_not_allowed".into());
        }
        let mut p: BridgeParams =
            serde_json::from_value(params).map_err(|_| "invalid_bridge_request")?;
        if p.delivery_key.is_some() && method != "ccem.bridge.replyConversation" {
            return Err("invalid_bridge_request".into());
        }
        let route = self.with_store(|s| s.route_for_account(&account, &p.source))?;
        if ["ccem.bridge.conversation", "ccem.bridge.validateConversation", "ccem.bridge.replyConversation", "ccem.bridge.shortReply"].contains(&method) {
            store::validate_message_id(p.source_message_id.as_deref().unwrap_or(""))?;
        }
        if p.conversation_scope.as_ref().is_some_and(|s| s != &conversation::scope(&route)) {
            if method == "ccem.bridge.shortReply" {
                let raw_text = p.text.as_deref().unwrap_or("");
                let action = if raw_text == "confirm" || raw_text.starts_with("confirm:") {
                    "ccem.bridge.confirm"
                } else if raw_text == "cancel" || raw_text == "cancelAll" {
                    "ccem.bridge.cancel"
                } else {
                    return Err("invalid_confirmation_reply".into());
                };
                self.with_store(|s| s.reject_short_reply(&route, p.source_message_id.as_deref().unwrap_or(""), action, "conversation_scope_changed"))?;
            }
            return Err("conversation_scope_changed".into());
        }
        if ["ccem.bridge.validateConversation", "ccem.bridge.replyConversation", "ccem.bridge.shortReply"].contains(&method) && p.conversation_scope.is_none() {
            return Err("conversation_scope_required".into());
        }
        let short_action;
        let method = if method == "ccem.bridge.shortReply" {
            let raw_text = p.text.as_deref().unwrap_or("");
            if raw_text == "cancelAll" {
                "ccem.bridge.cancelAll"
            } else {
                let (act, idx) = if raw_text == "confirm" {
                    ("ccem.bridge.confirm", None)
                } else if let Some(num) = raw_text.strip_prefix("confirm:") {
                    let parsed = num.parse::<usize>().map_err(|_| "invalid_confirmation_reply")?;
                    ("ccem.bridge.confirm", Some(parsed))
                } else if raw_text == "cancel" {
                    ("ccem.bridge.cancel", None)
                } else {
                    return Err("invalid_confirmation_reply".into());
                };
                short_action = act;
                p.challenge = Some(self.short_confirmation(&route, authorization, p.source_message_id.as_deref().unwrap_or(""), short_action, idx, p.received_at_ns)?);
                short_action
            }
        } else { method };
        let mut wake_outbox = false;
        let rpc_result = match method {
            "ccem.bridge.conversation" => self.conversation_snapshot(&route),
            "ccem.bridge.validateConversation" => Ok(json!({"ok":true})),
            "ccem.bridge.replyConversation" => {
                let res = self.enqueue_conversation_reply(&route, p.source_message_id.as_deref().unwrap_or(""), p.text.as_deref().unwrap_or(""), p.delivery_key.as_deref());
                if res.is_ok() { wake_outbox = true; }
                res
            }
            "ccem.bridge.list" => {
                let attached: HashSet<_> = self
                    .with_store(|s| s.session_bindings())?
                    .into_iter()
                    .filter(|b| b.route_id == route.id && b.generation == route.generation)
                    .map(|b| b.runtime_id)
                    .collect();
                let mut sessions: Vec<_> = self
                    .native
                    .list_sessions()
                    .into_iter()
                    .filter(|s| route.permits(&s.project_dir) || attached.contains(&s.runtime_id))
                    .collect();
                sessions.sort_by_key(|s| std::cmp::Reverse(s.updated_at));
                Ok(
                    json!({"sessions":sessions.into_iter().take(20).map(|s|json!({"runtimeId":s.runtime_id,"title":s.display_title,"projectDir":s.project_dir,"status":s.status,"updatedAt":s.updated_at})).collect::<Vec<_>>()}),
                )
            }
            "ccem.bridge.status" | "ccem.bridge.events" => {
                let id = p.runtime_id.as_deref().ok_or("runtime_id_required")?;
                let session = self.scoped_session(&route, id)?;
                if method.ends_with("status") {
                    Ok(
                        json!({"runtimeId":session.runtime_id,"title":session.display_title,"status":session.status,"updatedAt":session.updated_at}),
                    )
                } else {
                    Ok(project_batch(
                        self.native.replay_event_page(id, p.cursor, None, 5)?,
                        p.cursor,
                    ))
                }
            }
            "ccem.bridge.create" => {
                if !route.allow_input {
                    return Err("input_not_allowed".into());
                }
                let raw_cwd = p.cwd.as_deref().ok_or("workspace_scope_required")?.trim();
                let canonical = std::fs::canonicalize(raw_cwd)
                    .map_err(|_| "workspace_not_found")?
                    .to_string_lossy()
                    .into_owned();
                if !route.permits(&canonical) {
                    return Err("workspace_not_authorized".into());
                }
                let text = p.text.as_deref().unwrap_or("");
                if p.conversation_scope.is_some() && text.len() > 1400 {
                    return Err("invalid_input_size".into());
                }
                let create_target = format!("create:{canonical}");
                if !route.require_confirmation {
                    let (mut op, submit) = self.with_store(|s| {
                        s.submit_direct(
                            &route,
                            p.source_message_id.as_deref().unwrap_or(""),
                            &create_target,
                            text,
                        )
                    })?;
                    if submit {
                        let control = app.state::<Arc<ExternalControlManager>>();
                        match control.create_managed_session(app.clone(), canonical.clone(), op.text.clone()) {
                            Ok(created_runtime_id) => {
                                let folder = std::path::Path::new(&canonical)
                                    .file_name()
                                    .map(|n| n.to_string_lossy().into_owned())
                                    .unwrap_or_else(|| canonical.clone());
                                op.runtime_id = created_runtime_id.clone();
                                op.state = "running".into();
                                op.detail = format!("已在「{folder}」新建会话并开始执行");
                                op.updated_at = now();
                                self.with_store(|s| s.save_operation(&op))?;
                                if let Ok(pref) = self.conversation_model(&account) {
                                    if let (Some(env_name), Some(model_name)) = (pref["envName"].as_str(), pref["model"].as_str()) {
                                        let _ = self.with_store(|s| {
                                            s.bind_session(
                                                store::SessionBinding {
                                                    id: String::new(),
                                                    runtime_id: created_runtime_id.clone(),
                                                    route_id: route.id.clone(),
                                                    generation: route.generation,
                                                    title: op.text.chars().take(80).collect(),
                                                    model_env: env_name.into(),
                                                    model: model_name.into(),
                                                    cursor: 0,
                                                    input_context: Some(op.text.chars().take(600).collect()),
                                                    created_at: now(),
                                                    last_decision_at: None,
                                                    last_decision: None,
                                                    error: None,
                                                },
                                                &route,
                                            )
                                        });
                                    }
                                }
                            }
                            Err(_) => {
                                op.state = "failed".into();
                                op.detail = "新建会话失败，请在桌面端检查运行环境。".into();
                                op.updated_at = now();
                                self.with_store(|s| s.save_operation(&op))?;
                            }
                        }
                    }
                    return Ok(json!({"operationId":op.id,"runtimeId":op.runtime_id,"state":op.state,"detail":op.detail,"text":op.text,"executed":true}));
                }
                let prepared = self.with_store(|s| {
                    s.prepare(
                        &route,
                        p.source_message_id.as_deref().unwrap_or(""),
                        &create_target,
                        text,
                    )
                })?;
                if p.conversation_scope.is_some() {
                    self.enqueue_confirmation_preview(&route, authorization, &prepared)?;
                    wake_outbox = true;
                }
                Ok(prepared)
            }
            "ccem.bridge.input" | "ccem.bridge.chat" => {
                let chosen;
                let id = if method.ends_with("chat") {
                    let bindings: Vec<_> = self
                        .with_store(|s| s.session_bindings())?
                        .into_iter()
                        .filter(|b| b.route_id == route.id && b.generation == route.generation)
                        .filter(|b| {
                            self.native
                                .get_session_summary(&b.runtime_id)
                                .ok()
                                .flatten()
                                .is_some_and(|s| s.is_active)
                        })
                        .collect();
                    if bindings.len() != 1 {
                        return Ok(
                            json!({"notice":if bindings.is_empty() {"当前没有接管的会话，请先在 CCEM 输入框右下角选择「交给机器人」。"} else {"当前接管了多个会话，请使用 input 命令指定会话；不会猜测你的目标。"},"sessions":bindings.iter().map(|b|json!({"runtimeId":b.runtime_id,"title":b.title})).collect::<Vec<_>>()}),
                        );
                    }
                    chosen = bindings[0].runtime_id.clone();
                    chosen.as_str()
                } else {
                    p.runtime_id.as_deref().ok_or("runtime_id_required")?
                };
                let input_route = self.input_route(&route, id)?;
                let text = p.text.as_deref().unwrap_or("");
                if p.conversation_scope.is_some() && text.len() > 1400 {
                    return Err("invalid_input_size".into());
                }
                if !input_route.require_confirmation {
                    self.scoped_session(&input_route, id)?;
                    let (mut op, submit) = self.with_store(|s| {
                        s.submit_direct(
                            &input_route,
                            p.source_message_id.as_deref().unwrap_or(""),
                            id,
                            text,
                        )
                    })?;
                    if submit {
                        let _environment = self.environment.lock()?;
                        let outcome = self.native.send_user_message(
                            app,
                            id,
                            &op.text,
                            None,
                            None,
                            None,
                            Some(&op.id),
                        );
                        if outcome.is_err() {
                            op.state = "unknown".into();
                            op.detail = "提交结果未能确认，请在桌面端查看任务状态。".into();
                            op.updated_at = now();
                            self.with_store(|s| s.save_operation(&op))?;
                        }
                    }
                    return Ok(json!({"operationId":op.id,"runtimeId":op.runtime_id,"state":op.state,"detail":op.detail,"text":op.text,"executed":true}));
                }
                let prepared = self.with_store(|s| {
                    s.prepare(
                        &input_route,
                        p.source_message_id.as_deref().unwrap_or(""),
                        id,
                        text,
                    )
                })?;
                if p.conversation_scope.is_some() {
                    self.enqueue_confirmation_preview(&route, authorization, &prepared)?;
                    wake_outbox = true;
                }
                Ok(prepared)
            }
            "ccem.bridge.confirm" => {
                let challenge = p.challenge.as_deref().ok_or("challenge_required")?;
                let (confirmed_route, id) = self.confirmation_route(&route, challenge)?;
                if let Some(cwd) = id.strip_prefix("create:") {
                    if !route.allow_input || !route.permits(cwd) {
                        return Err("workspace_not_authorized".into());
                    }
                    let (mut op, submit) = self.with_store(|s| {
                        s.confirm(
                            &confirmed_route,
                            p.source_message_id.as_deref().unwrap_or(""),
                            challenge,
                            &id,
                        )
                    })?;
                    if submit {
                        let control = app.state::<Arc<ExternalControlManager>>();
                        match control.create_managed_session(app.clone(), cwd.to_string(), op.text.clone()) {
                            Ok(created_runtime_id) => {
                                let folder = std::path::Path::new(cwd)
                                    .file_name()
                                    .map(|n| n.to_string_lossy().into_owned())
                                    .unwrap_or_else(|| cwd.to_string());
                                op.runtime_id = created_runtime_id.clone();
                                op.state = "running".into();
                                op.detail = format!("已在「{folder}」新建会话并开始执行");
                                op.updated_at = now();
                                self.with_store(|s| s.save_operation(&op))?;
                                if let Ok(pref) = self.conversation_model(&account) {
                                    if let (Some(env_name), Some(model_name)) = (pref["envName"].as_str(), pref["model"].as_str()) {
                                        let _ = self.with_store(|s| {
                                            s.bind_session(
                                                store::SessionBinding {
                                                    id: String::new(),
                                                    runtime_id: created_runtime_id.clone(),
                                                    route_id: route.id.clone(),
                                                    generation: route.generation,
                                                    title: op.text.chars().take(80).collect(),
                                                    model_env: env_name.into(),
                                                    model: model_name.into(),
                                                    cursor: 0,
                                                    input_context: Some(op.text.chars().take(600).collect()),
                                                    created_at: now(),
                                                    last_decision_at: None,
                                                    last_decision: None,
                                                    error: None,
                                                },
                                                &route,
                                            )
                                        });
                                    }
                                }
                            }
                            Err(_) => {
                                op.state = "failed".into();
                                op.detail = "新建会话失败，请在桌面端检查运行环境。".into();
                                op.updated_at = now();
                                self.with_store(|s| s.save_operation(&op))?;
                            }
                        }
                    }
                    Ok(json!({"operationId":op.id,"runtimeId":op.runtime_id,"state":op.state,"detail":op.detail}))
                } else {
                    self.scoped_session(&route, &id)?;
                    let (mut op, submit) = self.with_store(|s| {
                        s.confirm(
                            &confirmed_route,
                            p.source_message_id.as_deref().unwrap_or(""),
                            challenge,
                            &id,
                        )
                    })?;
                    if submit {
                        let _environment = self.environment.lock()?;
                        let outcome = self.native.send_user_message(
                            app,
                            &id,
                            &op.text,
                            None,
                            None,
                            None,
                            Some(&op.id),
                        );
                        if outcome.is_err() {
                            op.state = "unknown".into();
                            op.detail =
                                "提交结果未能确认，请在桌面端查看任务状态。".into();
                            op.updated_at = now();
                            self.with_store(|s| s.save_operation(&op))?;
                        }
                    }
                    Ok(
                        json!({"operationId":op.id,"runtimeId":op.runtime_id,"state":op.state,"detail":op.detail}),
                    )
                }
            }
            "ccem.bridge.cancel" => {
                let challenge = p.challenge.as_deref().ok_or("challenge_required")?;
                let (confirmed_route, _) = self.confirmation_route(&route, challenge)?;
                self.with_store(|s| s.cancel(&confirmed_route, challenge))?;
                Ok(json!({"state":"cancelled"}))
            }
            "ccem.bridge.cancelAll" => {
                let count = self.with_store(|s| s.cancel_all_pending(&route))?;
                Ok(json!({"state":"cancelled","cancelledCount":count}))
            }
            "ccem.bridge.operation" => {
                let op = self.with_store(|s| {
                    s.operation(p.operation_id.as_deref().ok_or("operation_id_required")?)
                })?;
                let scoped_id = self
                    .with_store(|s| s.binding_for_route(&route, &op.runtime_id))?
                    .map(|b| b.id);
                if (op.route_id != route.id && scoped_id.as_deref() != Some(&op.route_id))
                    || op.generation != route.generation
                {
                    return Err("operation_not_authorized".into());
                }
                if !op.runtime_id.starts_with("create:") {
                    self.scoped_session(&route, &op.runtime_id)?;
                }
                Ok(
                    json!({"operationId":op.id,"runtimeId":op.runtime_id,"state":op.state,"detail":op.detail}),
                )
            }
            _ => Err("method_not_allowed".into()),
        };
        drop(_lifecycle);
        if wake_outbox {
            self.schedule_poll(&account);
        }
        rpc_result
    }
    pub fn activate(self: &Arc<Self>, app: &AppHandle, background_services: bool) {
        let weak = Arc::downgrade(self);
        let app = app.clone();
        thread::spawn(move || {
            let mut initialized = false;
            loop {
                thread::sleep(Duration::from_secs(2));
                let Some(manager) = weak.upgrade() else { break };
                if manager.shutdown.load(Ordering::Acquire) {
                    break;
                }
                if manager.install_requested.load(Ordering::Acquire) {
                    // The explicit install worker restores saved connections.
                    // Startup and recovery must not reacquire old runtime leases.
                    initialized = true;
                    continue;
                }
                if !initialized {
                    initialized = true;
                    if manager.installer.status().launch.is_some() {
                        let Ok(_guard) =
                            idle_lifecycle(&manager.lifecycle, &manager.install_requested)
                        else {
                            continue;
                        };
                        let _ = manager.start_discovery_locked(&app);
                        if background_services {
                            let connections =
                                manager.with_store(|s| s.connections()).unwrap_or_default();
                            for connection in connections.into_iter().filter(|c| c.enabled) {
                                let _ =
                                    manager.start_connection_locked(&app, &connection.account_ref);
                            }
                        }
                    }
                }
                let discovery = manager.host_process().ok();
                if discovery.as_ref().is_some_and(|p| !p.alive()) && !manager.setup_in_progress() {
                    let Ok(_guard) = idle_lifecycle(&manager.lifecycle, &manager.install_requested)
                    else {
                        continue;
                    };
                    if manager.setup_in_progress()
                        || !discovery.as_ref().is_some_and(|old| {
                            manager
                                .host_process()
                                .is_ok_and(|current| Arc::ptr_eq(old, &current))
                        })
                    {
                        continue;
                    }
                    let count = *manager
                        .failures
                        .lock()
                        .unwrap()
                        .get("discovery")
                        .unwrap_or(&0);
                    if count < 3 {
                        let _ = manager.start_discovery_locked(&app);
                        manager
                            .failures
                            .lock()
                            .unwrap()
                            .insert("discovery".into(), count + 1);
                    }
                }
                let processes: Vec<_> = manager
                    .gateways
                    .lock()
                    .unwrap()
                    .iter()
                    .map(|(account, g)| (account.clone(), g.process.clone()))
                    .collect();
                for (account, process) in processes {
                    if !process.alive() {
                        let Ok(_guard) =
                            idle_lifecycle(&manager.lifecycle, &manager.install_requested)
                        else {
                            break;
                        };
                        if !manager
                            .connection_process(&account)
                            .is_ok_and(|p| Arc::ptr_eq(&p, &process))
                        {
                            continue;
                        }
                        if !manager
                            .with_store(|s| s.connection(&account).map(|c| c.enabled))
                            .unwrap_or(false)
                        {
                            continue;
                        }
                        let count = *manager.failures.lock().unwrap().get(&account).unwrap_or(&0);
                        if count < 3 {
                            let _ = manager.start_connection_locked(&app, &account);
                            manager
                                .failures
                                .lock()
                                .unwrap()
                                .insert(account.clone(), count + 1);
                        } else {
                            manager
                                .connection_errors
                                .lock()
                                .unwrap()
                                .insert(account.clone(), "gateway_stopped_retry_required".into());
                        }
                    } else if process.snapshot()["state"] == "running" {
                        manager.schedule_poll(&account);
                    }
                }
            }
        });
    }
    fn schedule_poll(self: &Arc<Self>, account: &str) {
        if !self.polling.lock().unwrap().insert(account.into()) {
            return;
        }
        let manager = self.clone();
        let account = account.to_string();
        thread::spawn(move || {
            let result = poll::poll(&manager, &account);
            let _guard = manager.lifecycle.lock().unwrap();
            if manager
                .with_store(|s| s.connection(&account).map(|c| c.enabled))
                .unwrap_or(false)
                && manager
                    .connection_process(&account)
                    .is_ok_and(|p| p.snapshot()["state"] == "running")
            {
                let mut errors = manager.connection_errors.lock().unwrap();
                if let Err(error) = result {
                    errors.insert(account.clone(), error);
                } else {
                    errors.remove(&account);
                }
            }
            manager.polling.lock().unwrap().remove(&account);
        });
    }
    pub fn shutdown(&self) {
        self.shutdown.store(true, Ordering::Release);
        let _guard = self.lifecycle.lock().unwrap();
        self.invalidate_setup_locked();
        self.stop_locked()
    }
}
fn idle_lifecycle<'a>(
    lifecycle: &'a Mutex<()>,
    install_requested: &AtomicBool,
) -> Result<std::sync::MutexGuard<'a, ()>, String> {
    let guard = lifecycle.lock().map_err(|_| "bridge_lock_poisoned")?;
    // Recheck after acquiring the lock: an install may have reserved the runtime
    // while a watcher or UI action was waiting for an earlier lifecycle action.
    if install_requested.load(Ordering::Acquire) {
        return Err("installation_already_running".into());
    }
    Ok(guard)
}

fn resolve_bearer<'a>(
    header: &str,
    mut accounts: impl Iterator<Item = (&'a str, &'a str)>,
) -> Option<String> {
    accounts.find_map(|(account, token)| {
        let expected = format!("Bearer {token}");
        (header.len() == expected.len()
            && header
                .bytes()
                .zip(expected.bytes())
                .fold(0u8, |acc, (a, b)| acc | (a ^ b))
                == 0)
            .then(|| account.to_string())
    })
}
fn apply_connection_error(public: &mut Value, error: &str) {
    // Projection failures belong to event history. Preserve the host's network
    // state so a live connection remains pairable and can still be stopped.
    if public["error"].is_null() {
        public["error"] = json!(error);
    }
    if public["state"] == "stopped" {
        public["state"] = json!("error");
    }
}
fn decode_fields(cipher: &str) -> Result<serde_json::Map<String, Value>, String> {
    serde_json::from_str(&crypto::decrypt(cipher)?).map_err(|_| "channel_config_corrupt".into())
}

pub(super) fn derived_bot_profile_hints(platform: &str, cipher: &str) -> BotProfile {
    let Ok(fields) = decode_fields(cipher) else {
        return BotProfile::default();
    };
    match platform {
        "wecom" => {
            let bot_id = fields.get("WECOM_BOT_ID").and_then(Value::as_str);
            sanitize_bot_profile("wecom", &json!({ "handle": bot_id }))
        }
        "feishu" => {
            let app_id = fields
                .get("FEISHU_APP_ID")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let domain = fields
                .get("FEISHU_DOMAIN")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("feishu");
            let host = if domain.eq_ignore_ascii_case("lark") {
                "applink.larksuite.com"
            } else {
                "applink.feishu.cn"
            };
            let open_url = (!app_id.is_empty())
                .then(|| format!("https://{host}/client/bot/open?appId={app_id}"));
            sanitize_bot_profile(
                "feishu",
                &json!({ "handle": app_id, "openUrl": open_url }),
            )
        }
        _ => BotProfile::default(),
    }
}

pub(super) fn resolve_bot_profile_in_store(
    store: &mut Store,
    record: &ConnectionRecord,
    live_snapshot: Option<&Value>,
) -> BotProfile {
    let mut persisted = store
        .bot_profile(&record.account_ref)
        .ok()
        .flatten()
        .unwrap_or_default();
    let before = persisted.clone();
    if let Some(snap) = live_snapshot {
        let live = sanitize_bot_profile(&record.platform, &snap["botProfile"]);
        persisted.merge_from(&live);
    }
    if persisted != before && !persisted.is_empty() {
        let _ = store.save_bot_profile(&record.account_ref, &persisted);
    }
    let mut effective = derived_bot_profile_hints(&record.platform, &record.cipher);
    effective.merge_from(&persisted);
    // WeCom never tells us a bot's picture, so the owner's own choice always wins.
    if let Ok(Some(avatar)) = store.custom_avatar(&record.account_ref) {
        effective.avatar_data_url = Some(avatar);
    }
    effective
}

pub(super) fn effective_bot_label(
    record: &ConnectionRecord,
    profile: Option<&BotProfile>,
) -> String {
    if !record.label.trim().is_empty() && record.label != record.platform {
        record.label.clone()
    } else {
        profile
            .and_then(|p| p.name.clone())
            .unwrap_or_else(|| record.label.clone())
    }
}
fn make_delivery(route: &Route, event: &str, text: String) -> Delivery {
    Delivery {
        conversation_scope: None, confirmation_preview: None,
        session_binding_id: None,
        id: digest(&format!("{}:{}:{event}", route.id, route.generation)),
        route_id: route.id.clone(),
        generation: route.generation,
        text: bounded_chat_text(&text),
        status: "pending".into(),
        receipt: None,
        created_at: now(),
        cron: None,
    }
}
fn bounded_chat_text(text: &str) -> String {
    const LIMIT: usize = 1800;
    if text.len() <= LIMIT {
        return text.into();
    }
    // Generated query commands are the user's way back to the full result.
    // Reserve their bytes before shortening potentially long task output.
    let tail = text.rsplit_once('\n').filter(|(_, tail)| {
        (tail.starts_with("/ccem operation ") || tail.starts_with("/ccem status "))
            && tail.len() + 4 < LIMIT
    });
    let (body, budget) = match tail {
        Some((body, tail)) => (body, LIMIT - tail.len() - 4), // Ellipsis + newline.
        None => (text, LIMIT - '…'.len_utf8()),
    };
    let mut end = budget.min(body.len());
    while !body.is_char_boundary(end) {
        end -= 1
    }
    match tail {
        Some((_, tail)) => format!("{}…\n{tail}", &body[..end]),
        None => format!("{}…", &body[..end]),
    }
}

#[tauri::command]
pub async fn hermes_status(
    manager: tauri::State<'_, Arc<HermesBridgeManager>>,
) -> Result<Value, String> {
    let manager = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.status())
        .await
        .map_err(|error| error.to_string())
}
#[tauri::command]
pub async fn hermes_sessions(
    manager: tauri::State<'_, Arc<HermesBridgeManager>>,
) -> Result<Value, String> {
    let manager = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || manager.bot_sessions())
        .await
        .map_err(|error| error.to_string())?
}
#[tauri::command]
pub async fn hermes_chat_messages(
    manager: tauri::State<'_, Arc<HermesBridgeManager>>,
    route_id: String,
    generation: i64,
    session_id: String,
) -> Result<Value, String> {
    let manager = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        manager.bot_chat_messages(&route_id, generation, &session_id)
    })
    .await
    .map_err(|error| error.to_string())?
}
#[tauri::command]
pub async fn hermes_action(
    app: AppHandle,
    manager: tauri::State<'_, Arc<HermesBridgeManager>>,
    action: String,
    payload: Option<Value>,
) -> Result<Value, String> {
    let manager = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        manager.action(&app, &action, payload.unwrap_or(json!({})))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn hermes_notification_targets(
    manager: tauri::State<'_, Arc<HermesBridgeManager>>,
) -> Result<Value, String> {
    manager.cron_notification_targets()
}
