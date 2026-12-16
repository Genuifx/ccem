//! Decides when to wake offline devices with a Web Push. Pure state machine
//! over session snapshots; the IO loop feeds it and sends `push` frames that
//! carry only a category and the host label — never session content.

use std::collections::HashMap;
use std::time::{Duration, Instant};

pub const CHECK_INTERVAL: Duration = Duration::from_secs(2);
const PER_RUNTIME_COOLDOWN: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionSnapshot {
    pub runtime_id: String,
    pub status: String,
    pub attention_kind: Option<String>,
    pub has_error: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PushCategory {
    Attention,
    Completed,
    Failed,
}

impl PushCategory {
    pub fn as_str(self) -> &'static str {
        match self {
            PushCategory::Attention => "attention",
            PushCategory::Completed => "completed",
            PushCategory::Failed => "failed",
        }
    }
}

#[derive(Default)]
pub struct PushNotifier {
    previous: Option<HashMap<String, SessionSnapshot>>,
    last_push: HashMap<String, Instant>,
    last_check: Option<Instant>,
}

fn is_busy(status: &str) -> bool {
    matches!(status, "processing" | "initializing" | "stopping")
}

impl PushNotifier {
    pub fn due(&self, now: Instant) -> bool {
        self.last_check.is_none_or(|at| now.duration_since(at) >= CHECK_INTERVAL)
    }

    /// Returns the categories to push for this tick (at most one per runtime).
    /// The first observation only seeds state, so connecting never replays
    /// old attention as fresh notifications.
    pub fn observe(&mut self, sessions: Vec<SessionSnapshot>, now: Instant) -> Vec<PushCategory> {
        self.last_check = Some(now);
        let current: HashMap<String, SessionSnapshot> =
            sessions.into_iter().map(|s| (s.runtime_id.clone(), s)).collect();
        let Some(previous) = self.previous.replace(current.clone()) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for (runtime_id, now_state) in &current {
            let before = previous.get(runtime_id);
            let category = if now_state.attention_kind.is_some()
                && before.is_none_or(|b| b.attention_kind != now_state.attention_kind)
            {
                Some(PushCategory::Attention)
            } else if before.is_some_and(|b| is_busy(&b.status)) && !is_busy(&now_state.status) {
                // A turn ended: an error is a failure, a clean return to
                // ready is a completion, a user stop says nothing.
                if now_state.has_error {
                    Some(PushCategory::Failed)
                } else if now_state.status == "ready" {
                    Some(PushCategory::Completed)
                } else {
                    None
                }
            } else {
                None
            };
            let Some(category) = category else { continue };
            if self
                .last_push
                .get(runtime_id)
                .is_some_and(|at| now.duration_since(*at) < PER_RUNTIME_COOLDOWN)
                && category != PushCategory::Attention
            {
                continue;
            }
            self.last_push.insert(runtime_id.clone(), now);
            out.push(category);
        }
        self.last_push.retain(|_, at| now.duration_since(*at) < Duration::from_secs(600));
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snap(id: &str, status: &str, attention: Option<&str>, has_error: bool) -> SessionSnapshot {
        SessionSnapshot {
            runtime_id: id.into(),
            status: status.into(),
            attention_kind: attention.map(str::to_string),
            has_error,
        }
    }

    #[test]
    fn seeds_first_then_reports_new_attention_completion_and_failure() {
        let t0 = Instant::now();
        let mut notifier = PushNotifier::default();
        // Existing attention at connect time is not replayed.
        assert!(notifier.observe(vec![snap("a", "processing", Some("permission"), false)], t0).is_empty());
        assert!(notifier.observe(vec![snap("a", "processing", Some("permission"), false)], t0 + CHECK_INTERVAL).is_empty());

        let t1 = t0 + Duration::from_secs(10);
        let tick = notifier.observe(vec![
            snap("a", "ready", None, false),
            snap("b", "processing", Some("question"), false),
        ], t1);
        assert_eq!(tick.len(), 2);
        assert!(tick.contains(&PushCategory::Completed));
        assert!(tick.contains(&PushCategory::Attention));

        let t2 = t1 + Duration::from_secs(40);
        let tick = notifier.observe(vec![snap("a", "ready", None, false), snap("b", "stopped", None, true)], t2);
        assert_eq!(tick, vec![PushCategory::Failed]);
    }

    #[test]
    fn a_user_stop_without_error_is_silent() {
        let t0 = Instant::now();
        let mut notifier = PushNotifier::default();
        notifier.observe(vec![snap("a", "processing", None, false)], t0);
        assert!(notifier.observe(vec![snap("a", "stopped", None, false)], t0 + Duration::from_secs(2)).is_empty());
    }

    #[test]
    fn completion_bursts_are_rate_limited_per_runtime() {
        let t0 = Instant::now();
        let mut notifier = PushNotifier::default();
        notifier.observe(vec![snap("a", "processing", None, false)], t0);
        assert_eq!(notifier.observe(vec![snap("a", "ready", None, false)], t0 + Duration::from_secs(2)), vec![PushCategory::Completed]);
        notifier.observe(vec![snap("a", "processing", None, false)], t0 + Duration::from_secs(4));
        assert!(notifier.observe(vec![snap("a", "ready", None, false)], t0 + Duration::from_secs(6)).is_empty());
    }
}
