//! Fast desktop transport for dense stretches of a persisted stream.
//!
//! Most rows are tiny assistant or thinking deltas. Reuse their JSON string
//! literals after validation and write the final IPC response once. Fall back
//! to the normal reader for gaps, corrupt rows, oversize events or a missing
//! store: it owns all recovery, cursor and partial-read semantics.

use super::{
    event_row_to_record, event_seq_bounds, validate_event_replay_page_request, NativeEventLog,
    EVENT_REPLAY_PAGE_ENVELOPE_BYTES, MAX_EVENT_REPLAY_PAGE_BYTES, MAX_EVENT_REPLAY_PAGE_SIZE,
};
use chrono::{DateTime, FixedOffset, SecondsFormat};
use rusqlite::params;
use std::fmt::Write;

const ASSISTANT: &str = r#"{"type":"assistant_chunk","text":"#;
const THINKING: &str = r#"{"type":"system_message","message":"#;

fn text_delta(json: &str) -> Option<(&'static str, &str)> {
    let prefix = if json.starts_with(ASSISTANT) { ASSISTANT } else { THINKING };
    let value = json.strip_prefix(prefix)?.strip_suffix('}')?;
    let inner = value.strip_prefix('"')?.strip_suffix('"')?;
    // The row is already UTF-8. A plain JSON string may contain anything
    // except quotes, backslashes and control bytes. Let serde validate the
    // whole literal for escapes, extra fields and other exceptional input.
    if inner.bytes().any(|b| matches!(b, b'"' | b'\\' | 0..=31)) {
        serde_json::from_str::<String>(value).ok()?;
    }
    // Receipt notices are individual timeline events, never thinking deltas.
    if prefix == THINKING && (inner.trim_start().starts_with("回执未送达：")
        || inner.trim_start().starts_with("已连续收到 ")) {
        return None;
    }
    Some((prefix, inner))
}

// Only the historical display projection may join adjacent, nonempty deltas.
// seq/occurred_at still name the final row for cursor purposes. The first
// row owns the stable turn id and the beginning of a thinking interval.
struct TextRun {
    prefix: &'static str,
    start_seq: u64,
    started: DateTime<FixedOffset>,
    latest: DateTime<FixedOffset>,
    inner: String,
}

impl TextRun {
    fn write_to(self, out: &mut String, id: &str, seq: u64) {
        if !out.ends_with('[') {
            out.push(',');
        }
        let time = self.latest.to_utc().to_rfc3339_opts(SecondsFormat::AutoSi, true);
        write!(out, r#"{{"runtime_id":{id},"seq":{seq},"occurred_at":"{time}","#).unwrap();
        if self.start_seq != seq {
            let start = self.started.to_utc().to_rfc3339_opts(SecondsFormat::AutoSi, true);
            write!(out, r#""delta_start_seq":{},"delta_started_at":"{start}","#, self.start_seq).unwrap();
        }
        write!(out, r#""payload":{}"{}"}}}}"#, self.prefix, self.inner).unwrap();
    }
}

impl NativeEventLog {
    pub(crate) fn replay_page_json(
        &self,
        runtime_id: &str,
        after_seq: Option<u64>,
        snapshot: Option<u64>,
        limit: u64,
        fold_text_through_seq: Option<u64>,
    ) -> Option<String> {
        validate_event_replay_page_request(after_seq, snapshot).ok()?;
        self.flush_pending().ok()?;
        self.with_conn(|conn| {
            let (oldest, newest) = event_seq_bounds(conn, runtime_id)?;
            let (Some(oldest), Some(end)) = (oldest, snapshot.or(newest)) else {
                return Ok(None);
            };
            let after = after_seq.unwrap_or(0);
            if after >= end || newest.is_none_or(|seq| seq < end) {
                return Ok(None);
            }
            let count = limit.clamp(1, MAX_EVENT_REPLAY_PAGE_SIZE).min(end - after);
            let budget = MAX_EVENT_REPLAY_PAGE_BYTES - EVENT_REPLAY_PAGE_ENVELOPE_BYTES;
            let id = serde_json::to_string(runtime_id).map_err(|e| e.to_string())?;
            if id.len() > budget {
                return Ok(None);
            }
            let mut stmt = conn.prepare_cached(
                "SELECT seq, occurred_at,
                        CASE WHEN octet_length(payload_json) <= ?4 THEN payload_json END
                 FROM native_session_events
                 WHERE runtime_id = ?1 AND seq > ?2 AND seq <= ?3
                 ORDER BY seq ASC",
            ).map_err(|e| e.to_string())?;
            let mut rows = stmt.query(params![runtime_id, after, after + count, budget])
                .map_err(|e| e.to_string())?;
            // A folded page often holds only a few KiB of token text. Don't
            // reserve the envelope for 2,000 independent records on each IPC.
            let bytes_per_row = if fold_text_through_seq.is_some_and(|seq| seq >= after + count) {
                8
            } else {
                180
            };
            let mut json = String::with_capacity((count as usize * bytes_per_row).min(budget));
            json.push_str(r#"{"events":["#);
            // Match scan_event_page_rows: charge each record one delimiter,
            // including the first. A normal byte boundary can end the page
            // here, without reading and serializing all the same rows again.
            let last_byte = json.len() + budget - 1;
            let mut byte_limited = false;
            let mut cursor = after;
            let mut run: Option<TextRun> = None;
            while let Some(row) = rows.next().map_err(|e| e.to_string())? {
                let seq: u64 = row.get(0).map_err(|e| e.to_string())?;
                if seq != cursor + 1 {
                    return Ok(None);
                }
                let timestamp = row.get_ref(1).map_err(|e| e.to_string())?
                    .as_str().map_err(|e| e.to_string())?;
                let payload = row.get_ref(2).map_err(|e| e.to_string())?;
                let Ok(payload) = payload.as_str() else {
                    return Ok(None);
                };
                let delta = text_delta(payload);
                if let Some((prefix, text)) = delta.filter(|(_, text)| {
                    !text.is_empty() && seq <= fold_text_through_seq.unwrap_or(0)
                }) {
                    let Ok(time) = DateTime::parse_from_rfc3339(timestamp) else {
                        return Ok(None);
                    };
                    if run.as_ref().is_some_and(|pending| pending.prefix != prefix) {
                        run.take().unwrap().write_to(&mut json, &id, cursor);
                    }
                    let pending = run.get_or_insert_with(|| TextRun {
                        prefix, start_seq: seq, started: time, latest: time, inner: String::new(),
                    });
                    if json.len() + pending.inner.len() + text.len() > last_byte {
                        return Ok(None);
                    }
                    pending.inner.push_str(text);
                    pending.latest = time;
                    cursor = seq;
                    continue;
                }
                if let Some(pending) = run.take() {
                    pending.write_to(&mut json, &id, cursor);
                    if json.len() > last_byte {
                        return Ok(None);
                    }
                }
                let before = json.len();
                if cursor != after {
                    json.push(',');
                }
                if delta.is_some() {
                    let Ok(time) = DateTime::parse_from_rfc3339(timestamp) else {
                        return Ok(None);
                    };
                    let utc = time.to_utc().to_rfc3339_opts(SecondsFormat::AutoSi, true);
                    write!(
                        json,
                        r#"{{"runtime_id":{id},"seq":{seq},"occurred_at":"{utc}","payload":{payload}}}"#
                    ).unwrap();
                } else {
                    let record = event_row_to_record(
                        runtime_id, (seq as i64, timestamp.to_owned(), payload.to_owned()),
                    )?;
                    json.push_str(&serde_json::to_string(&record).map_err(|e| e.to_string())?);
                }
                if json.len() > last_byte {
                    if cursor == after || json.len() - before > budget {
                        return Ok(None); // Oversized individual row.
                    }
                    json.truncate(before);
                    byte_limited = true;
                    break;
                }
                cursor = seq;
            }
            if let Some(pending) = run.take() {
                pending.write_to(&mut json, &id, cursor);
                if json.len() > last_byte {
                    return Ok(None);
                }
            }
            if !byte_limited && cursor < after + count {
                // A missing tail must not be mistaken for a short final page.
                return Ok(None);
            }
            write!(
                json,
                r#"],"source_available":true,"gap_detected":false,"decode_failure_count":0,"oversized_event_count":0,"oldest_available_seq":{oldest},"snapshot_newest_seq":{end},"next_cursor":{cursor},"has_more":{}}}"#,
                cursor < end
            ).unwrap();
            Ok((json.len() <= MAX_EVENT_REPLAY_PAGE_BYTES).then_some(json))
        }).ok()?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::event_bus::{NativeEventReplayPage, SessionEventPayload, SessionEventRecord};
    use chrono::Utc;

    #[test]
    fn text_runs_only_join_valid_string_literals() {
        for text in ["", "回答", "plain 🔎", "word\n\t\\\"\0", "\u{001f}"] {
            let literal = serde_json::to_string(text).unwrap();
            let raw = format!("{ASSISTANT}{literal}}}");
            let (prefix, inner) = text_delta(&raw).unwrap();
            assert_eq!(prefix, ASSISTANT);
            assert_eq!(inner, &literal[1..literal.len() - 1]);
        }
        for invalid in [r#""a","extra":"b""#, r#""\q""#, r#""\uD800""#, "\"raw\nline\"", "\"\u{001f}\""] {
            assert!(text_delta(&format!("{ASSISTANT}{invalid}}}")).is_none());
        }
    }

    fn record(runtime: &str, seq: u64, payload: SessionEventPayload) -> SessionEventRecord {
        SessionEventRecord {
            runtime_id: runtime.into(),
            seq,
            occurred_at: Utc::now(),
            payload,
        }
    }

    fn chunk(runtime: &str, seq: u64) -> SessionEventRecord {
        record(
            runtime,
            seq,
            SessionEventPayload::AssistantChunk {
                text: format!("line {seq} 🦀\n\t\"\\\0"),
            },
        )
    }

    #[test]
    fn display_projection_keeps_receipt_notices_separate_from_thinking() {
        let dir = tempfile::tempdir().unwrap();
        let log = NativeEventLog::new(dir.path().join("events.sqlite"));
        let messages = ["想法", "回执未送达：worker stopped", "回执未送达：worker stopped", "继续"];
        for (index, message) in messages.iter().enumerate() {
            log.append(&record("worker", (index + 1) as u64, SessionEventPayload::SystemMessage {
                message: message.to_string(),
            })).unwrap();
        }
        let json = log.replay_page_json("worker", None, Some(4), 4, Some(4)).unwrap();
        let page: serde_json::Value = serde_json::from_str(&json).unwrap();
        let rows = page["events"].as_array().unwrap();
        assert_eq!(rows.len(), 4);
        for (index, message) in messages.iter().enumerate() {
            assert_eq!(rows[index]["seq"], index + 1);
            assert_eq!(rows[index]["payload"]["message"], *message);
        }
    }

    #[test]
    fn display_projection_joins_only_verified_contiguous_deltas_before_the_live_tail() {
        let dir = tempfile::tempdir().unwrap();
        let log = NativeEventLog::new(dir.path().join("events.sqlite"));
        let id = "fixture\"\\";
        for seq in 1..=10 {
            let mut event = match seq {
                3 | 4 => record(id, seq, SessionEventPayload::SystemMessage { message: "想法".into() }),
                5 => record(id, seq, SessionEventPayload::AssistantChunk { text: String::new() }),
                6 => record(id, seq, SessionEventPayload::StdErrLine { line: "err".into() }),
                _ => chunk(id, seq),
            };
            event.occurred_at = DateTime::from_timestamp(1_700_000_000 + seq as i64, 0).unwrap();
            log.append(&event).unwrap();
        }
        let page = |after, limit| -> serde_json::Value {
            let raw = log.replay_page_json(id, after, Some(10), limit, Some(8)).unwrap();
            serde_json::from_str(&raw).unwrap()
        };
        let first = page(None, 7);
        assert_eq!(first["next_cursor"], 7);
        assert_eq!(first["has_more"], true);
        let rows = first["events"].as_array().unwrap();
        assert_eq!(rows.len(), 5);
        assert_eq!(rows[0]["runtime_id"], id);
        assert_eq!(rows[0]["delta_start_seq"], 1);
        assert_eq!(rows[0]["seq"], 2);
        assert_eq!(rows[0]["delta_started_at"], "2023-11-14T22:13:21Z");
        assert_eq!(rows[0]["occurred_at"], "2023-11-14T22:13:22Z");
        assert_eq!(rows[0]["payload"]["text"], "line 1 🦀\n\t\"\\\0line 2 🦀\n\t\"\\\0");
        assert_eq!(rows[1]["payload"]["message"], "想法想法");
        assert_eq!(rows[2]["payload"]["text"], "");
        assert_eq!(rows[3]["payload"]["line"], "err");
        let all = page(None, 10);
        assert_eq!(all["events"][4]["delta_start_seq"], 7);
        assert_eq!(all["events"][4]["seq"], 8);
        assert_eq!(all["events"][5]["seq"], 9);
        assert_eq!(all["events"][6]["seq"], 10);
        assert_eq!(page(Some(7), 10)["events"].as_array().unwrap().len(), 3);
        let raw = log.replay_page_json(id, None, None, 10, None).unwrap();
        assert_eq!(serde_json::from_str::<NativeEventReplayPage>(&raw).unwrap().events.len(), 10);
    }

    #[test]
    fn preview_seeks_latest_rows_without_claiming_full_history() {
        let dir = tempfile::tempdir().unwrap();
        let log = NativeEventLog::new(dir.path().join("events.sqlite"));
        for seq in 1..=6 {
            log.append(&chunk("a", seq)).unwrap();
            log.append(&chunk("b", seq)).unwrap();
        }
        let tail = log.replay_preview("a", 2).unwrap();
        assert_eq!(tail.oldest_available_seq, Some(1));
        assert_eq!(tail.newest_available_seq, Some(6));
        assert!(tail.truncated && !tail.gap_detected);
        assert_eq!(
            tail.events.iter().map(|e| e.seq).collect::<Vec<_>>(),
            [5, 6]
        );
        assert!(tail.events.iter().all(|e| e.runtime_id == "a"));
        assert_eq!(log.replay("a", None, Some(2)).unwrap().events[0].seq, 1);
        assert_eq!(
            log.replay_preview("a", 6).unwrap(),
            log.replay("a", None, None).unwrap()
        );
        assert!(!log.replay_preview("empty", 2).unwrap().truncated);
    }

    #[test]
    fn ipc_pages_match_typed_replay_across_live_appends_and_mixed_payloads() {
        let dir = tempfile::tempdir().unwrap();
        let log = NativeEventLog::new(dir.path().join("events.sqlite"));
        let id = "runtime\"\n\\中文";
        for seq in 1..=6 {
            let mut event = match seq {
                2 => record(
                    id,
                    seq,
                    SessionEventPayload::SystemMessage {
                        message: "思考\n\"abc\"".into(),
                    },
                ),
                3 => record(
                    id,
                    seq,
                    SessionEventPayload::StdErrLine { line: "err".into() },
                ),
                _ => chunk(id, seq),
            };
            event.occurred_at = DateTime::from_timestamp(
                1_700_000_000,
                [0, 0, 1, 123_000_000, 123_456_000, 123_456_789, 0][seq as usize],
            )
            .unwrap();
            log.append(&event).unwrap();
        }
        let mut cursor = None;
        let mut snapshot = None;
        for limit in [3, 2, 5000] {
            let json = log.replay_page_json(id, cursor, snapshot, limit, None).unwrap();
            let typed = log.replay_page(id, cursor, snapshot, limit).unwrap();
            assert!(json.len() <= MAX_EVENT_REPLAY_PAGE_BYTES);
            assert_eq!(
                serde_json::from_str::<NativeEventReplayPage>(&json).unwrap(),
                typed
            );
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(&json).unwrap(),
                serde_json::to_value(&typed).unwrap()
            );
            if cursor.is_none() {
                log.append(&chunk(id, 7)).unwrap();
            }
            cursor = typed.next_cursor;
            snapshot = typed.snapshot_newest_seq;
        }
        assert_eq!(cursor, Some(6));
        assert_eq!(snapshot, Some(6));
    }

    #[test]
    fn preview_and_forward_ipc_stop_on_opposite_sides_of_a_byte_boundary() {
        let dir = tempfile::tempdir().unwrap();
        let log = NativeEventLog::new(dir.path().join("events.sqlite"));
        for seq in 1..=3 {
            log.append(&record(
                "a",
                seq,
                SessionEventPayload::AssistantChunk {
                    text: "测".repeat(70_000),
                },
            ))
            .unwrap();
        }
        let tail = log.replay_preview("a", 3).unwrap();
        assert_eq!(
            tail.events.iter().map(|e| e.seq).collect::<Vec<_>>(),
            [2, 3]
        );
        assert!(tail.truncated);
        assert!(serde_json::to_vec(&tail).unwrap().len() <= MAX_EVENT_REPLAY_PAGE_BYTES);
        let raw = log.replay_page_json("a", None, None, 3, None).unwrap();
        assert!(raw.len() <= MAX_EVENT_REPLAY_PAGE_BYTES);
        let first = serde_json::from_str::<NativeEventReplayPage>(&raw).unwrap();
        assert_eq!(first, log.replay_page("a", None, None, 3).unwrap());
        assert_eq!(first.next_cursor, Some(2));
        assert!(first.has_more);
    }

    #[test]
    fn damaged_or_unreadable_pages_defer_to_integrity_scanner() {
        let dir = tempfile::tempdir().unwrap();
        let log = NativeEventLog::new(dir.path().join("events.sqlite"));
        for seq in 1..=5 {
            log.append(&chunk("a", seq)).unwrap();
        }
        log.flush_pending().unwrap();
        assert!(log.replay_page_json("a", None, Some(9), 5, None).is_none());
        assert!(log.replay_page_json("a", Some(6), Some(5), 2, None).is_none());
        for payload in [
            r#"{"type":"assistant_chunk","text":"unclosed}"#.to_string(),
            r#"{"type":"system_message","message":42}"#.to_string(),
            r#"{"type":"unknown"}"#.to_string(),
            format!(
                r#"{{"type":"assistant_chunk","text":"{}"}}"#,
                "a".repeat(MAX_EVENT_REPLAY_PAGE_BYTES)
            ),
        ] {
            log.with_conn(|conn| {
                conn.execute(
                    "UPDATE native_session_events SET payload_json = ?1 WHERE seq = 2",
                    [payload],
                )
                .unwrap();
                Ok(())
            })
            .unwrap();
            assert!(log.replay_page_json("a", None, None, 5, None).is_none());
            let page = log.replay_page("a", None, None, 5).unwrap();
            assert_eq!(page.decode_failure_count + page.oversized_event_count, 1);
            assert_eq!(page.next_cursor, Some(5));
        }
        log.with_conn(|conn| {
            conn.execute("DELETE FROM native_session_events WHERE seq = 2", [])
                .unwrap();
            Ok(())
        })
        .unwrap();
        assert!(log.replay_page_json("a", None, None, 5, None).is_none());
        assert!(log.replay_page("a", None, None, 5).unwrap().gap_detected);
        assert!(log.replay_preview("a", 10).unwrap().truncated);
    }
}
