use crate::workspace_decorations::AttentionSummary;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

pub const DEFAULT_SESSION_EVENT_CAPACITY: usize = 500;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum UserInputKind {
    Question,
    PlanEntry,
    PlanExit,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "category", rename_all = "snake_case")]
pub enum ToolCategory {
    UserInput {
        kind: UserInputKind,
        raw_name: String,
    },
    FileOp {
        raw_name: String,
    },
    Execution {
        raw_name: String,
    },
    Search {
        raw_name: String,
    },
    TaskMgmt {
        raw_name: String,
    },
    Unknown {
        raw_name: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ToolQuestionOption {
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ToolQuestionPrompt {
    pub question: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    #[serde(rename = "multiSelect")]
    pub multi_select: bool,
    pub options: Vec<ToolQuestionOption>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "prompt_type", rename_all = "snake_case")]
pub enum InteractiveToolPrompt {
    AskUserQuestion {
        questions: Vec<ToolQuestionPrompt>,
    },
    PlanEntry,
    PlanExit {
        #[serde(default)]
        allowed_prompts: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        plan_summary: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TerminalPromptKind {
    Permission,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ContextUsageCategory {
    pub name: String,
    pub tokens: u64,
}

/// Upstream self-reported usage for one routed request. Providers differ in
/// WHERE they report (DeepSeek: message_start; GLM: message_delta cumulative),
/// so the router normalizes with per-field max() across frames.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct RoutedUsageTotals {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_creation_tokens: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SessionUsageModelEntry {
    pub model: String,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_creation_tokens: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionPromptImage {
    pub media_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base64_data: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub storage_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub byte_size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TodoSnapshotItemV1 {
    pub id: String,
    pub text: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_text: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TodoSnapshotV1 {
    pub version: u8,
    pub provider: String,
    pub source: String,
    pub revision: u64,
    pub items: Vec<TodoSnapshotItemV1>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SessionPromptAnnotation {
    pub quote: String,
    pub note: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum NativeBackgroundTaskStatus {
    Pending,
    Running,
    Paused,
    Stopping,
    Settling,
    Completed,
    Failed,
    Stopped,
    Interrupted,
}

impl NativeBackgroundTaskStatus {
    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            Self::Completed | Self::Failed | Self::Stopped | Self::Interrupted
        )
    }

    pub fn can_stop(self) -> bool {
        matches!(self, Self::Pending | Self::Running | Self::Paused)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NativeBackgroundTaskUsage {
    pub total_tokens: u64,
    pub tool_uses: u64,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NativeBackgroundTask {
    pub task_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_use_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workflow_name: Option<String>,
    pub description: String,
    pub status: NativeBackgroundTaskStatus,
    pub started_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress_summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_tool_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<NativeBackgroundTaskUsage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal_summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skip_transcript: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_request_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_failed: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RuntimeConfigOptionChoice {
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RuntimeConfigOptionsState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_effort: Option<String>,
    #[serde(default)]
    pub supports_effort: bool,
    #[serde(default)]
    pub models: Vec<RuntimeConfigOptionChoice>,
    #[serde(default)]
    pub efforts: Vec<RuntimeConfigOptionChoice>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SessionEventPayload {
    UserPrompt {
        text: String,
        image_count: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        client_message_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        images: Option<Vec<SessionPromptImage>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        annotations: Option<Vec<SessionPromptAnnotation>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        canonical_hash: Option<String>,
        /// Paired remote device that sent this prompt through the relay.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        origin: Option<String>,
    },
    /// Correlation from an actual native-helper invocation. This does not
    /// deduplicate external client IDs and is independent of session status.
    InputOperation {
        operation_id: String,
        client_message_ids: Vec<String>,
        provider: String,
        stage: String,
        detail: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        command_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        provider_turn_id: Option<String>,
    },
    SystemMessage {
        message: String,
    },
    Lifecycle {
        stage: String,
        detail: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        assistant_message_uuid: Option<String>,
        /// Canonical foreground command id (== SDK user-message uuid) when the
        /// helper stamped this lifecycle edge with command ownership.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        command_id: Option<String>,
        /// Helper-side query generation that produced this event (fence).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        query_generation: Option<u64>,
        /// SDK-echoed user message uuid on turn terminals.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        user_message_uuid: Option<String>,
    },
    ClaudeJson {
        message_type: Option<String>,
        raw_json: String,
    },
    #[serde(rename = "stderr_line", alias = "std_err_line")]
    StdErrLine {
        line: String,
    },
    AssistantChunk {
        text: String,
    },
    ToolUseStarted {
        tool_use_id: String,
        category: ToolCategory,
        raw_name: String,
        input_summary: String,
        needs_response: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        prompt: Option<InteractiveToolPrompt>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        todo_snapshot: Option<TodoSnapshotV1>,
    },
    ToolUseCompleted {
        tool_use_id: String,
        raw_name: String,
        result_summary: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        result_content: Option<String>,
        success: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        todo_snapshot: Option<TodoSnapshotV1>,
    },
    PermissionRequired {
        request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tool_use_id: Option<String>,
        tool_name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        input_summary: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        background_task_id: Option<String>,
    },
    PermissionResponded {
        request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tool_use_id: Option<String>,
        approved: bool,
        responder: String,
    },
    CheckpointCreated {
        provider: String,
        checkpoint_id: String,
        provider_session_id: Option<String>,
        prompt_summary: Option<String>,
        source: String,
    },
    FilesRewound {
        provider: String,
        checkpoint_id: String,
        files_changed: Vec<String>,
        insertions: Option<i64>,
        deletions: Option<i64>,
    },
    FileRewindFailed {
        provider: String,
        checkpoint_id: String,
        error: String,
    },
    SessionCompleted {
        reason: String,
    },
    TerminalPromptRequired {
        prompt_kind: TerminalPromptKind,
        prompt_text: String,
    },
    TerminalPromptResolved {
        prompt_kind: TerminalPromptKind,
        approved: bool,
    },
    GapNotification {
        last_seen_seq: u64,
        oldest_available_seq: u64,
    },
    /// Completed main-agent turn. `elapsed_ms` is frozen at the helper's terminal
    /// boundary using a monotonic clock, including tool execution and waiting.
    /// `generation_ms` sums streamed first→last delta per model response, so it
    /// excludes time to first token; absent when the provider does not stream.
    TurnMetrics {
        operation_id: String,
        provider: String,
        output_tokens: u64,
        elapsed_ms: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        generation_ms: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ttft_ms: Option<u64>,
    },
    /// Throttled live counter for the running main-agent turn. Output tokens
    /// estimate the response in flight until its usage lands; superseded by
    /// `TurnMetrics` once the turn completes.
    TurnProgress {
        operation_id: String,
        provider: String,
        output_tokens: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        generation_ms: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ttft_ms: Option<u64>,
    },
    TokenUsage {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        operation_id: Option<String>,
        provider: String,
        input_tokens: u64,
        output_tokens: u64,
        cache_read_tokens: u64,
        cache_creation_tokens: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        total_cost_usd: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        scope: Option<String>,
    },
    /// Router request LEDGER entry for dynamically routed sessions. One event
    /// per completed forwarded /v1/messages request. This is an INDEPENDENT
    /// sub-route observation channel: it never feeds, corrects, or replaces
    /// the product's primary session total (the SDK /usage snapshot), and the
    /// two are never summed or reconciled in the UI.
    ///
    /// `sub_route` classifies request IDENTITY (background alias,
    /// subagent:<type> marker, explicit authenticated route override) — not
    /// target-env difference. Main-agent entries (`sub_route: false`) are
    /// retained for observability and MUST be excluded from sub-route UI.
    ///
    /// `usage` is upstream self-reported SSE usage — observational, not a
    /// billing statement — and is None when the stream carried no parseable
    /// usage frame (interrupted streams, non-200, providers that omit usage).
    /// Consumers must never render missing usage as zero.
    RoutedRequest {
        provider: String,
        /// Stable per-forward identity; retries are distinct requests.
        request_id: String,
        target_env: String,
        /// Identity classification: true for background/subagent/explicit
        /// route requests, false for the main agent thread.
        #[serde(default)]
        sub_route: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        /// Logical routing key that selected this target (background,
        /// subagent:Explore, ...) when known.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        logical_key: Option<String>,
        status: u16,
        /// False when the stream ended incomplete (client cancel / upstream
        /// error mid-stream) — usage may be partial even when present.
        complete: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        usage: Option<RoutedUsageTotals>,
    },
    ContextUsage {
        provider: String,
        used_tokens: u64,
        max_tokens: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        raw_max_tokens: Option<u64>,
        percentage: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        auto_compact_threshold: Option<u64>,
        is_auto_compact_enabled: bool,
        model: String,
        categories: Vec<ContextUsageCategory>,
    },
    SessionUsage {
        provider: String,
        input_tokens: u64,
        output_tokens: u64,
        cache_read_tokens: u64,
        cache_creation_tokens: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cost_usd: Option<f64>,
        #[serde(default)]
        model_usage: Vec<SessionUsageModelEntry>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        subscription_type: Option<String>,
        #[serde(default)]
        rate_limits_available: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rate_limits: Option<serde_json::Value>,
    },
    RuntimeSettingsChanged {
        state: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        query_generation: Option<u64>,
        env_name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        effort: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        perm_mode: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        permission_scope: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pending_env_name: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pending_effort: Option<String>,
    },
    /// Explicit receipt for an interactive (Ask/Plan) reply: applied to a live
    /// resolver, rejected, or stale because no resolver exists in this helper
    /// generation. Missing resolvers are never silent successes.
    InteractiveResponseResult {
        tool_use_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        control_request_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        prompt_type: Option<String>,
        state: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        query_generation: Option<u64>,
    },
    BackgroundTasksChanged {
        tasks: Vec<NativeBackgroundTask>,
    },
    BackgroundTaskUpdated {
        task: NativeBackgroundTask,
    },
    RuntimeConfigOptionsUpdated {
        provider: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        current_model: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        current_effort: Option<String>,
        #[serde(default)]
        supports_effort: bool,
        #[serde(default)]
        models: Vec<RuntimeConfigOptionChoice>,
        #[serde(default)]
        efforts: Vec<RuntimeConfigOptionChoice>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SessionEventRecord {
    pub runtime_id: String,
    pub seq: u64,
    pub occurred_at: DateTime<Utc>,
    pub payload: SessionEventPayload,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ReplayBatch {
    #[serde(default)]
    pub source_available: bool,
    pub gap_detected: bool,
    pub truncated: bool,
    #[serde(default)]
    pub unloaded_gap_starts: Vec<u64>,
    pub oldest_available_seq: Option<u64>,
    pub newest_available_seq: Option<u64>,
    pub events: Vec<SessionEventRecord>,
}

/// A bounded, cursor-addressed slice of persisted native events.
///
/// Pagination state is deliberately separate from integrity state: `has_more`
/// only means the caller has not reached the fixed snapshot boundary yet. It
/// must never be presented as missing transcript data. `gap_detected`,
/// `decode_failure_count`, `oversized_event_count`, and `source_available` are
/// the authoritative integrity signals.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct NativeEventReplayPage {
    #[serde(default)]
    pub source_available: bool,
    pub gap_detected: bool,
    #[serde(default)]
    pub decode_failure_count: u64,
    /// Replay rows that were deliberately omitted because one event could not
    /// fit inside the hard serialized page budget. The raw cursor still
    /// advances across these rows so callers cannot retry forever.
    #[serde(default)]
    pub oversized_event_count: u64,
    pub oldest_available_seq: Option<u64>,
    pub snapshot_newest_seq: Option<u64>,
    pub next_cursor: Option<u64>,
    pub has_more: bool,
    pub events: Vec<SessionEventRecord>,
}

pub fn replay_records(records: &[SessionEventRecord], last_seen_seq: Option<u64>) -> ReplayBatch {
    let oldest_available_seq = records.first().map(|event| event.seq);
    let newest_available_seq = records.last().map(|event| event.seq);
    let gap_detected = match (last_seen_seq, oldest_available_seq) {
        (Some(last_seen), Some(oldest)) => last_seen.saturating_add(1) < oldest,
        _ => false,
    };

    let events = match last_seen_seq {
        Some(last_seen) => records
            .iter()
            .filter(|event| event.seq > last_seen)
            .cloned()
            .collect(),
        None => records.to_vec(),
    };

    ReplayBatch {
        source_available: true,
        gap_detected,
        truncated: false,
        unloaded_gap_starts: Vec::new(),
        oldest_available_seq,
        newest_available_seq,
        events,
    }
}

pub struct SessionStore {
    runtime_id: String,
    capacity: usize,
    next_seq: u64,
    events: VecDeque<SessionEventRecord>,
    attention: AttentionSummary,
}

impl SessionStore {
    pub fn new(runtime_id: impl Into<String>) -> Self {
        Self::with_capacity(runtime_id, DEFAULT_SESSION_EVENT_CAPACITY)
    }

    pub fn with_capacity(runtime_id: impl Into<String>, capacity: usize) -> Self {
        assert!(
            capacity > 0,
            "session event capacity must be greater than zero"
        );

        Self {
            runtime_id: runtime_id.into(),
            capacity,
            next_seq: 1,
            events: VecDeque::with_capacity(capacity),
            attention: AttentionSummary::default(),
        }
    }

    pub fn with_start_seq(runtime_id: impl Into<String>, start_seq: u64) -> Self {
        Self {
            runtime_id: runtime_id.into(),
            capacity: DEFAULT_SESSION_EVENT_CAPACITY,
            next_seq: start_seq,
            events: VecDeque::with_capacity(DEFAULT_SESSION_EVENT_CAPACITY),
            attention: AttentionSummary::default(),
        }
    }

    pub fn ensure_min_next_seq(&mut self, min_seq: u64) {
        if self.next_seq < min_seq {
            self.next_seq = min_seq;
        }
    }

    pub fn append(&mut self, payload: SessionEventPayload) -> SessionEventRecord {
        let record = SessionEventRecord {
            runtime_id: self.runtime_id.clone(),
            seq: self.next_seq,
            occurred_at: Utc::now(),
            payload,
        };
        self.next_seq += 1;
        self.attention.apply(&record);

        if self.events.len() == self.capacity {
            self.events.pop_front();
        }

        self.events.push_back(record.clone());
        record
    }

    /// Incrementally maintained attention state for everything appended to
    /// this store. Unlike the bounded event buffer, the summary is never
    /// evicted, so it matches folding the complete event stream.
    pub fn attention_summary(&self) -> AttentionSummary {
        self.attention.clone()
    }

    pub fn events_since(&self, last_seen_seq: Option<u64>) -> ReplayBatch {
        let records = self.events.iter().cloned().collect::<Vec<_>>();
        let mut batch = replay_records(&records, last_seen_seq);
        // A full replay from the bounded in-memory store is only complete
        // when it still starts at the beginning of the runtime sequence.
        // Reconnected stores may start above 1 and long-running stores evict
        // their oldest rows once they reach capacity.
        if last_seen_seq.is_none()
            && batch
                .oldest_available_seq
                .is_some_and(|oldest_seq| oldest_seq > 1)
        {
            batch.truncated = true;
        }
        batch
    }

    pub fn len(&self) -> usize {
        self.events.len()
    }

    pub fn is_empty(&self) -> bool {
        self.events.is_empty()
    }

    pub fn oldest_seq(&self) -> Option<u64> {
        self.events.front().map(|event| event.seq)
    }

    pub fn newest_seq(&self) -> Option<u64> {
        self.events.back().map(|event| event.seq)
    }
}

#[cfg(test)]
mod tests {
    use super::{
        ContextUsageCategory, InteractiveToolPrompt, NativeBackgroundTask,
        NativeBackgroundTaskStatus, NativeBackgroundTaskUsage, SessionEventPayload, SessionStore,
        TodoSnapshotItemV1, TodoSnapshotV1, ToolCategory, ToolQuestionOption, ToolQuestionPrompt,
        UserInputKind,
    };

    #[test]
    fn session_store_emits_monotonic_sequence_numbers() {
        let mut store = SessionStore::new("runtime-1");

        assert!(store.is_empty());

        let first = store.append(SessionEventPayload::SystemMessage {
            message: "boot".to_string(),
        });
        let second = store.append(SessionEventPayload::AssistantChunk {
            text: "hello".to_string(),
        });
        let third = store.append(SessionEventPayload::SessionCompleted {
            reason: "done".to_string(),
        });

        assert_eq!(first.seq, 1);
        assert_eq!(second.seq, 2);
        assert_eq!(third.seq, 3);
        assert_eq!(store.len(), 3);
        assert_eq!(store.oldest_seq(), Some(1));
        assert_eq!(store.newest_seq(), Some(3));
    }

    #[test]
    fn session_store_replays_only_unseen_events() {
        let mut store = SessionStore::with_capacity("runtime-1", 5);
        store.append(SessionEventPayload::SystemMessage {
            message: "boot".to_string(),
        });
        store.append(SessionEventPayload::AssistantChunk {
            text: "step-1".to_string(),
        });
        store.append(SessionEventPayload::AssistantChunk {
            text: "step-2".to_string(),
        });

        let replay = store.events_since(Some(1));

        assert!(!replay.gap_detected);
        assert_eq!(replay.events.len(), 2);
        assert_eq!(replay.events[0].seq, 2);
        assert_eq!(replay.events[1].seq, 3);
    }

    #[test]
    fn tool_use_started_round_trips_with_lightweight_prompt_payload() {
        let payload = SessionEventPayload::ToolUseStarted {
            tool_use_id: "toolu-1".to_string(),
            category: ToolCategory::UserInput {
                kind: UserInputKind::Question,
                raw_name: "AskUserQuestion".to_string(),
            },
            raw_name: "AskUserQuestion".to_string(),
            input_summary: "需要用户回答 1 个问题".to_string(),
            needs_response: true,
            prompt: Some(InteractiveToolPrompt::AskUserQuestion {
                questions: vec![ToolQuestionPrompt {
                    question: "Which one?".to_string(),
                    header: Some("Choice".to_string()),
                    multi_select: false,
                    options: vec![
                        ToolQuestionOption {
                            label: "A".to_string(),
                            description: None,
                            preview: None,
                        },
                        ToolQuestionOption {
                            label: "B".to_string(),
                            description: Some("Preferred".to_string()),
                            preview: None,
                        },
                    ],
                }],
            }),
            todo_snapshot: None,
        };

        let encoded = serde_json::to_string(&payload).expect("serialize");
        let decoded: SessionEventPayload = serde_json::from_str(&encoded).expect("deserialize");
        assert_eq!(decoded, payload);
    }

    #[test]
    fn legacy_tool_events_without_todo_snapshot_still_deserialize() {
        let started: SessionEventPayload = serde_json::from_str(
            r#"{"type":"tool_use_started","tool_use_id":"toolu-legacy-start","category":{"category":"task_mgmt","raw_name":"TodoWrite"},"raw_name":"TodoWrite","input_summary":"1 todo","needs_response":false}"#,
        )
        .expect("deserialize legacy tool start");
        let completed: SessionEventPayload = serde_json::from_str(
            r#"{"type":"tool_use_completed","tool_use_id":"toolu-legacy-complete","raw_name":"TaskUpdate","result_summary":"updated","success":true}"#,
        )
        .expect("deserialize legacy tool completion");

        assert!(matches!(
            started,
            SessionEventPayload::ToolUseStarted {
                todo_snapshot: None,
                ..
            }
        ));
        assert!(matches!(
            completed,
            SessionEventPayload::ToolUseCompleted {
                todo_snapshot: None,
                ..
            }
        ));
    }

    #[test]
    fn user_prompt_client_message_id_round_trips_and_legacy_events_remain_compatible() {
        let payload = SessionEventPayload::UserPrompt {
            text: "queued follow-up".to_string(),
            image_count: 0,
            client_message_id: Some("client-message-1".to_string()),
            images: None,
            annotations: None,
            canonical_hash: Some("hash-1".to_string()),
            origin: None,
        };

        let encoded = serde_json::to_value(&payload).expect("serialize user prompt");
        assert_eq!(encoded["client_message_id"], "client-message-1");
        let decoded: SessionEventPayload =
            serde_json::from_value(encoded).expect("deserialize user prompt");
        assert_eq!(decoded, payload);

        let legacy: SessionEventPayload = serde_json::from_str(
            r#"{"type":"user_prompt","text":"legacy prompt","image_count":0}"#,
        )
        .expect("deserialize legacy user prompt");
        assert!(matches!(
            &legacy,
            SessionEventPayload::UserPrompt {
                client_message_id: None,
                ..
            }
        ));
        let legacy_reencoded =
            serde_json::to_value(legacy).expect("re-serialize legacy user prompt");
        assert!(legacy_reencoded.get("client_message_id").is_none());
    }

    #[test]
    fn input_operation_preserves_batch_ids_without_inventing_a_provider_turn_id() {
        let raw = serde_json::json!({
            "type": "input_operation",
            "operation_id": "invocation-a",
            "client_message_ids": ["client-a", "client-b"],
            "provider": "claude",
            "stage": "completed",
            "detail": "SDK completed the matching command",
            "command_id": "command-a"
        });
        let payload: SessionEventPayload = serde_json::from_value(raw.clone()).unwrap();
        assert_eq!(serde_json::to_value(payload).unwrap(), raw);
        let legacy: SessionEventPayload = serde_json::from_str(
            r#"{"type":"lifecycle","stage":"turn_completed","detail":"legacy"}"#,
        ).unwrap();
        assert!(matches!(legacy, SessionEventPayload::Lifecycle { command_id: None, .. }));
    }

    #[test]
    fn todo_snapshot_round_trips_long_text_on_tool_events() {
        let long_text = "preserve this todo detail ".repeat(32);
        let snapshot = TodoSnapshotV1 {
            version: 1,
            provider: "claude".to_string(),
            source: "TodoWrite".to_string(),
            revision: 7,
            items: vec![TodoSnapshotItemV1 {
                id: "todo-long".to_string(),
                text: long_text.clone(),
                status: "in_progress".to_string(),
                active_text: Some("Preserving the full task detail".to_string()),
            }],
        };
        let payloads = [
            SessionEventPayload::ToolUseStarted {
                tool_use_id: "toolu-todo-start".to_string(),
                category: ToolCategory::TaskMgmt {
                    raw_name: "TodoWrite".to_string(),
                },
                raw_name: "TodoWrite".to_string(),
                input_summary: "1 todo".to_string(),
                needs_response: false,
                prompt: None,
                todo_snapshot: Some(snapshot.clone()),
            },
            SessionEventPayload::ToolUseCompleted {
                tool_use_id: "toolu-todo-complete".to_string(),
                raw_name: "TodoWrite".to_string(),
                result_summary: "updated".to_string(),
                result_content: None,
                success: true,
                todo_snapshot: Some(snapshot.clone()),
            },
        ];

        for payload in payloads {
            let encoded = serde_json::to_value(&payload).expect("serialize todo snapshot event");
            assert_eq!(encoded["todo_snapshot"]["items"][0]["text"], long_text);
            let decoded: SessionEventPayload =
                serde_json::from_value(encoded).expect("deserialize todo snapshot event");
            assert_eq!(decoded, payload);
        }
    }

    #[test]
    fn permission_events_preserve_optional_tool_use_correlation() {
        let required = SessionEventPayload::PermissionRequired {
            request_id: "req-sdk-1".to_string(),
            tool_use_id: Some("toolu-1".to_string()),
            tool_name: "Bash".to_string(),
            input_summary: Some("pnpm test".to_string()),
            background_task_id: Some("task-1".to_string()),
        };
        let responded = SessionEventPayload::PermissionResponded {
            request_id: "req-sdk-1".to_string(),
            tool_use_id: Some("toolu-1".to_string()),
            approved: true,
            responder: "desktop".to_string(),
        };

        for payload in [required, responded] {
            let encoded = serde_json::to_value(&payload).expect("serialize");
            assert_eq!(encoded["tool_use_id"], "toolu-1");
            let decoded: SessionEventPayload =
                serde_json::from_value(encoded).expect("deserialize permission event");
            assert_eq!(decoded, payload);
        }

        let legacy: SessionEventPayload = serde_json::from_str(
            r#"{"type":"permission_required","request_id":"req-legacy","tool_name":"Bash"}"#,
        )
        .expect("deserialize legacy permission request");
        assert_eq!(
            legacy,
            SessionEventPayload::PermissionRequired {
                request_id: "req-legacy".to_string(),
                tool_use_id: None,
                tool_name: "Bash".to_string(),
                input_summary: None,
                background_task_id: None,
            }
        );
    }

    #[test]
    fn file_checkpoint_events_round_trip() {
        let checkpoint = SessionEventPayload::CheckpointCreated {
            provider: "claude".to_string(),
            checkpoint_id: "checkpoint-1".to_string(),
            provider_session_id: Some("session-1".to_string()),
            prompt_summary: Some("edit example.txt".to_string()),
            source: "claude-file-checkpoint".to_string(),
        };
        let rewind = SessionEventPayload::FilesRewound {
            provider: "claude".to_string(),
            checkpoint_id: "checkpoint-1".to_string(),
            files_changed: vec!["example.txt".to_string()],
            insertions: Some(0),
            deletions: Some(3),
        };
        let failure = SessionEventPayload::FileRewindFailed {
            provider: "claude".to_string(),
            checkpoint_id: "checkpoint-1".to_string(),
            error: "No file checkpoint found for message".to_string(),
        };

        for payload in [checkpoint, rewind, failure] {
            let encoded = serde_json::to_string(&payload).expect("serialize");
            let decoded: SessionEventPayload = serde_json::from_str(&encoded).expect("deserialize");
            assert_eq!(decoded, payload);
        }
    }

    #[test]
    fn stderr_line_uses_helper_protocol_name_and_accepts_legacy_alias() {
        let payload = SessionEventPayload::StdErrLine {
            line: "Native CLI binary not found".to_string(),
        };

        let encoded = serde_json::to_value(&payload).expect("serialize");
        assert_eq!(encoded["type"], "stderr_line");

        let decoded: SessionEventPayload =
            serde_json::from_str(r#"{"type":"std_err_line","line":"legacy"}"#)
                .expect("deserialize legacy alias");

        assert_eq!(
            decoded,
            SessionEventPayload::StdErrLine {
                line: "legacy".to_string(),
            }
        );
    }

    #[test]
    fn usage_events_round_trip_with_context_window_snapshot() {
        let payload = SessionEventPayload::ContextUsage {
            provider: "codex".to_string(),
            used_tokens: 167_000,
            max_tokens: 258_400,
            raw_max_tokens: Some(258_400),
            percentage: 64.6,
            auto_compact_threshold: None,
            is_auto_compact_enabled: true,
            model: "gpt-5.5-codex".to_string(),
            categories: vec![ContextUsageCategory {
                name: "messages".to_string(),
                tokens: 167_000,
            }],
        };

        let encoded = serde_json::to_value(&payload).expect("serialize");
        assert_eq!(encoded["type"], "context_usage");
        assert_eq!(encoded["raw_max_tokens"], 258_400);

        let decoded: SessionEventPayload =
            serde_json::from_value(encoded).expect("deserialize context usage");
        assert_eq!(decoded, payload);
    }

    #[test]
    fn session_store_attention_summary_matches_legacy_resolve_fold() {
        let mut store = SessionStore::new("runtime-attention");
        store.append(SessionEventPayload::PermissionRequired {
            request_id: "req-1".to_string(),
            tool_use_id: Some("toolu-perm".to_string()),
            tool_name: "Bash".to_string(),
            input_summary: None,
            background_task_id: None,
        });
        store.append(SessionEventPayload::PermissionResponded {
            request_id: "req-1".to_string(),
            tool_use_id: Some("toolu-perm".to_string()),
            approved: true,
            responder: "desktop".to_string(),
        });
        store.append(SessionEventPayload::ToolUseStarted {
            tool_use_id: "toolu-plan".to_string(),
            category: ToolCategory::UserInput {
                kind: UserInputKind::PlanExit,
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
        });
        store.append(SessionEventPayload::ToolUseCompleted {
            tool_use_id: "toolu-plan".to_string(),
            raw_name: "ExitPlanMode".to_string(),
            result_summary: "user rejected the plan".to_string(),
            result_content: None,
            success: false,
            todo_snapshot: None,
        });

        let records = store.events_since(None).events;
        assert_eq!(
            store.attention_summary().attention_kind(),
            crate::workspace_decorations::resolve_attention_kind(&records)
        );
        assert_eq!(
            store.attention_summary().attention_kind().as_deref(),
            Some("plan_review")
        );
        assert_eq!(
            store
                .attention_summary()
                .pending_response_seqs
                .get("toolu-plan"),
            Some(&3)
        );

        store.append(SessionEventPayload::InteractiveResponseResult {
            tool_use_id: "toolu-plan".to_string(),
            control_request_id: None,
            prompt_type: Some("plan_exit".to_string()),
            state: "generation_mismatch".to_string(),
            query_generation: Some(1),
        });
        assert_eq!(
            store.attention_summary().attention_kind().as_deref(),
            Some("plan_review")
        );

        store.append(SessionEventPayload::InteractiveResponseResult {
            tool_use_id: "toolu-plan".to_string(),
            control_request_id: None,
            prompt_type: Some("plan_exit".to_string()),
            state: "resolver_expired".to_string(),
            query_generation: Some(1),
        });
        assert_eq!(store.attention_summary().attention_kind(), None);
    }

    #[test]
    fn session_store_attention_summary_survives_event_buffer_eviction() {
        let mut store = SessionStore::with_capacity("runtime-attention-evicted", 2);
        store.append(SessionEventPayload::PermissionRequired {
            request_id: "req-old".to_string(),
            tool_use_id: None,
            tool_name: "Bash".to_string(),
            input_summary: None,
            background_task_id: None,
        });
        store.append(SessionEventPayload::AssistantChunk {
            text: "step-1".to_string(),
        });
        store.append(SessionEventPayload::AssistantChunk {
            text: "step-2".to_string(),
        });

        // The permission event has been evicted from the bounded buffer, but the
        // incrementally maintained summary still reports it as pending.
        assert_eq!(store.oldest_seq(), Some(2));
        assert_eq!(
            store.attention_summary().attention_kind().as_deref(),
            Some("permission_required")
        );
    }

    #[test]
    fn session_store_attention_summary_ignores_background_task_permissions() {
        let mut store = SessionStore::new("runtime-background-permission");
        store.append(SessionEventPayload::PermissionRequired {
            request_id: "req-background".to_string(),
            tool_use_id: Some("toolu-background".to_string()),
            tool_name: "Bash".to_string(),
            input_summary: None,
            background_task_id: Some("task-1".to_string()),
        });

        assert_eq!(store.attention_summary().attention_kind(), None);
        assert_eq!(
            crate::workspace_decorations::resolve_attention_kind(&store.events_since(None).events),
            None
        );
    }

    #[test]
    fn background_task_events_round_trip_with_terminal_state() {
        let task = NativeBackgroundTask {
            task_id: "task-1".to_string(),
            tool_use_id: Some("toolu-1".to_string()),
            task_type: Some("agent".to_string()),
            subagent_type: Some("researcher".to_string()),
            workflow_name: None,
            description: "Inspect lifecycle".to_string(),
            status: NativeBackgroundTaskStatus::Completed,
            started_at: "2026-08-17T01:00:00Z".parse().expect("started at"),
            updated_at: "2026-08-17T01:00:03Z".parse().expect("updated at"),
            progress_summary: Some("Checked notification ordering".to_string()),
            last_tool_name: Some("Read".to_string()),
            usage: Some(NativeBackgroundTaskUsage {
                total_tokens: 120,
                tool_uses: 2,
                duration_ms: 3_000,
            }),
            terminal_summary: Some("Done".to_string()),
            output_file: Some("/tmp/task-1.output".to_string()),
            error: None,
            skip_transcript: Some(true),
            stop_request_id: None,
            stop_failed: None,
        };

        for payload in [
            SessionEventPayload::BackgroundTasksChanged {
                tasks: vec![task.clone()],
            },
            SessionEventPayload::BackgroundTaskUpdated { task: task.clone() },
        ] {
            let encoded = serde_json::to_value(&payload).expect("serialize background task");
            let decoded: SessionEventPayload =
                serde_json::from_value(encoded).expect("deserialize background task");
            assert_eq!(decoded, payload);
        }

        assert!(task.status.is_terminal());
        assert!(!task.status.can_stop());
    }

    #[test]
    fn session_store_flags_gap_when_requested_seq_has_been_evicted() {
        let mut store = SessionStore::with_capacity("runtime-1", 2);
        store.append(SessionEventPayload::SystemMessage {
            message: "boot".to_string(),
        });
        store.append(SessionEventPayload::AssistantChunk {
            text: "step-1".to_string(),
        });
        store.append(SessionEventPayload::AssistantChunk {
            text: "step-2".to_string(),
        });

        let replay = store.events_since(Some(0));

        assert!(replay.gap_detected);
        assert_eq!(replay.oldest_available_seq, Some(2));
        assert_eq!(replay.events.len(), 2);
        assert_eq!(replay.events[0].seq, 2);
        assert_eq!(replay.events[1].seq, 3);

        let full_replay = store.events_since(None);
        assert!(full_replay.truncated);
    }
}
