//! Paired devices, owned by the desktop (the relay only mirrors admission).
//! Revocation is local-first: once marked here, E2EE resume fails even if
//! the relay has not heard about it yet; `revoke_outbox` retries the relay.

use super::settings::write_private;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PairedDevice {
    pub device_id: String,
    pub label: String,
    pub public_key: String,
    pub created_at: String,
    pub last_seen_at: Option<String>,
    #[serde(default)]
    pub revoked_at: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredDevices {
    #[serde(default)]
    devices: Vec<PairedDevice>,
    #[serde(default)]
    revoke_outbox: Vec<String>,
}

pub struct DeviceStore {
    path: PathBuf,
    state: StoredDevices,
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

impl DeviceStore {
    pub fn open(dir: &Path) -> Self {
        let path = dir.join("devices.json");
        let state = fs::read_to_string(&path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default();
        Self { path, state }
    }

    fn save(&self) -> Result<(), String> {
        let text = serde_json::to_vec_pretty(&self.state).map_err(|e| e.to_string())?;
        write_private(&self.path, &text)
    }

    pub fn active(&self) -> Vec<PairedDevice> {
        self.state.devices.iter().filter(|d| d.revoked_at.is_none()).cloned().collect()
    }

    pub fn get_active(&self, device_id: &str) -> Option<&PairedDevice> {
        self.state.devices.iter().find(|d| d.device_id == device_id && d.revoked_at.is_none())
    }

    pub fn is_revoked(&self, device_id: &str) -> bool {
        self.state.devices.iter().any(|d| d.device_id == device_id && d.revoked_at.is_some())
    }

    pub fn add(&mut self, device_id: &str, label: &str, public_key: &str) -> Result<(), String> {
        self.state.devices.retain(|d| d.device_id != device_id);
        self.state.devices.push(PairedDevice {
            device_id: device_id.to_string(),
            label: label.chars().take(60).collect(),
            public_key: public_key.to_string(),
            created_at: now(),
            last_seen_at: Some(now()),
            revoked_at: None,
        });
        self.save()
    }

    pub fn touch(&mut self, device_id: &str) {
        if let Some(device) = self.state.devices.iter_mut().find(|d| d.device_id == device_id) {
            device.last_seen_at = Some(now());
            let _ = self.save();
        }
    }

    /// Marks revoked locally and queues the relay notification.
    pub fn revoke(&mut self, device_id: &str) -> Result<bool, String> {
        let Some(device) = self.state.devices.iter_mut().find(|d| d.device_id == device_id) else {
            return Ok(false);
        };
        if device.revoked_at.is_none() {
            device.revoked_at = Some(now());
        }
        if !self.state.revoke_outbox.iter().any(|id| id == device_id) {
            self.state.revoke_outbox.push(device_id.to_string());
        }
        self.save()?;
        Ok(true)
    }

    pub fn revoke_outbox(&self) -> Vec<String> {
        self.state.revoke_outbox.clone()
    }

    pub fn revoke_delivered(&mut self, device_id: &str) {
        self.state.revoke_outbox.retain(|id| id != device_id);
        let _ = self.save();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn revoke_is_local_first_with_outbox() {
        let dir = std::env::temp_dir().join(format!("ccem-relay-devices-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let mut store = DeviceStore::open(&dir);
        store.add("d_1", "iPhone", "pk1").unwrap();
        assert!(store.get_active("d_1").is_some());
        assert!(store.revoke("d_1").unwrap());
        assert!(store.get_active("d_1").is_none());
        assert!(store.is_revoked("d_1"));
        let reopened = DeviceStore::open(&dir);
        assert_eq!(reopened.revoke_outbox(), vec!["d_1".to_string()]);
        assert!(reopened.active().is_empty());
        let mut reopened = reopened;
        reopened.revoke_delivered("d_1");
        assert!(DeviceStore::open(&dir).revoke_outbox().is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
