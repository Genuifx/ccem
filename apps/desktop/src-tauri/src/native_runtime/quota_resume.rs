//! Live AGY quota incidents belong to the helper incarnation that produced them.
//! Historical event replay never arms a timer.
use super::*;

const NOTICE: &str = "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in ";
const CONTINUE_PROMPT: &str = "Continue the interrupted task from where you left off.";
const LOCK_ERROR: &str = "Failed to lock AGY quota state";

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct QuotaResume {
    pub incident_seq: u64,
    pub reset_at: DateTime<Utc>,
    pub enabled: bool,
}

#[derive(Default)]
pub(super) struct QuotaMonitor {
    // AGY may split the final warning across ACP chunks. Only its last line
    // matters. Keep a bounded suffix even for multi-megabyte tool transcripts.
    tail: String,
    candidate: Option<QuotaResume>,
    incident: Option<QuotaResume>,
    timer_seq: Option<u64>,
}

fn reset_delay(line: &str) -> Option<chrono::TimeDelta> {
    let line = line
        .trim()
        .strip_prefix('⚠')?
        .trim_start_matches('\u{fe0f}')
        .trim_start();
    let mut rest = line.strip_prefix(NOTICE)?.strip_suffix('.')?;
    let mut seconds = 0i64;
    let mut last_unit = i64::MAX;
    while !rest.is_empty() {
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        let value: i64 = rest[..digits].parse().ok()?;
        let unit = match *rest.as_bytes().get(digits)? {
            b'd' => 86400,
            b'h' => 3600,
            b'm' => 60,
            b's' => 1,
            _ => return None,
        };
        if unit >= last_unit {
            return None;
        }
        last_unit = unit;
        seconds = seconds.checked_add(value.checked_mul(unit)?)?;
        rest = &rest[digits + 1..];
    }
    (seconds > 0)
        .then(|| chrono::TimeDelta::try_seconds(seconds))
        .flatten()
}

impl QuotaMonitor {
    pub(super) fn observe(&mut self, event: &SessionEventRecord) {
        match &event.payload {
            SessionEventPayload::AssistantChunk { text } if !text.is_empty() => {
                if !text.trim().is_empty() {
                    self.incident = None;
                    self.timer_seq = None;
                }
                let keep_from = text.len().saturating_sub(512);
                if keep_from > 0 {
                    self.tail.clear();
                }
                let start = text.ceil_char_boundary(keep_from);
                self.tail.push_str(&text[start..]);
                if self.tail.len() > 512 {
                    self.tail
                        .drain(..self.tail.ceil_char_boundary(self.tail.len() - 512));
                }
                // Whitespace can separate two fragments. Once complete, trailing
                // newlines must preserve the timestamp of the warning itself.
                if self.candidate.is_some() && text.trim().is_empty() {
                    return;
                }
                let last_line = self.tail.trim_end().lines().last().unwrap_or("");
                self.candidate = reset_delay(last_line)
                    .and_then(|delay| event.occurred_at.checked_add_signed(delay))
                    .map(|reset_at| QuotaResume {
                        incident_seq: event.seq,
                        reset_at,
                        enabled: true,
                    });
            }
            SessionEventPayload::Lifecycle { stage, .. } if stage == "turn_completed" => {
                if let Some(incident) = self.candidate.take() {
                    self.incident = Some(incident);
                }
                self.tail.clear();
            }
            SessionEventPayload::Lifecycle { stage, .. }
                if matches!(
                    stage.as_str(),
                    "prompt_queued"
                        | "prompt_send_requested"
                        | "turn_started"
                        | "stop_requested"
                        | "interrupted"
                        | "error"
                        | "stopped"
                        | "turn_interrupted"
                        | "turn_failed"
                ) =>
            {
                *self = Self::default();
            }
            SessionEventPayload::ToolUseStarted { .. }
            | SessionEventPayload::PermissionRequired { .. }
            | SessionEventPayload::UserPrompt { .. } => *self = Self::default(),
            _ => {}
        }
    }

    fn arm(&mut self) -> Option<QuotaResume> {
        let incident = self.incident.as_ref()?;
        if !incident.enabled || self.timer_seq == Some(incident.incident_seq) {
            return None;
        }
        self.timer_seq = Some(incident.incident_seq);
        Some(incident.clone())
    }

    fn claim(&mut self, seq: u64, now: DateTime<Utc>) -> bool {
        if self.timer_seq != Some(seq) {
            return false;
        }
        self.timer_seq = None;
        if self
            .incident
            .as_ref()
            .is_some_and(|i| i.incident_seq == seq && i.enabled && i.reset_at <= now)
        {
            self.incident.take();
            return true;
        }
        false
    }
}

impl NativeRuntimeManager {
    fn quota_handle(&self, runtime_id: &str) -> Result<Option<Arc<NativeSessionHandle>>, String> {
        Ok(self
            .handles
            .lock()
            .map_err(|_| LOCK_ERROR)?
            .get(runtime_id)
            .filter(|h| h.quota_resume.is_some() && h.alive.load(Ordering::SeqCst))
            .cloned())
    }

    pub fn get_quota_resume(&self, runtime_id: &str) -> Result<Option<QuotaResume>, String> {
        let Some(handle) = self.quota_handle(runtime_id)? else {
            return Ok(None);
        };
        let monitor = handle
            .quota_resume
            .as_ref()
            .unwrap()
            .lock()
            .map_err(|_| LOCK_ERROR)?;
        Ok(monitor.incident.clone())
    }

    pub fn set_quota_resume(
        self: &Arc<Self>,
        runtime_id: &str,
        seq: u64,
        enabled: bool,
    ) -> Result<Option<QuotaResume>, String> {
        let Some(handle) = self.quota_handle(runtime_id)? else {
            return Ok(None);
        };
        {
            let mut monitor = handle
                .quota_resume
                .as_ref()
                .unwrap()
                .lock()
                .map_err(|_| LOCK_ERROR)?;
            if let Some(incident) = monitor.incident.as_mut().filter(|i| i.incident_seq == seq) {
                incident.enabled = enabled;
            }
        }
        self.schedule_agy_quota_resume(runtime_id, &handle)?;
        self.get_quota_resume(runtime_id)
    }

    pub(super) fn supersede_agy_quota_resume(&self, runtime_id: &str, provider_id: &str) {
        let Ok(handles) = self.handles.lock() else {
            return;
        };
        for (id, handle) in handles.iter() {
            let Some(quota) = handle.quota_resume.as_ref() else {
                continue;
            };
            if id != runtime_id
                && handle
                    .record
                    .lock()
                    .is_ok_and(|r| r.provider_session_id.as_deref() == Some(provider_id))
            {
                if let Ok(mut monitor) = quota.lock() {
                    *monitor = QuotaMonitor::default();
                }
            }
        }
    }

    pub(super) fn schedule_agy_quota_resume(
        self: &Arc<Self>,
        runtime_id: &str,
        handle: &Arc<NativeSessionHandle>,
    ) -> Result<(), String> {
        let Some(quota) = handle.quota_resume.as_ref() else {
            return Ok(());
        };
        let Some(incident) = quota.lock().map_err(|_| LOCK_ERROR)?.arm() else {
            return Ok(());
        };
        let weak_manager = Arc::downgrade(self);
        let weak_handle = Arc::downgrade(handle);
        let runtime_id = runtime_id.to_owned();
        tauri::async_runtime::spawn(async move {
            // A short wall-clock recheck handles suspension and system clock adjustments.
            while let Ok(remaining) = (incident.reset_at - Utc::now()).to_std() {
                if remaining.is_zero() {
                    break;
                }
                tokio::time::sleep(remaining.min(Duration::from_secs(30))).await;
                let Some(handle) = weak_handle.upgrade() else {
                    return;
                };
                if !handle.alive.load(Ordering::SeqCst)
                    || !handle
                        .quota_resume
                        .as_ref()
                        .unwrap()
                        .lock()
                        .is_ok_and(|m| m.timer_seq == Some(incident.incident_seq))
                {
                    return;
                }
            }
            loop {
                let (Some(manager), Some(handle)) = (weak_manager.upgrade(), weak_handle.upgrade())
                else {
                    return;
                };
                let runtime_id = runtime_id.clone();
                let outcome = tauri::async_runtime::spawn_blocking(move || {
                    match manager.dispatch_agy_quota_resume(
                        &runtime_id,
                        &handle,
                        incident.incident_seq,
                    ) {
                        Ok(settled) => settled,
                        Err(error) => {
                            let _ = manager.append_event_if_current(
                                &runtime_id,
                                SessionEventPayload::SystemMessage {
                                    message: format!("AGY quota continuation failed: {error}"),
                                },
                                &handle,
                            );
                            true
                        }
                    }
                })
                .await;
                if !matches!(outcome, Ok(false)) {
                    return;
                }
                // A settings ACK or the final ready status may arrive after the reset.
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        });
        Ok(())
    }

    fn dispatch_agy_quota_resume(
        self: &Arc<Self>,
        runtime_id: &str,
        handle: &Arc<NativeSessionHandle>,
        seq: u64,
    ) -> Result<bool, String> {
        // Use the same transition lock as manual sends, stops, and history resumes.
        // Fence stdout and re-check ownership at the actual write, with no reconnect/retry.
        let _transition = self.app_termination_lock.lock().map_err(|_| LOCK_ERROR)?;
        let lifecycle = self.lifecycle_transaction_lock(runtime_id)?;
        let _lifecycle = lifecycle.lock().map_err(|_| LOCK_ERROR)?;
        let _stdout = match self.reconnect_lock.try_lock() {
            Ok(guard) => guard,
            Err(TryLockError::WouldBlock) => return Ok(false),
            Err(TryLockError::Poisoned(_)) => return Err(LOCK_ERROR.into()),
        };
        if !self.is_current_handle(runtime_id, handle)?
            || !handle.alive.load(Ordering::SeqCst)
            || self.is_permission_quarantine_fenced(runtime_id)
        {
            return Ok(true);
        }
        let record = self.current_record(runtime_id)?;
        let unavailable = !record.is_active
            || self
                .reject_query_mutation_during_transition(runtime_id, "continue after quota reset")
                .is_err();
        if self.input_queue.count(runtime_id) > 0 {
            return Ok(false);
        }
        let mut monitor = handle
            .quota_resume
            .as_ref()
            .unwrap()
            .lock()
            .map_err(|_| LOCK_ERROR)?;
        if monitor.timer_seq != Some(seq) {
            return Ok(true);
        }
        if unavailable {
            *monitor = QuotaMonitor::default();
            return Ok(true);
        }
        if record.pending_settings_request_id.is_some() || record.status != "ready" {
            return Ok(false);
        }
        drop(monitor);
        let command_id = match self.lifecycle.admit_prompt(runtime_id, handle.generation) {
            Ok(id) => id,
            Err(
                crate::native_session_coordinator::AdmissionError::Busy { .. }
                | crate::native_session_coordinator::AdmissionError::SettingsPending { .. },
            ) => return Ok(false),
            Err(error) => return Err(error.to_message()),
        };
        let mut monitor = handle
            .quota_resume
            .as_ref()
            .unwrap()
            .lock()
            .map_err(|_| LOCK_ERROR)?;
        if !monitor.claim(seq, Utc::now()) {
            drop(monitor);
            self.lifecycle
                .abandon_admission(runtime_id, handle.generation, &command_id);
            return Ok(true);
        }
        drop(monitor);
        let client_id = format!("agy-quota-{seq}");
        match self.write_to_live_child_outcome(
            handle,
            &HelperInputCommand::Prompt {
                text: CONTINUE_PROMPT,
                command_id: Some(&command_id),
                client_message_ids: Some(std::slice::from_ref(&client_id)),
                images: None,
            },
        ) {
            LiveWriteOutcome::Written => {
                self.schedule_command_admission_deadline(
                    runtime_id,
                    handle.generation,
                    &command_id,
                    0,
                );
            }
            LiveWriteOutcome::NotStarted(error) => {
                self.lifecycle
                    .abandon_admission(runtime_id, handle.generation, &command_id);
                return Err(error);
            }
            LiveWriteOutcome::StartedUnknown(error) => {
                self.lifecycle.mark_delivery_uncertain(
                    runtime_id,
                    handle.generation,
                    &command_id,
                    error.clone(),
                );
                return Err(format!("DELIVERY_UNCERTAIN: {error}"));
            }
        }
        self.append_user_prompt_event(runtime_id, CONTINUE_PROMPT, None, None, Some(&client_id))?;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed(monitor: &mut QuotaMonitor, seq: u64, payload: Value) {
        monitor.observe(&SessionEventRecord {
            runtime_id: "agy-test".into(),
            seq,
            occurred_at: DateTime::from_timestamp(seq as i64, 0).unwrap(),
            payload: serde_json::from_value(payload).unwrap(),
        });
    }

    fn chunk(monitor: &mut QuotaMonitor, seq: u64, text: &str) {
        feed(
            monitor,
            seq,
            serde_json::json!({"type":"assistant_chunk","text":text}),
        );
    }

    fn stage(monitor: &mut QuotaMonitor, seq: u64, stage: &str) {
        feed(
            monitor,
            seq,
            serde_json::json!({"type":"lifecycle","stage":stage,"detail":""}),
        );
    }

    #[test]
    fn quota_resume_requires_complete_final_warning_and_uses_its_timestamp() {
        let mut monitor = QuotaMonitor::default();
        chunk(&mut monitor, 1, "An earlier response.");
        chunk(&mut monitor, 2, "\n");
        chunk(&mut monitor, 3, "⚠ Individual quota");
        chunk(&mut monitor, 4, " ");
        chunk(&mut monitor, 5, "reached. Please upgrade your subscription to increase your limits. Resets in 4h42m58s.");
        chunk(&mut monitor, 6, "\n");
        assert!(monitor.arm().is_none());
        stage(&mut monitor, 7, "turn_completed");
        let incident = monitor.arm().unwrap();
        assert_eq!(incident.reset_at.timestamp(), 5 + 4 * 3600 + 42 * 60 + 58);
        assert_eq!(incident.incident_seq, 5);
        assert!(incident.enabled);
        assert!(monitor.arm().is_none());
        assert!(monitor.claim(5, incident.reset_at));
        assert!(!monitor.claim(5, incident.reset_at));
    }

    #[test]
    fn quota_resume_opt_out_reenable_and_manual_prompt() {
        let mut monitor = QuotaMonitor::default();
        chunk(&mut monitor, 1, &format!("⚠ {NOTICE}5s."));
        stage(&mut monitor, 2, "turn_completed");
        let incident = monitor.arm().unwrap();
        monitor.incident.as_mut().unwrap().enabled = false;
        assert!(!monitor.claim(1, incident.reset_at));
        assert!(monitor.arm().is_none());
        monitor.incident.as_mut().unwrap().enabled = true;
        assert!(monitor.arm().is_some());
        stage(&mut monitor, 3, "prompt_send_requested");
        assert!(!monitor.claim(1, incident.reset_at));
        assert!(monitor.incident.is_none());
    }

    #[test]
    fn quota_resume_ignores_quotes_malformed_time_and_superseded_warnings() {
        for text in [
            format!("> ⚠ {NOTICE}1h."),
            format!("⚠ {NOTICE}9."),
            format!("⚠ {NOTICE}1m1h."),
            format!("⚠ {NOTICE}0s."),
            format!("⚠ {NOTICE}99999999999999999999999d."),
        ] {
            let mut monitor = QuotaMonitor::default();
            chunk(&mut monitor, 1, &text);
            stage(&mut monitor, 2, "turn_completed");
            assert!(monitor.arm().is_none(), "{text}");
        }
        let mut monitor = QuotaMonitor::default();
        chunk(&mut monitor, 1, &format!("⚠ {NOTICE}5s.\n"));
        chunk(&mut monitor, 2, "Actually finished.");
        stage(&mut monitor, 3, "turn_completed");
        assert!(monitor.incident.is_none());
    }
}
