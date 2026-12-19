use crate::event_bus::{InteractiveToolPrompt, SessionEventPayload, SessionEventRecord};
use crate::native_runtime::NativeSessionSummary;
use crate::session::Session;
use crate::unified_session::UnifiedSessionInfo;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

const RUNTIME_HISTORY_FALLBACK_WINDOW_MS: u64 = 2 * 60 * 1000;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDecorationSessionInput {
    #[serde(default)]
    pub codex_isolated: Option<bool>,
    pub id: String,
    pub source: String,
    pub timestamp: u64,
    pub project: String,
    pub project_name: String,
    #[serde(default)]
    pub env_name: Option<String>,
}

impl WorkspaceDecorationSessionInput {
    fn isolated_codex(&self) -> bool {
        self.source == "codex" && self.codex_isolated == Some(true)
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSessionDecoration {
    pub session_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    pub is_active: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env_name: Option<String>,
    pub visual_state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attention_kind: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorkspaceRuntimeDescriptor {
    Unified {
        id: String,
        client: String,
        status: String,
        is_active: bool,
        env_name: String,
        project_dir: String,
        created_at: u64,
        history_session_id: Option<String>,
    },
    Native {
        codex_isolated: Option<bool>,
        id: String,
        client: String,
        status: String,
        is_active: bool,
        env_name: String,
        project_dir: String,
        created_at: u64,
        provider_session_id: Option<String>,
    },
    LegacyInteractive {
        codex_isolated: Option<bool>,
        id: String,
        client: String,
        status: String,
        is_active: bool,
        env_name: String,
        project_dir: String,
        created_at: u64,
    },
}

pub fn build_workspace_session_decorations(
    sessions: &[WorkspaceDecorationSessionInput],
    runtimes: &[WorkspaceRuntimeDescriptor],
    attention_by_runtime: &HashMap<String, AttentionSummary>,
) -> Vec<WorkspaceSessionDecoration> {
    let matches = match_runtimes(sessions, runtimes);
    let mut decorations = Vec::new();

    for (session, runtime) in sessions.iter().zip(matches) {
        let Some(runtime) = runtime else {
            continue;
        };
        let session_key = session_key(&session.source, &session.id, session.codex_isolated);
        let is_active = runtime.is_active();
        let attention_kind = is_active
            .then(|| {
                attention_by_runtime
                    .get(runtime.id())
                    .and_then(|summary| summary.attention_kind())
            })
            .flatten();

        decorations.push(WorkspaceSessionDecoration {
            session_key,
            runtime_id: Some(runtime.id().to_string()),
            client: Some(runtime.client().to_string()),
            status: Some(runtime.status().to_string()),
            is_active,
            env_name: Some(runtime.env_name().to_string()),
            visual_state: if attention_kind.is_some() {
                "attention".to_string()
            } else if is_active && is_runtime_processing(runtime) {
                "processing".to_string()
            } else {
                "identity".to_string()
            },
            attention_kind,
        });
    }

    decorations
}

pub fn should_replay_decoration_events(status: &str) -> bool {
    matches!(
        status,
        "idle" | "initializing" | "processing" | "ready" | "running"
    )
}

pub fn unified_runtime_descriptor(runtime: &UnifiedSessionInfo) -> WorkspaceRuntimeDescriptor {
    WorkspaceRuntimeDescriptor::Unified {
        id: runtime.id.clone(),
        client: normalize_runtime_client(runtime.client.as_deref()),
        status: runtime.status.clone(),
        is_active: runtime.is_active,
        env_name: runtime.env_name.clone(),
        project_dir: runtime.project_dir.clone(),
        created_at: timestamp_millis(runtime.created_at),
        history_session_id: runtime.claude_session_id.clone(),
    }
}

pub fn native_runtime_descriptor(runtime: &NativeSessionSummary) -> WorkspaceRuntimeDescriptor {
    WorkspaceRuntimeDescriptor::Native {
        codex_isolated: runtime.codex_isolated,
        id: runtime.runtime_id.clone(),
        client: runtime.provider.as_str().to_string(),
        status: runtime.status.clone(),
        is_active: runtime.is_active,
        env_name: runtime.env_name.clone(),
        project_dir: runtime.project_dir.clone(),
        created_at: timestamp_millis(runtime.created_at),
        provider_session_id: runtime.provider_session_id.clone(),
    }
}

pub fn legacy_interactive_runtime_descriptor(session: &Session) -> WorkspaceRuntimeDescriptor {
    WorkspaceRuntimeDescriptor::LegacyInteractive {
        codex_isolated: session.codex_isolated,
        id: session.id.clone(),
        client: normalize_runtime_client(Some(session.client.as_str())),
        status: session.status.clone(),
        is_active: session.status == "running",
        env_name: session.env_name.clone(),
        project_dir: session.working_dir.clone(),
        created_at: parse_timestamp_millis(&session.start_time).unwrap_or(0),
    }
}

impl WorkspaceRuntimeDescriptor {
    fn isolated_codex(&self) -> bool {
        self.client() == "codex"
            && matches!(
                self,
                Self::Native {
                    codex_isolated: Some(true),
                    ..
                } | Self::LegacyInteractive {
                    codex_isolated: Some(true),
                    ..
                }
            )
    }

    fn id(&self) -> &str {
        match self {
            Self::Unified { id, .. }
            | Self::Native { id, .. }
            | Self::LegacyInteractive { id, .. } => id,
        }
    }

    fn client(&self) -> &str {
        match self {
            Self::Unified { client, .. }
            | Self::Native { client, .. }
            | Self::LegacyInteractive { client, .. } => client,
        }
    }

    fn status(&self) -> &str {
        match self {
            Self::Unified { status, .. }
            | Self::Native { status, .. }
            | Self::LegacyInteractive { status, .. } => status,
        }
    }

    fn is_active(&self) -> bool {
        match self {
            Self::Unified { is_active, .. }
            | Self::Native { is_active, .. }
            | Self::LegacyInteractive { is_active, .. } => *is_active,
        }
    }

    fn env_name(&self) -> &str {
        match self {
            Self::Unified { env_name, .. }
            | Self::Native { env_name, .. }
            | Self::LegacyInteractive { env_name, .. } => env_name,
        }
    }

    fn project_dir(&self) -> &str {
        match self {
            Self::Unified { project_dir, .. }
            | Self::Native { project_dir, .. }
            | Self::LegacyInteractive { project_dir, .. } => project_dir,
        }
    }

    fn created_at(&self) -> u64 {
        match self {
            Self::Unified { created_at, .. }
            | Self::Native { created_at, .. }
            | Self::LegacyInteractive { created_at, .. } => *created_at,
        }
    }

    fn provider_identity(&self) -> Option<&str> {
        match self {
            Self::Unified {
                history_session_id, ..
            } => history_session_id.as_deref(),
            Self::Native {
                provider_session_id,
                ..
            } => provider_session_id
                .as_deref()
                .map(str::trim)
                .filter(|id| !id.is_empty()),
            Self::LegacyInteractive { .. } => None,
        }
    }
}

fn match_runtimes<'a>(
    sessions: &[WorkspaceDecorationSessionInput],
    runtimes: &'a [WorkspaceRuntimeDescriptor],
) -> Vec<Option<&'a WorkspaceRuntimeDescriptor>> {
    let mut by_priority: Vec<_> = runtimes.iter().collect();
    by_priority.sort_by_key(|runtime| Reverse((runtime.is_active(), runtime.created_at())));

    // Mirror liveSessionSidebarId. Until the provider assigns an ID, a native
    // row uses its runtime ID. Reserve those exact matches before guessing by
    // timestamp, or two sessions created together can swap on every refresh.
    let mut by_identity = HashMap::with_capacity(runtimes.len());
    for &runtime in &by_priority {
        let id = match runtime.provider_identity() {
            Some(id) => id,
            None if matches!(runtime, WorkspaceRuntimeDescriptor::Native { .. }) => runtime.id(),
            None => continue,
        };
        by_identity
            .entry((runtime.client(), runtime.isolated_codex(), id))
            .or_insert(runtime);
    }

    let mut used = HashSet::new();
    let mut matches = Vec::with_capacity(sessions.len());
    let mut remaining = Vec::new();
    for (index, session) in sessions.iter().enumerate() {
        let key = (
            session.source.as_str(),
            session.isolated_codex(),
            session.id.as_str(),
        );
        let matched = by_identity.get(&key).copied();
        if let Some(runtime) = matched {
            used.insert(runtime.id());
        } else {
            remaining.push(index);
        }
        matches.push(matched);
    }

    // Most refreshes only need the identity index. Sort and inspect project
    // paths only if a runtime needs the legacy time-based fallback.
    by_priority.retain(|r| r.provider_identity().is_none() && !used.contains(r.id()));
    if remaining.is_empty() || by_priority.is_empty() {
        return matches;
    }
    remaining.sort_by_key(|&i| Reverse(sessions[i].timestamp));
    for runtime in by_priority {
        if used.contains(runtime.id()) {
            continue;
        }
        let project_dir = normalize_path(runtime.project_dir());
        let project_dir_base = basename(runtime.project_dir());
        let candidate = remaining.iter().copied().find(|&index| {
            let session = &sessions[index];
            if matches[index].is_some()
                || session.source != runtime.client()
                || session.isolated_codex() != runtime.isolated_codex()
                || !can_use_history_fallback_match(runtime, session)
            {
                return false;
            }
            if let Some(env_name) = &session.env_name {
                if env_name != runtime.env_name() {
                    return false;
                }
            }
            let history_project = normalize_path(&session.project);
            if !history_project.is_empty() && !project_dir.is_empty() {
                return history_project == project_dir;
            }
            basename(&session.project_name) == project_dir_base
        });
        if let Some(index) = candidate {
            matches[index] = Some(runtime);
            used.insert(runtime.id());
        }
    }
    matches
}

/// Incrementally maintained attention state derived from a session's event
/// stream. Folding events through [`AttentionSummary::apply`] is equivalent to
/// running [`resolve_attention_kind`] over the same event sequence, without
/// replaying history.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct AttentionSummary {
    /// Foreground permission requests that should raise session attention.
    pub pending_permissions: std::collections::HashSet<String>,
    /// Background permissions remain answerable after a foreground turn ends,
    /// but still need resolver-expiry cleanup when their helper retires.
    #[serde(default)]
    pub pending_background_permissions: std::collections::HashSet<String>,
    pub pending_responses: std::collections::HashMap<String, String>, // tool_use_id -> kind
    /// Exact event occurrence for each live resolver. This stays separate
    /// from `pending_responses` so persisted summaries from older builds keep
    /// deserializing with the existing string-valued map.
    #[serde(default)]
    pub pending_response_seqs: std::collections::HashMap<String, u64>,
    pub terminal_prompt_pending: bool,
}

impl AttentionSummary {
    fn remove_pending_response(&mut self, tool_use_id: &str) {
        self.pending_responses.remove(tool_use_id);
        self.pending_response_seqs.remove(tool_use_id);
    }

    /// Fold one event into the summary. Mirrors resolve_attention_kind's match arms.
    pub fn apply(&mut self, event: &SessionEventRecord) {
        match &event.payload {
            SessionEventPayload::PermissionRequired {
                request_id,
                background_task_id,
                ..
            } => {
                if background_task_id.is_some() {
                    self.pending_background_permissions
                        .insert(request_id.clone());
                } else {
                    self.pending_permissions.insert(request_id.clone());
                }
            }
            SessionEventPayload::PermissionResponded { request_id, .. } => {
                self.pending_permissions.remove(request_id);
                self.pending_background_permissions.remove(request_id);
            }
            SessionEventPayload::TerminalPromptRequired { .. } => {
                self.terminal_prompt_pending = true;
            }
            SessionEventPayload::TerminalPromptResolved { .. } => {
                self.terminal_prompt_pending = false;
            }
            SessionEventPayload::ToolUseStarted {
                tool_use_id,
                needs_response: true,
                prompt,
                ..
            } => {
                let attention_kind = match prompt {
                    Some(InteractiveToolPrompt::PlanExit { .. }) => "plan_review",
                    _ => "input_required",
                };
                self.pending_responses
                    .insert(tool_use_id.clone(), attention_kind.to_string());
                self.pending_response_seqs
                    .insert(tool_use_id.clone(), event.seq);
            }
            SessionEventPayload::ToolUseCompleted {
                tool_use_id,
                success,
                ..
            } => {
                let pending_kind = self.pending_responses.get(tool_use_id).map(String::as_str);
                if pending_kind != Some("plan_review") || *success {
                    self.remove_pending_response(tool_use_id);
                }
            }
            SessionEventPayload::InteractiveResponseResult {
                tool_use_id, state, ..
            } if state == "applied"
                || state == "rejected"
                || state == "stale"
                || state.starts_with("stale_")
                || state == "resolver_expired" =>
            {
                self.remove_pending_response(tool_use_id);
            }
            SessionEventPayload::UserPrompt { .. } => {
                self.pending_responses.clear();
                self.pending_response_seqs.clear();
            }
            SessionEventPayload::SessionCompleted { .. } => {
                // Foreground permission resolvers terminate with the turn.
                // Background tasks may remain live and keep their own
                // permission resolver until the task or helper terminates.
                self.pending_permissions.clear();
                self.pending_responses.clear();
                self.pending_response_seqs.clear();
                self.terminal_prompt_pending = false;
            }
            _ => {}
        }
    }

    /// Same priority order as resolve_attention_kind's tail.
    pub fn attention_kind(&self) -> Option<String> {
        if !self.pending_permissions.is_empty() || self.terminal_prompt_pending {
            return Some("permission_required".to_string());
        }

        if self
            .pending_responses
            .values()
            .any(|value| value == "plan_review")
        {
            return Some("plan_review".to_string());
        }

        if self
            .pending_responses
            .values()
            .any(|value| value == "input_required")
        {
            return Some("input_required".to_string());
        }

        None
    }
}

/// Compatibility fold over a full event slice. New code should maintain an
/// [`AttentionSummary`] incrementally instead of replaying events.
pub(crate) fn resolve_attention_kind(events: &[SessionEventRecord]) -> Option<String> {
    let mut summary = AttentionSummary::default();
    for event in events {
        summary.apply(event);
    }
    summary.attention_kind()
}

fn is_runtime_processing(runtime: &WorkspaceRuntimeDescriptor) -> bool {
    match runtime {
        WorkspaceRuntimeDescriptor::LegacyInteractive { status, .. } => status == "running",
        WorkspaceRuntimeDescriptor::Unified { status, .. }
        | WorkspaceRuntimeDescriptor::Native { status, .. } => {
            status == "processing" || status == "initializing"
        }
    }
}

fn can_use_history_fallback_match(
    runtime: &WorkspaceRuntimeDescriptor,
    session: &WorkspaceDecorationSessionInput,
) -> bool {
    runtime.created_at().abs_diff(session.timestamp) <= RUNTIME_HISTORY_FALLBACK_WINDOW_MS
}

fn normalize_runtime_client(client: Option<&str>) -> String {
    match client {
        Some("codex") => "codex".to_string(),
        Some("opencode") => "opencode".to_string(),
        Some("agy") => "agy".to_string(),
        _ => "claude".to_string(),
    }
}

fn normalize_path(path: &str) -> String {
    path.replace('\\', "/")
        .trim_end_matches('/')
        .trim()
        .to_lowercase()
}

fn basename(path: &str) -> String {
    normalize_path(path)
        .split('/')
        .next_back()
        .unwrap_or("")
        .to_string()
}

fn session_key(source: &str, id: &str, codex_isolated: Option<bool>) -> String {
    if source == "codex" && codex_isolated == Some(true) {
        format!("codex:isolated:{id}")
    } else {
        format!("{source}:{id}")
    }
}

fn timestamp_millis(value: DateTime<Utc>) -> u64 {
    value.timestamp_millis().max(0) as u64
}

fn parse_timestamp_millis(value: &str) -> Option<u64> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|timestamp| timestamp.timestamp_millis().max(0) as u64)
}

#[cfg(test)]
mod tests {
    use super::{
        build_workspace_session_decorations, should_replay_decoration_events,
        WorkspaceDecorationSessionInput, WorkspaceRuntimeDescriptor,
    };
    use crate::event_bus::{
        InteractiveToolPrompt, SessionEventPayload, SessionEventRecord, ToolCategory,
    };
    use chrono::Utc;
    use std::collections::HashMap;

    fn session(
        id: &str,
        source: &str,
        timestamp: u64,
        project: &str,
    ) -> WorkspaceDecorationSessionInput {
        WorkspaceDecorationSessionInput {
            codex_isolated: None,
            id: id.to_string(),
            source: source.to_string(),
            timestamp,
            project: project.to_string(),
            project_name: project
                .split('/')
                .next_back()
                .unwrap_or("unknown")
                .to_string(),
            env_name: Some("dev".to_string()),
        }
    }

    #[test]
    fn native_rows_without_provider_ids_keep_their_runtime_across_refreshes() {
        let sessions = ["short", "long", "older", "fallback"]
            .map(|id| session(id, "claude", 200_000, "/repo/a"));
        let mut runtimes =
            ["unknown", "long", "short", "older"].map(|id| WorkspaceRuntimeDescriptor::Native {
                id: id.into(),
                client: "claude".into(),
                status: "idle".into(),
                is_active: true,
                env_name: "dev".into(),
                project_dir: "/repo/a".into(),
                created_at: if id == "older" { 1 } else { 200_000 },
                provider_session_id: (id == "short").then(|| " ".into()),
                codex_isolated: None,
            });
        for _ in 0..runtimes.len() {
            let rows = build_workspace_session_decorations(&sessions, &runtimes, &HashMap::new());
            assert_eq!(
                rows.iter()
                    .map(|r| r.runtime_id.as_deref())
                    .collect::<Vec<_>>(),
                [Some("short"), Some("long"), Some("older"), Some("unknown")]
            );
            runtimes.rotate_left(1);
        }
    }

    #[test]
    fn direct_provider_identity_match_wins_over_fallback() {
        let sessions = vec![
            session("target", "codex", 1000, "/repo/a"),
            session("nearby", "codex", 1001, "/repo/a"),
        ];
        let runtimes = vec![WorkspaceRuntimeDescriptor::Native {
            codex_isolated: None,
            id: "runtime-1".to_string(),
            client: "codex".to_string(),
            status: "processing".to_string(),
            is_active: true,
            env_name: "dev".to_string(),
            project_dir: "/repo/a".to_string(),
            created_at: 1001,
            provider_session_id: Some("target".to_string()),
        }];

        let decorations =
            build_workspace_session_decorations(&sessions, &runtimes, &HashMap::new());

        assert_eq!(decorations.len(), 1);
        assert_eq!(decorations[0].session_key, "codex:target");
        assert_eq!(decorations[0].visual_state, "processing");
    }

    #[test]
    fn copied_codex_ids_and_legacy_fallback_match_only_their_profile() {
        let shared = session("same-id", "codex", 1000, "/repo/a");
        let mut isolated = shared.clone();
        isolated.codex_isolated = Some(true);
        let sessions = vec![shared, isolated];
        let runtimes = [false, true].map(|isolated| WorkspaceRuntimeDescriptor::Native {
            codex_isolated: Some(isolated),
            id: format!("native-{isolated}"),
            client: "codex".into(),
            status: "ready".into(),
            is_active: true,
            env_name: "dev".into(),
            project_dir: "/repo/a".into(),
            created_at: 1000,
            provider_session_id: Some("same-id".into()),
        });
        let decorations =
            build_workspace_session_decorations(&sessions, &runtimes, &HashMap::new());
        assert_eq!(decorations.len(), 2);
        assert!(decorations
            .iter()
            .any(|row| row.session_key == "codex:same-id"
                && row.runtime_id.as_deref() == Some("native-false")));
        assert!(decorations
            .iter()
            .any(|row| row.session_key == "codex:isolated:same-id"
                && row.runtime_id.as_deref() == Some("native-true")));

        let legacy = WorkspaceRuntimeDescriptor::LegacyInteractive {
            codex_isolated: Some(true),
            id: "legacy-isolated".into(),
            client: "codex".into(),
            status: "running".into(),
            is_active: true,
            env_name: "dev".into(),
            project_dir: "/repo/a".into(),
            created_at: 1000,
        };
        let decorations =
            build_workspace_session_decorations(&sessions, &[legacy], &HashMap::new());
        assert_eq!(decorations.len(), 1);
        assert_eq!(decorations[0].session_key, "codex:isolated:same-id");
    }

    #[test]
    fn inactive_native_runtime_cannot_claim_processing_priority() {
        let sessions = vec![session("target", "claude", 1000, "/repo/a")];
        let runtimes = vec![WorkspaceRuntimeDescriptor::Native {
            codex_isolated: None,
            id: "native-stale".to_string(),
            client: "claude".to_string(),
            status: "processing".to_string(),
            is_active: false,
            env_name: "dev".to_string(),
            project_dir: "/repo/a".to_string(),
            created_at: 1000,
            provider_session_id: Some("target".to_string()),
        }];

        let decorations =
            build_workspace_session_decorations(&sessions, &runtimes, &HashMap::new());

        assert_eq!(decorations.len(), 1);
        assert!(!decorations[0].is_active);
        assert_eq!(decorations[0].visual_state, "identity");
        assert_eq!(decorations[0].attention_kind, None);
    }

    #[test]
    fn active_runtime_wins_over_newer_inactive_runtime_for_same_provider_session() {
        let sessions = vec![session("target", "claude", 1000, "/repo/a")];
        let runtimes = vec![
            WorkspaceRuntimeDescriptor::Native {
                codex_isolated: None,
                id: "native-active".to_string(),
                client: "claude".to_string(),
                status: "ready".to_string(),
                is_active: true,
                env_name: "dev".to_string(),
                project_dir: "/repo/a".to_string(),
                created_at: 1000,
                provider_session_id: Some("target".to_string()),
            },
            WorkspaceRuntimeDescriptor::Native {
                codex_isolated: None,
                id: "native-newer-inactive".to_string(),
                client: "claude".to_string(),
                status: "processing".to_string(),
                is_active: false,
                env_name: "dev".to_string(),
                project_dir: "/repo/a".to_string(),
                created_at: 2000,
                provider_session_id: Some("target".to_string()),
            },
        ];

        let decorations =
            build_workspace_session_decorations(&sessions, &runtimes, &HashMap::new());

        assert_eq!(decorations.len(), 1);
        assert_eq!(decorations[0].runtime_id.as_deref(), Some("native-active"));
        assert!(decorations[0].is_active);
    }

    #[test]
    fn active_runtime_wins_over_newer_inactive_runtime_for_fallback_match() {
        let sessions = vec![session("target", "claude", 1000, "/repo/a")];
        let runtimes = vec![
            WorkspaceRuntimeDescriptor::Unified {
                id: "active-fallback".to_string(),
                client: "claude".to_string(),
                status: "ready".to_string(),
                is_active: true,
                env_name: "dev".to_string(),
                project_dir: "/repo/a".to_string(),
                created_at: 1000,
                history_session_id: None,
            },
            WorkspaceRuntimeDescriptor::Unified {
                id: "newer-inactive-fallback".to_string(),
                client: "claude".to_string(),
                status: "processing".to_string(),
                is_active: false,
                env_name: "dev".to_string(),
                project_dir: "/repo/a".to_string(),
                created_at: 2000,
                history_session_id: None,
            },
        ];

        let decorations =
            build_workspace_session_decorations(&sessions, &runtimes, &HashMap::new());

        assert_eq!(decorations.len(), 1);
        assert_eq!(
            decorations[0].runtime_id.as_deref(),
            Some("active-fallback")
        );
        assert!(decorations[0].is_active);
    }

    #[test]
    fn decoration_events_replay_only_for_live_or_attention_capable_statuses() {
        for status in ["idle", "initializing", "processing", "ready", "running"] {
            assert!(
                should_replay_decoration_events(status),
                "{status} should be replayed for live decoration state"
            );
        }

        for status in [
            "stopped",
            "completed",
            "error",
            "closed_idle",
            "interrupted",
            "handoff",
            "handoff_pending",
        ] {
            assert!(
                !should_replay_decoration_events(status),
                "{status} should not replay historical event logs during sidebar polling"
            );
        }
    }

    #[test]
    fn fallback_matches_recent_runtime_by_project_and_env() {
        let sessions = vec![
            session("older", "claude", 1_000, "/repo/a"),
            session("candidate", "claude", 10_000, "/repo/a"),
        ];
        let runtimes = vec![WorkspaceRuntimeDescriptor::Unified {
            id: "runtime-1".to_string(),
            client: "claude".to_string(),
            status: "ready".to_string(),
            is_active: true,
            env_name: "dev".to_string(),
            project_dir: "/repo/a".to_string(),
            created_at: 10_500,
            history_session_id: None,
        }];

        let decorations =
            build_workspace_session_decorations(&sessions, &runtimes, &HashMap::new());

        assert_eq!(decorations.len(), 1);
        assert_eq!(decorations[0].session_key, "claude:candidate");
        assert_eq!(decorations[0].visual_state, "identity");
        assert!(decorations[0].is_active);
    }

    #[test]
    fn attention_summary_fold_matches_legacy_resolve_over_representative_sequences() {
        let sequences: Vec<Vec<SessionEventPayload>> = vec![
            // Unresolved permission stays pending.
            vec![permission_required_payload("req-1")],
            // Permission that gets responded to clears.
            vec![
                permission_required_payload("req-1"),
                permission_responded_payload("req-1"),
            ],
            // plan_review tool-use persists when completion fails.
            vec![
                plan_review_started_payload("toolu-plan"),
                tool_use_completed_payload("toolu-plan", false),
            ],
            // plan_review tool-use clears on successful completion.
            vec![
                plan_review_started_payload("toolu-plan"),
                tool_use_completed_payload("toolu-plan", true),
            ],
            // input_required tool-use clears on any completion.
            vec![
                input_required_started_payload("toolu-input"),
                tool_use_completed_payload("toolu-input", false),
            ],
            // UserPrompt resets pending tool responses but not permissions.
            vec![
                input_required_started_payload("toolu-input"),
                SessionEventPayload::UserPrompt {
                    text: "next turn".to_string(),
                    image_count: 0,
                    client_message_id: None,
                    images: None,
                    annotations: None,
                    canonical_hash: None,
                    origin: None,
                },
            ],
            // Terminal prompt set/clear.
            vec![
                SessionEventPayload::TerminalPromptRequired {
                    prompt_kind: crate::event_bus::TerminalPromptKind::Permission,
                    prompt_text: "Allow Bash?".to_string(),
                },
                SessionEventPayload::TerminalPromptResolved {
                    prompt_kind: crate::event_bus::TerminalPromptKind::Permission,
                    approved: true,
                },
            ],
            // SessionCompleted resets every attention channel.
            vec![
                permission_required_payload("req-1"),
                plan_review_started_payload("toolu-plan"),
                SessionEventPayload::TerminalPromptRequired {
                    prompt_kind: crate::event_bus::TerminalPromptKind::Permission,
                    prompt_text: "Allow Bash?".to_string(),
                },
                SessionEventPayload::SessionCompleted {
                    reason: "done".to_string(),
                },
            ],
            // Priority: pending permission outranks plan_review and input_required.
            vec![
                permission_required_payload("req-1"),
                plan_review_started_payload("toolu-plan"),
                input_required_started_payload("toolu-input"),
            ],
            // Priority: plan_review outranks input_required.
            vec![
                plan_review_started_payload("toolu-plan"),
                input_required_started_payload("toolu-input"),
            ],
        ];

        for (index, payloads) in sequences.into_iter().enumerate() {
            let records = event_records(&payloads);
            let mut summary = super::AttentionSummary::default();
            for record in &records {
                summary.apply(record);
            }

            assert_eq!(
                summary.attention_kind(),
                super::resolve_attention_kind(&records),
                "incremental fold diverged from legacy resolve for sequence {index}"
            );
        }
    }

    #[test]
    fn attention_summary_reports_expected_kinds_for_key_sequences() {
        let pending_permission = event_records(&[permission_required_payload("req-1")]);
        let mut permission_summary = super::AttentionSummary::default();
        for record in &pending_permission {
            permission_summary.apply(record);
        }
        assert_eq!(
            permission_summary.attention_kind().as_deref(),
            Some("permission_required")
        );

        let mut plan_review_summary = super::AttentionSummary::default();
        for record in event_records(&[
            plan_review_started_payload("toolu-plan"),
            tool_use_completed_payload("toolu-plan", false),
        ]) {
            plan_review_summary.apply(&record);
        }
        assert_eq!(
            plan_review_summary.attention_kind().as_deref(),
            Some("plan_review")
        );

        let mut background_permission_summary = super::AttentionSummary::default();
        for record in event_records(&[
            SessionEventPayload::PermissionRequired {
                request_id: "req-background".to_string(),
                tool_use_id: Some("toolu-background".to_string()),
                tool_name: "Bash".to_string(),
                input_summary: None,
                background_task_id: Some("task-background".to_string()),
            },
            SessionEventPayload::SessionCompleted {
                reason: "foreground done".to_string(),
            },
        ]) {
            background_permission_summary.apply(&record);
        }
        assert_eq!(background_permission_summary.attention_kind(), None);
        assert!(background_permission_summary
            .pending_background_permissions
            .contains("req-background"));
        background_permission_summary
            .apply(&event_records(&[permission_responded_payload("req-background")])[0]);
        assert!(background_permission_summary
            .pending_background_permissions
            .is_empty());
    }

    fn event_records(payloads: &[SessionEventPayload]) -> Vec<SessionEventRecord> {
        payloads
            .iter()
            .enumerate()
            .map(|(index, payload)| SessionEventRecord {
                runtime_id: "runtime-attention".to_string(),
                seq: index as u64 + 1,
                occurred_at: Utc::now(),
                payload: payload.clone(),
            })
            .collect()
    }

    fn permission_required_payload(request_id: &str) -> SessionEventPayload {
        SessionEventPayload::PermissionRequired {
            request_id: request_id.to_string(),
            tool_use_id: Some("toolu-perm".to_string()),
            tool_name: "Bash".to_string(),
            input_summary: None,
            background_task_id: None,
        }
    }

    fn permission_responded_payload(request_id: &str) -> SessionEventPayload {
        SessionEventPayload::PermissionResponded {
            request_id: request_id.to_string(),
            tool_use_id: Some("toolu-perm".to_string()),
            approved: true,
            responder: "desktop".to_string(),
        }
    }

    fn plan_review_started_payload(tool_use_id: &str) -> SessionEventPayload {
        tool_use_started_payload(
            tool_use_id,
            Some(InteractiveToolPrompt::PlanExit {
                allowed_prompts: vec![],
                plan_summary: None,
            }),
        )
    }

    fn input_required_started_payload(tool_use_id: &str) -> SessionEventPayload {
        tool_use_started_payload(tool_use_id, None)
    }

    fn tool_use_started_payload(
        tool_use_id: &str,
        prompt: Option<InteractiveToolPrompt>,
    ) -> SessionEventPayload {
        SessionEventPayload::ToolUseStarted {
            tool_use_id: tool_use_id.to_string(),
            category: ToolCategory::UserInput {
                kind: crate::event_bus::UserInputKind::PlanExit,
                raw_name: "ExitPlanMode".to_string(),
            },
            raw_name: "ExitPlanMode".to_string(),
            input_summary: String::new(),
            needs_response: true,
            prompt,
            todo_snapshot: None,
        }
    }

    fn tool_use_completed_payload(tool_use_id: &str, success: bool) -> SessionEventPayload {
        SessionEventPayload::ToolUseCompleted {
            tool_use_id: tool_use_id.to_string(),
            raw_name: "ExitPlanMode".to_string(),
            result_summary: "completed".to_string(),
            result_content: None,
            success,
            todo_snapshot: None,
        }
    }

    #[test]
    fn unified_events_promote_plan_review_attention() {
        let sessions = vec![session("target", "claude", 1000, "/repo/a")];
        let runtimes = vec![WorkspaceRuntimeDescriptor::Unified {
            id: "runtime-1".to_string(),
            client: "claude".to_string(),
            status: "processing".to_string(),
            is_active: true,
            env_name: "dev".to_string(),
            project_dir: "/repo/a".to_string(),
            created_at: 1000,
            history_session_id: Some("target".to_string()),
        }];
        let event = SessionEventRecord {
            runtime_id: "runtime-1".to_string(),
            seq: 1,
            occurred_at: Utc::now(),
            payload: SessionEventPayload::ToolUseStarted {
                tool_use_id: "tool-1".to_string(),
                category: ToolCategory::UserInput {
                    kind: crate::event_bus::UserInputKind::PlanExit,
                    raw_name: "ExitPlanMode".to_string(),
                },
                raw_name: "ExitPlanMode".to_string(),
                input_summary: String::new(),
                needs_response: true,
                prompt: Some(InteractiveToolPrompt::PlanExit {
                    allowed_prompts: vec![],
                    plan_summary: None,
                }),
                todo_snapshot: None,
            },
        };
        let mut attention_by_runtime = HashMap::new();
        let mut summary = super::AttentionSummary::default();
        summary.apply(&event);
        attention_by_runtime.insert("runtime-1".to_string(), summary);

        let decorations =
            build_workspace_session_decorations(&sessions, &runtimes, &attention_by_runtime);

        assert_eq!(decorations.len(), 1);
        assert_eq!(decorations[0].visual_state, "attention");
        assert_eq!(
            decorations[0].attention_kind.as_deref(),
            Some("plan_review")
        );
    }

    #[test]
    fn native_events_promote_permission_attention() {
        let sessions = vec![session("target", "claude", 1000, "/repo/a")];
        let runtimes = vec![WorkspaceRuntimeDescriptor::Native {
            codex_isolated: None,
            id: "native-1".to_string(),
            client: "claude".to_string(),
            status: "processing".to_string(),
            is_active: true,
            env_name: "dev".to_string(),
            project_dir: "/repo/a".to_string(),
            created_at: 1000,
            provider_session_id: Some("target".to_string()),
        }];
        let event = SessionEventRecord {
            runtime_id: "native-1".to_string(),
            seq: 1,
            occurred_at: Utc::now(),
            payload: SessionEventPayload::PermissionRequired {
                request_id: "req-1".to_string(),
                tool_use_id: Some("tool-1".to_string()),
                tool_name: "Bash".to_string(),
                input_summary: None,
                background_task_id: None,
            },
        };
        let mut attention_by_runtime = HashMap::new();
        let mut summary = super::AttentionSummary::default();
        summary.apply(&event);
        attention_by_runtime.insert("native-1".to_string(), summary);

        let decorations =
            build_workspace_session_decorations(&sessions, &runtimes, &attention_by_runtime);

        assert_eq!(decorations.len(), 1);
        assert_eq!(decorations[0].session_key, "claude:target");
        assert_eq!(decorations[0].visual_state, "attention");
        assert_eq!(
            decorations[0].attention_kind.as_deref(),
            Some("permission_required")
        );
    }

    #[test]
    fn normalize_runtime_client_preserves_agy() {
        assert_eq!(super::normalize_runtime_client(Some("agy")), "agy");
        assert_eq!(super::normalize_runtime_client(Some("codex")), "codex");
        assert_eq!(super::normalize_runtime_client(Some("opencode")), "opencode");
        assert_eq!(super::normalize_runtime_client(None), "claude");
    }
}
