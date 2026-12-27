//! Read-only view of what a bot has been doing: its own chats and the CCEM sessions it drives.
//! Hermes owns the chat databases; CCEM only opens the ones its own pairings point at.
use super::{
    conversation::scope,
    store::{ConnectionRecord, Operation, Route, SessionBinding},
    HermesBridgeManager,
};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    time::Duration,
};

const MAX_MESSAGES: usize = 1000;
const MAX_TOOL_CHARS: usize = 20_000;
const PREVIEW_CHARS: usize = 120;
const MAX_CHAIN: usize = 50;
/// Hermes marks structured (multi-part) content with this prefix.
const JSON_CONTENT_PREFIX: &str = "\u{0}json:";

fn err(error: impl std::fmt::Display) -> String {
    format!("bot_sessions_unavailable: {error}")
}

/// Every chat database this pairing has used, newest generation first.
fn chat_databases(root: &Path, route: &Route) -> Vec<(i64, PathBuf)> {
    let conversations = root
        .join("profiles")
        .join(&route.source.account_ref)
        .join("conversations");
    (1..=route.generation)
        .rev()
        .take(100)
        .map(|generation| {
            let past = Route {
                generation,
                ..route.clone()
            };
            (
                generation,
                conversations.join(scope(&past)).join("state.db"),
            )
        })
        .filter(|(_, path)| path.is_file())
        .collect()
}

fn open(path: &Path) -> Result<Connection, String> {
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(err)?;
    db.busy_timeout(Duration::from_millis(500)).map_err(err)?;
    Ok(db)
}

fn plain_text(raw: &str) -> String {
    let Some(encoded) = raw.strip_prefix(JSON_CONTENT_PREFIX) else {
        return raw.to_owned();
    };
    match serde_json::from_str::<Value>(encoded) {
        Ok(Value::Array(parts)) => parts
            .iter()
            .filter_map(|part| part["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n\n"),
        Ok(Value::String(text)) => text,
        _ => String::new(),
    }
}

/// Hermes prepends the quoted message to a reply; return (quote, what the person typed).
fn split_reply(text: &str) -> (Option<&str>, &str) {
    let quoted = text
        .strip_prefix("[Replying to")
        .and_then(|rest| rest.split_once(": \""))
        .and_then(|(_, rest)| rest.split_once("\"]\n\n"));
    match quoted {
        Some((quote, typed)) => (Some(quote.trim()), typed.trim()),
        None => (None, text.trim()),
    }
}

fn one_line(text: &str, limit: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= limit {
        return flat;
    }
    format!("{}…", flat.chars().take(limit).collect::<String>())
}

/// List rows show plain text, so drop the Markdown marks a reply is written with.
fn plain_line(text: &str, limit: usize) -> String {
    let unmarked = text
        .lines()
        .map(|line| line.trim_start().trim_start_matches(['#', '>']))
        .collect::<Vec<_>>()
        .join(" ")
        .replace("**", "")
        .replace('`', "");
    one_line(&unmarked, limit)
}

fn preview(raw: Option<String>) -> Option<String> {
    let text = plain_text(&raw?);
    let line = plain_line(split_reply(&text).1, PREVIEW_CHARS);
    (!line.is_empty()).then_some(line)
}

fn millis(seconds: f64) -> i64 {
    (seconds * 1000.0) as i64
}

fn list_chats(path: &Path, route: &Route, generation: i64) -> Result<Vec<Value>, String> {
    let db = open(path)?;
    // A chat that outgrew its context continues in a child row; show only the latest link.
    let mut query = db
        .prepare(
            "SELECT s.id, s.title, s.model, s.started_at,
                (SELECT MAX(timestamp) FROM messages WHERE session_id=s.id AND role IN ('user','assistant')),
                (SELECT COUNT(*) FROM messages WHERE session_id=s.id AND role IN ('user','assistant')
                    AND COALESCE(content,'')<>'' AND (active=1 OR compacted=1)),
                (SELECT content FROM messages WHERE session_id=s.id AND role='user'
                    AND COALESCE(content,'')<>'' ORDER BY id LIMIT 1),
                (SELECT content FROM messages WHERE session_id=s.id AND role IN ('user','assistant')
                    AND COALESCE(content,'')<>'' AND active=1 ORDER BY id DESC LIMIT 1)
             FROM sessions s
             WHERE s.source=?1 AND s.hidden=0
               AND NOT (COALESCE(s.end_reason,'')='compression'
                    AND EXISTS(SELECT 1 FROM sessions c WHERE c.parent_session_id=s.id))
             ORDER BY s.started_at DESC LIMIT 100",
        )
        .map_err(err)?;
    let rows = query
        .query_map([&route.source.platform], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, f64>(3)?,
                row.get::<_, Option<f64>>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, Option<String>>(6)?,
                row.get::<_, Option<String>>(7)?,
            ))
        })
        .map_err(err)?;
    let mut chats = Vec::new();
    for row in rows {
        let (id, title, model, started, last, count, first_user, latest) = row.map_err(err)?;
        if count == 0 {
            continue;
        }
        let title = title
            .map(|title| title.trim().to_owned())
            .filter(|title| !title.is_empty())
            .or_else(|| preview(first_user));
        chats.push(json!({
            "kind": "chat",
            "id": id,
            "accountRef": route.source.account_ref,
            "routeId": route.id,
            "generation": generation,
            "title": title,
            "preview": preview(latest),
            "model": model,
            "messageCount": count,
            "updatedAt": millis(last.unwrap_or(started)),
            "userName": route.user_name,
            "userId": route.source.user_id,
            "chatType": route.source.chat_type,
        }));
    }
    Ok(chats)
}

fn tool_calls(raw: Option<String>) -> Vec<Value> {
    let Some(Value::Array(calls)) = raw.and_then(|raw| serde_json::from_str(&raw).ok()) else {
        return vec![];
    };
    calls
        .iter()
        .map(|call| {
            let arguments = &call["function"]["arguments"];
            let input = arguments
                .as_str()
                .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
                .unwrap_or_else(|| arguments.clone());
            let id = call["call_id"].as_str().or(call["id"].as_str());
            json!({"type":"tool_use","id":id,"name":call["function"]["name"],"input":input})
        })
        .collect()
}

fn user_markdown(text: &str) -> String {
    let (quote, typed) = split_reply(text);
    match quote {
        Some(quote) => format!("> {}\n\n{typed}", one_line(quote, PREVIEW_CHARS)),
        None => typed.to_owned(),
    }
}

/// Oldest first, so a continued chat reads as one conversation.
fn session_chain(db: &Connection, id: &str) -> Result<Vec<String>, String> {
    let mut chain = vec![id.to_owned()];
    while chain.len() < MAX_CHAIN {
        let parent: Option<String> = db
            .query_row(
                "SELECT p.id FROM sessions s JOIN sessions p ON p.id=s.parent_session_id
                 WHERE s.id=?1 AND p.end_reason='compression'",
                [chain.last().expect("chain starts non-empty")],
                |row| row.get(0),
            )
            .optional()
            .map_err(err)?;
        match parent {
            Some(parent) if !chain.contains(&parent) => chain.push(parent),
            _ => break,
        }
    }
    chain.reverse();
    Ok(chain)
}

fn read_messages(path: &Path, platform: &str, id: &str) -> Result<Vec<Value>, String> {
    let db = open(path)?;
    db.query_row(
        "SELECT 1 FROM sessions WHERE id=?1 AND source=?2 AND hidden=0",
        [id, platform],
        |_| Ok(()),
    )
    .optional()
    .map_err(err)?
    .ok_or("session_not_found")?;
    let mut messages = Vec::new();
    for session in session_chain(&db, id)? {
        // Rewound turns are inactive; compacted ones are still part of what was said.
        let mut query = db
            .prepare(
                "SELECT id, role, content, tool_call_id, tool_calls, timestamp, reasoning_content
                 FROM (SELECT * FROM messages WHERE session_id=?1 AND (active=1 OR compacted=1)
                    AND _compressed_summary=0 AND role IN ('user','assistant','tool')
                    ORDER BY id DESC LIMIT ?2) ORDER BY id",
            )
            .map_err(err)?;
        let rows = query
            .query_map(rusqlite::params![session, MAX_MESSAGES as i64], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, f64>(5)?,
                    row.get::<_, Option<String>>(6)?,
                ))
            })
            .map_err(err)?;
        for row in rows {
            let (row_id, role, content, call_id, calls, at, reasoning) = row.map_err(err)?;
            let text = plain_text(content.as_deref().unwrap_or(""));
            let mut blocks = Vec::new();
            match role.as_str() {
                "tool" => blocks.push(json!({
                    "type": "tool_result", "tool_use_id": call_id,
                    "content": text.chars().take(MAX_TOOL_CHARS).collect::<String>(),
                })),
                "user" => {
                    let text = user_markdown(&text);
                    if !text.is_empty() {
                        blocks.push(json!({"type":"text","text":text}));
                    }
                }
                _ => {
                    if let Some(thinking) = reasoning.filter(|r| !r.trim().is_empty()) {
                        blocks.push(json!({"type":"thinking","thinking":thinking}));
                    }
                    if !text.trim().is_empty() {
                        blocks.push(json!({"type":"text","text":text}));
                    }
                    blocks.extend(tool_calls(calls));
                }
            }
            if blocks.is_empty() {
                continue;
            }
            messages.push(json!({
                "msgType": if role == "assistant" { "assistant" } else { "user" },
                "uuid": format!("hermes-{session}-{row_id}"),
                "content": blocks,
                "timestamp": millis(at),
                "segmentIndex": 0,
                "isCompactBoundary": false,
            }));
        }
    }
    let skip = messages.len().saturating_sub(MAX_MESSAGES);
    Ok(messages.split_off(skip))
}

impl HermesBridgeManager {
    /// A bot's chats plus the CCEM sessions handed to it or instructed through it.
    pub fn bot_sessions(&self) -> Result<Value, String> {
        if !self.root.join("bridge.sqlite3").exists() {
            return Ok(json!([]));
        }
        let (connections, routes, bindings, operations) = self.with_store(|s| {
            Ok((
                s.connections()?,
                s.routes()?,
                s.session_bindings()?,
                s.operations()?,
            ))
        })?;
        let mut sessions = Vec::new();
        for route in routes.iter().filter(|route| owned(&connections, route)) {
            for (generation, path) in chat_databases(&self.root, route) {
                match list_chats(&path, route, generation) {
                    Ok(chats) => sessions.extend(chats),
                    // One unreadable chat must not hide the others.
                    Err(error) => eprintln!("Hermes chat list skipped: {error}"),
                }
            }
        }
        for task in tasks(&connections, &routes, &bindings, &operations) {
            sessions.push(self.task_value(task)?);
        }
        sessions.sort_by_key(|session| std::cmp::Reverse(session["updatedAt"].as_i64()));
        Ok(json!(sessions))
    }

    fn task_value(&self, task: Task<'_>) -> Result<Value, String> {
        let summary = self.native.get_session_summary(task.runtime_id)?;
        let live = summary.as_ref();
        let title = live
            .and_then(|s| s.display_title.clone())
            .or(task.title)
            .or_else(|| {
                live.and_then(|s| s.initial_user_prompt.as_deref().map(|p| plain_line(p, 60)))
            });
        Ok(json!({
            "kind": "task",
            "id": task.runtime_id,
            "accountRef": task.account,
            "title": title,
            "bound": task.bound,
            "updatedAt": live.map(|s| s.updated_at.timestamp_millis()).unwrap_or(task.updated_at),
            "available": live.is_some(),
            "status": live.map(|s| &s.status),
            "provider": live.map(|s| s.provider),
            "providerSessionId": live.and_then(|s| s.provider_session_id.clone()),
            "codexIsolated": live.and_then(|s| s.codex_isolated),
            "projectDir": live.map(|s| &s.project_dir),
            "envName": live.map(|s| &s.env_name),
        }))
    }

    pub fn bot_chat_messages(
        &self,
        route_id: &str,
        generation: i64,
        session_id: &str,
    ) -> Result<Value, String> {
        let route = self.with_store(|s| {
            let connections = s.connections()?;
            s.routes()?
                .into_iter()
                .find(|route| route.id == route_id && owned(&connections, route))
                .ok_or_else(|| "route_not_found".into())
        })?;
        let (_, path) = chat_databases(&self.root, &route)
            .into_iter()
            .find(|(candidate, _)| *candidate == generation)
            .ok_or("session_not_found")?;
        Ok(json!(read_messages(
            &path,
            &route.source.platform,
            session_id
        )?))
    }
}

fn owned(connections: &[ConnectionRecord], route: &Route) -> bool {
    connections
        .iter()
        .any(|c| c.account_ref == route.source.account_ref && c.platform == route.source.platform)
}

struct Task<'a> {
    runtime_id: &'a str,
    account: &'a str,
    title: Option<String>,
    bound: bool,
    updated_at: i64,
}

fn tasks<'a>(
    connections: &[ConnectionRecord],
    routes: &'a [Route],
    bindings: &'a [SessionBinding],
    operations: &'a [Operation],
) -> Vec<Task<'a>> {
    let mut seen = HashSet::new();
    let mut tasks = Vec::new();
    for binding in bindings {
        let Some(route) = routes.iter().find(|r| {
            r.id == binding.route_id
                && r.generation == binding.generation
                && r.enabled
                && owned(connections, r)
        }) else {
            continue;
        };
        seen.insert(binding.runtime_id.as_str());
        tasks.push(Task {
            runtime_id: &binding.runtime_id,
            account: &route.source.account_ref,
            title: Some(binding.title.clone()).filter(|t| !t.trim().is_empty()),
            bound: true,
            updated_at: binding.last_decision_at.unwrap_or(binding.created_at),
        });
    }
    // Operations are newest first, so each session keeps its latest instruction.
    // A handed-off session records its operations under the binding, not the pairing.
    for operation in operations.iter().filter(|op| !op.runtime_id.is_empty()) {
        let Some(route) = routes.iter().find(|r| {
            (r.id == operation.route_id
                || bindings
                    .iter()
                    .any(|b| b.id == operation.route_id && b.route_id == r.id))
                && owned(connections, r)
        }) else {
            continue;
        };
        if operation.runtime_id.starts_with("create:") || !seen.insert(&operation.runtime_id) {
            continue;
        }
        tasks.push(Task {
            runtime_id: &operation.runtime_id,
            account: &route.source.account_ref,
            title: Some(plain_line(&operation.text, 60)).filter(|t| !t.is_empty()),
            bound: false,
            updated_at: operation.updated_at,
        });
    }
    tasks
}

#[cfg(test)]
#[path = "bot_sessions_tests.rs"]
mod tests;
