//! MobileDevice JSON-RPC: allowlist, idempotency for mutating calls, audit
//! logging, then the shared `control_api::dispatch`.

use crate::control_api::{self, Principal, MOBILE_MUTATING_METHODS};
use crate::external_control::ExternalControlManager;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

const IDEMPOTENCY_TTL: Duration = Duration::from_secs(10 * 60);
const MAX_PROMPT_ORIGINS: usize = 256;

/// clientMessageId → device label for prompts sent through the relay, read
/// when the `user_prompt` event is built so the desktop shows "from iPhone".
static PROMPT_ORIGINS: std::sync::LazyLock<Mutex<Vec<(String, String)>>> =
    std::sync::LazyLock::new(|| Mutex::new(Vec::new()));

pub fn remember_prompt_origin(client_message_id: &str, label: &str) {
    if let Ok(mut origins) = PROMPT_ORIGINS.lock() {
        origins.retain(|(id, _)| id != client_message_id);
        origins.push((client_message_id.to_string(), label.to_string()));
        let overflow = origins.len().saturating_sub(MAX_PROMPT_ORIGINS);
        origins.drain(..overflow);
    }
}

pub fn prompt_origin(client_message_id: Option<&str>) -> Option<String> {
    let id = client_message_id?.trim();
    PROMPT_ORIGINS.lock().ok()?.iter().rev().find(|(known, _)| known == id).map(|(_, label)| label.clone())
}
const MAX_CLIENT_REQUEST_ID_LEN: usize = 128;

#[derive(Default)]
pub struct IdempotencyCache {
    entries: Mutex<HashMap<(String, String), (Instant, Value)>>,
}

impl IdempotencyCache {
    pub fn get(&self, device_id: &str, request_id: &str) -> Option<Value> {
        let mut entries = self.entries.lock().ok()?;
        entries.retain(|_, (at, _)| at.elapsed() < IDEMPOTENCY_TTL);
        entries.get(&(device_id.to_string(), request_id.to_string())).map(|(_, v)| v.clone())
    }

    pub fn put(&self, device_id: &str, request_id: &str, response: Value) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.insert((device_id.to_string(), request_id.to_string()), (Instant::now(), response));
        }
    }
}

fn rpc_error(id: &Value, code: i64, message: impl Into<String>, data: Option<Value>) -> Value {
    let mut error = json!({ "code": code, "message": message.into() });
    if let Some(data) = data {
        error["data"] = data;
    }
    json!({ "jsonrpc": "2.0", "id": id, "error": error })
}

/// Validates and runs one request from an authenticated device.
/// Returns None for notifications (no id), which v1 devices never send.
pub fn handle_request(
    app: &AppHandle,
    cache: &IdempotencyCache,
    principal: &Principal,
    request: Value,
) -> Option<Value> {
    let id = request.get("id").cloned()?;
    let method = request.get("method").and_then(Value::as_str).unwrap_or("").to_string();
    let mut params = request.get("params").cloned().unwrap_or_else(|| json!({}));
    let Principal::MobileDevice { device_id, label, .. } = principal else {
        return Some(rpc_error(&id, -32603, "relay requests must come from a device", None));
    };
    if !principal.allows(&method) {
        return Some(rpc_error(&id, -32601, format!("Method not found: {method}"), None));
    }

    let mutating = MOBILE_MUTATING_METHODS.contains(&method.as_str());
    let mut request_key = None;
    if mutating {
        let Some(client_request_id) = params
            .get("clientRequestId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty() && v.len() <= MAX_CLIENT_REQUEST_ID_LEN)
            .map(str::to_string)
        else {
            return Some(rpc_error(&id, -32602, "clientRequestId is required for this method", None));
        };
        if let Some(cached) = cache.get(device_id, &client_request_id) {
            let mut replay = cached;
            replay["id"] = id;
            return Some(replay);
        }
        if method == "ccem.workspace.sendInput" {
            // Always relay-scoped so a device cannot claim another client's id.
            let client_message_id = format!("relay:{device_id}:{client_request_id}");
            remember_prompt_origin(&client_message_id, if label.is_empty() { device_id } else { label });
            params["clientMessageId"] = json!(client_message_id);
        }
        eprintln!(
            "[relay] device={} label={:?} method={} runtimeId={}",
            device_id,
            label,
            method,
            params.get("runtimeId").and_then(Value::as_str).unwrap_or("-")
        );
        request_key = Some(client_request_id);
    }

    let Some(manager) = app.try_state::<Arc<ExternalControlManager>>() else {
        return Some(rpc_error(&id, -32603, "control API unavailable", None));
    };
    let response = match control_api::dispatch(manager.inner(), app, principal, &method, params, None) {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err(error) => rpc_error(&id, -32000, error.message, error.data),
    };
    if let Some(key) = request_key {
        cache.put(device_id, &key, response.clone());
    }
    Some(response)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mobile_allowlist_excludes_admin_methods() {
        let device = Principal::MobileDevice { device_id: "d".into(), label: "p".into(), allow_yolo: false };
        for method in [
            "ccem.environment.delete",
            "ccem.environment.rename",
            "ccem.router.updateSettings",
            "ccem.router.getSettings",
            "ccem.workspace.openSession",
            "ccem.workspace.updateRouter",
            "ccem.browser.smokeProbe",
            "ccem.cron.notificationTargets",
        ] {
            assert!(!device.allows(method), "{method} must be rejected for devices");
        }
        for method in [
            "ccem.workspace.listSessions",
            "ccem.workspace.getEventPage",
            "ccem.workspace.respondPermission",
            "ccem.workspace.respondPrompt",
            "ccem.workspace.stopSession",
            "ccem.environment.list",
        ] {
            assert!(device.allows(method), "{method} should be allowed for devices");
        }
        // The new mobile-only methods do not widen the loopback surface.
        assert!(!Principal::LocalAdmin.allows("ccem.workspace.respondPermission"));
        assert!(Principal::LocalAdmin.allows("ccem.environment.delete"));
    }

    #[test]
    fn prompt_origins_are_bounded_and_looked_up_by_client_message_id() {
        remember_prompt_origin("relay:d:1", "iPhone");
        assert_eq!(prompt_origin(Some("relay:d:1")).as_deref(), Some("iPhone"));
        assert_eq!(prompt_origin(Some("other")), None);
        assert_eq!(prompt_origin(None), None);
        for i in 0..(MAX_PROMPT_ORIGINS + 10) {
            remember_prompt_origin(&format!("bulk:{i}"), "x");
        }
        assert!(PROMPT_ORIGINS.lock().unwrap().len() <= MAX_PROMPT_ORIGINS);
    }

    #[test]
    fn idempotency_cache_replays_by_device_and_request_id() {
        let cache = IdempotencyCache::default();
        cache.put("d1", "req-1", json!({ "jsonrpc": "2.0", "id": 1, "result": { "ok": true } }));
        assert_eq!(cache.get("d1", "req-1").unwrap()["result"]["ok"], true);
        assert!(cache.get("d2", "req-1").is_none(), "keys are scoped per device");
        assert!(cache.get("d1", "req-2").is_none());
    }
}
