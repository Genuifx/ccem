//! `ccem.events.subscribe`: the IO thread polls subscribed runtimes for new
//! events and pushes them as sealed `ccem.events` notifications. Cursor
//! semantics are identical to `getEventPage`, so clients merge both sources
//! the same way. Subscriptions die with their connection.

use crate::native_runtime::NativeRuntimeManager;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::{Duration, Instant};

const POLL_INTERVAL: Duration = Duration::from_millis(400);
const MAX_SUBSCRIPTIONS_PER_CONN: usize = 4;
const PUSH_PAGE_LIMIT: u64 = 100;

#[derive(Default)]
pub struct Subscriptions {
    by_conn: HashMap<String, HashMap<String, u64>>,
    last_poll: Option<Instant>,
}

impl Subscriptions {
    pub fn remove_conn(&mut self, conn_id: &str) {
        self.by_conn.remove(conn_id);
    }

    pub fn count(&self) -> usize {
        self.by_conn.values().map(HashMap::len).sum()
    }

    /// Handles subscribe/unsubscribe requests; returns a JSON-RPC response,
    /// or None when the message is not a subscription call.
    pub fn handle(&mut self, conn_id: &str, message: &Value) -> Option<Value> {
        let method = message.get("method")?.as_str()?;
        if method != "ccem.events.subscribe" && method != "ccem.events.unsubscribe" {
            return None;
        }
        let id = message.get("id").cloned().unwrap_or(Value::Null);
        let params = message.get("params").cloned().unwrap_or(Value::Null);
        let Some(runtime_id) = params.get("runtimeId").and_then(Value::as_str).map(str::to_string) else {
            return Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32602, "message": "runtimeId required" } }));
        };
        let subs = self.by_conn.entry(conn_id.to_string()).or_default();
        if method == "ccem.events.unsubscribe" {
            subs.remove(&runtime_id);
            return Some(json!({ "jsonrpc": "2.0", "id": id, "result": { "ok": true } }));
        }
        if !subs.contains_key(&runtime_id) && subs.len() >= MAX_SUBSCRIPTIONS_PER_CONN {
            return Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32000, "message": "TOO_MANY_SUBSCRIPTIONS" } }));
        }
        let after_seq = params.get("afterSeq").and_then(Value::as_u64).unwrap_or(0);
        subs.insert(runtime_id, after_seq);
        self.last_poll = None;
        Some(json!({ "jsonrpc": "2.0", "id": id, "result": { "ok": true } }))
    }

    /// Returns (conn_id, notification) pairs for new events since each cursor.
    pub fn poll(&mut self, native: &NativeRuntimeManager) -> Vec<(String, Value)> {
        if self.by_conn.is_empty() {
            return Vec::new();
        }
        if self.last_poll.is_some_and(|at| at.elapsed() < POLL_INTERVAL) {
            return Vec::new();
        }
        self.last_poll = Some(Instant::now());
        let mut out = Vec::new();
        for (conn_id, subs) in self.by_conn.iter_mut() {
            for (runtime_id, cursor) in subs.iter_mut() {
                let Ok(page) = native.replay_event_page(runtime_id, Some(*cursor), None, PUSH_PAGE_LIMIT) else {
                    continue;
                };
                let next = page.next_cursor.unwrap_or(*cursor);
                if page.events.is_empty() && !page.gap_detected && next == *cursor {
                    continue;
                }
                let after = *cursor;
                *cursor = next.max(*cursor);
                out.push((
                    conn_id.clone(),
                    json!({
                        "jsonrpc": "2.0",
                        "method": "ccem.events",
                        "params": { "runtimeId": runtime_id, "afterSeq": after, "page": page },
                    }),
                ));
                if page.has_more {
                    self.last_poll = None;
                }
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subscriptions_are_scoped_capped_and_cleared_with_the_connection() {
        let mut subs = Subscriptions::default();
        for i in 0..MAX_SUBSCRIPTIONS_PER_CONN {
            let reply = subs.handle("c1", &json!({ "id": i, "method": "ccem.events.subscribe", "params": { "runtimeId": format!("r{i}") } })).unwrap();
            assert_eq!(reply["result"]["ok"], true);
        }
        let over = subs.handle("c1", &json!({ "id": 9, "method": "ccem.events.subscribe", "params": { "runtimeId": "r9" } })).unwrap();
        assert_eq!(over["error"]["message"], "TOO_MANY_SUBSCRIPTIONS");
        subs.handle("c2", &json!({ "id": 1, "method": "ccem.events.subscribe", "params": { "runtimeId": "r0" } }));
        assert_eq!(subs.count(), MAX_SUBSCRIPTIONS_PER_CONN + 1);
        // Reconnect churn: repeated connect/disconnect must not leak.
        for round in 0..50 {
            let conn = format!("churn{round}");
            subs.handle(&conn, &json!({ "id": 1, "method": "ccem.events.subscribe", "params": { "runtimeId": "r0" } }));
            subs.remove_conn(&conn);
        }
        subs.remove_conn("c1");
        subs.remove_conn("c2");
        assert_eq!(subs.count(), 0);
        assert!(subs.handle("c1", &json!({ "id": 1, "method": "ccem.workspace.listSessions" })).is_none());
    }
}
