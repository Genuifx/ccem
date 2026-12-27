//! The desktop cat on macOS: AppKit and Core Animation in `native/pet`, fed
//! from here. Rust decides what the sessions amount to and does what the user
//! asks; Swift owns the windows, the bubbles and everything the cat does.
//! They talk in JSON over the few C functions below. Windows keeps the web
//! page behind pet_window.rs.
use crate::config;
use crate::event_bus::SessionEventPayload;
use crate::native_runtime::{NativeRuntimeManager, NativeSessionSummary};
use crate::pet_notifications::{open_pet_notification, PetOpenSessionRequest};
use crate::session::{Session, SessionManager};
use crate::title_overrides::TitleOverrides;
use crate::tray::tray_session_title;
use crate::workspace_decorations::should_replay_decoration_events;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::{
    cmp::Reverse,
    collections::{HashMap, HashSet},
    ffi::{c_char, c_void, CStr, CString},
    path::{Path, PathBuf},
    sync::{
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
        Arc, Mutex, OnceLock,
    },
    time::Duration,
};
use tauri::{path::BaseDirectory, AppHandle, Emitter, Listener, Manager};

extern "C" {
    fn ccem_pet_show(
        host: *mut c_void,
        pictures: *const c_char,
        callback: extern "C" fn(*const c_char),
    );
    fn ccem_pet_hide();
    fn ccem_pet_apply(json: *const c_char);
}

const NOTICE_LIMIT: usize = 3;
const FINISHED_FOR: Duration = Duration::from_secs(10 * 60);
/// What a running session says changes without an event.
const REFRESH_BUSY: Duration = Duration::from_secs(3);
const REFRESH_QUIET: Duration = Duration::from_secs(60);
/// Sessions report in bursts.
const SETTLE: Duration = Duration::from_millis(120);
const PREVIEW_EVENTS: u64 = 60;
const MESSAGE_CHARS: usize = 96;
const SESSION_EVENTS: [&str; 5] = [
    "native-session-updated",
    "session-updated",
    "task-completed",
    "task-error",
    "session-interrupted",
];

static APP: OnceLock<AppHandle> = OnceLock::new();
static WORKER: Mutex<Option<Sender<()>>> = Mutex::new(None);
static BOARD: Mutex<Option<Board>> = Mutex::new(None);

// ------------------------------------------------------------- what is shown

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
enum Tone {
    // In the order the bubbles are listed.
    Attention,
    Failed,
    Interrupted,
    Done,
    Running,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Mood {
    Idle,
    Thinking,
    Working,
    Attention,
    Failed,
}

/// A session worth telling about.
#[derive(Clone, Debug)]
struct Notice {
    runtime_id: String,
    provider: String,
    provider_session_id: Option<String>,
    status: String,
    title: String,
    /// Empty while a running session has not said anything yet.
    message: String,
    tone: Tone,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, PartialEq, Serialize)]
struct Bubble {
    id: String,
    title: String,
    message: String,
    tone: Tone,
}

#[derive(Debug, PartialEq, Serialize)]
struct State {
    theme: String,
    english: bool,
    mood: Mood,
    notices: Vec<Bubble>,
}

/// The latest notices, and those the user has put away. A dismissal lasts until
/// the session gets into another state.
#[derive(Default)]
struct Board {
    notices: Vec<Notice>,
    dismissed: HashSet<(String, Tone)>,
}

impl Board {
    fn update(&mut self, mut notices: Vec<Notice>) {
        let current: HashSet<_> = notices
            .iter()
            .map(|notice| (notice.runtime_id.clone(), notice.tone))
            .collect();
        self.dismissed.retain(|key| current.contains(key));
        notices.retain(|notice| !self.dismissed.contains(&(notice.runtime_id.clone(), notice.tone)));
        // Running sessions keep their order, or they would trade places all the time.
        notices.sort_by_key(|notice| {
            let time = if notice.tone == Tone::Running { notice.created_at } else { notice.updated_at };
            (notice.tone, Reverse(time))
        });
        self.notices = notices;
    }

    fn dismiss(&mut self, runtime_id: &str) -> Option<Notice> {
        let index = self.notices.iter().position(|notice| notice.runtime_id == runtime_id)?;
        let notice = self.notices.remove(index);
        self.dismissed.insert((notice.runtime_id.clone(), notice.tone));
        Some(notice)
    }

    fn mood(&self) -> Mood {
        let has = |tone| self.notices.iter().any(|notice| notice.tone == tone);
        if has(Tone::Attention) {
            Mood::Attention
        } else if has(Tone::Running) {
            let spoken = |notice: &Notice| notice.tone == Tone::Running && !notice.message.is_empty();
            if self.notices.iter().any(spoken) { Mood::Working } else { Mood::Thinking }
        } else if has(Tone::Failed) {
            Mood::Failed
        } else {
            Mood::Idle
        }
    }

    fn state(&self, theme: String, english: bool) -> State {
        let notices = self
            .notices
            .iter()
            .take(NOTICE_LIMIT)
            .map(|notice| Bubble {
                id: notice.runtime_id.clone(),
                title: notice.title.clone(),
                message: match notice.message.as_str() {
                    "" => default_message(notice.tone, english).to_string(),
                    message => message.to_string(),
                },
                tone: notice.tone,
            })
            .collect();
        State { theme, english, mood: self.mood(), notices }
    }
}

fn default_message(tone: Tone, english: bool) -> &'static str {
    match (tone, english) {
        (Tone::Attention, false) => "需要你处理",
        (Tone::Attention, true) => "Needs you",
        (Tone::Failed, false) => "出错了",
        (Tone::Failed, true) => "Failed",
        (Tone::Interrupted, false) => "已中断",
        (Tone::Interrupted, true) => "Interrupted",
        (Tone::Done, false) => "已完成",
        (Tone::Done, true) => "Done",
        (Tone::Running, false) => "正在思考",
        (Tone::Running, true) => "Thinking",
    }
}

/// What the workspace sidebar flags a session for.
fn need_message(kind: &str, english: bool) -> &'static str {
    match (kind, english) {
        ("permission_required", false) => "等你批准",
        ("permission_required", true) => "Waiting for your approval",
        ("plan_review", false) => "计划写好了，等你过目",
        ("plan_review", true) => "Plan ready for review",
        ("input_required", false) => "有问题问你",
        ("input_required", true) => "Has a question for you",
        _ => default_message(Tone::Attention, english),
    }
}

/// `ready` is what a session is in after a finished turn, however long ago.
fn native_tone(status: &str, is_active: bool, needs_user: bool, age: Duration) -> Option<Tone> {
    if needs_user || (is_active && status == "permission_quarantined") {
        return Some(Tone::Attention);
    }
    let recent = age <= FINISHED_FOR;
    match status {
        "processing" | "running" | "initializing" | "pending" if is_active => Some(Tone::Running),
        "error" | "failed" if recent => Some(Tone::Failed),
        "interrupted" if recent => Some(Tone::Interrupted),
        "ready" if is_active && recent => Some(Tone::Done),
        _ => None,
    }
}

fn terminal_tone(status: &str, age: Duration) -> Option<Tone> {
    match status {
        "running" => Some(Tone::Running),
        "interrupted" if age <= FINISHED_FOR => Some(Tone::Interrupted),
        "error" | "failed" if age <= FINISHED_FOR => Some(Tone::Failed),
        _ => None,
    }
}

fn age(now: DateTime<Utc>, then: DateTime<Utc>) -> Duration {
    (now - then).to_std().unwrap_or_default()
}

fn project_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map_or_else(|| path.to_string(), |name| name.to_string_lossy().into_owned())
}

/// One line of plain text out of whatever Markdown the model writes.
fn plain_line(text: &str) -> String {
    let words = text
        .split_whitespace()
        .filter(|word| !word.chars().all(|c| matches!(c, '#' | '-' | '*' | '>' | '|' | '`' | '=')))
        .map(|word| word.replace("**", "").replace('`', ""))
        .collect::<Vec<_>>()
        .join(" ");
    match words.char_indices().nth(MESSAGE_CHARS) {
        Some((end, _)) => format!("{}…", words[..end].trim_end()),
        None => words,
    }
}

/// The latest thing the model said: its last run of text, without tool calls.
fn latest_words<'a>(payloads: impl DoubleEndedIterator<Item = &'a SessionEventPayload>) -> String {
    let mut chunks: Vec<&str> = Vec::new();
    for payload in payloads.rev() {
        match payload {
            SessionEventPayload::AssistantChunk { text } => chunks.push(text),
            SessionEventPayload::UserPrompt { .. } => break,
            _ if chunks.iter().any(|chunk| !chunk.trim().is_empty()) => break,
            _ => chunks.clear(),
        }
    }
    plain_line(&chunks.into_iter().rev().collect::<String>())
}

// ------------------------------------------------------------------- worker

/// Reads the sessions, remembering what each said until it says more.
struct Reader {
    native: Arc<NativeRuntimeManager>,
    terminal: Arc<SessionManager>,
    words: HashMap<String, (Option<u64>, String)>,
    /// When a terminal session was first seen in its current state; it has no
    /// time of its own for that.
    changed: HashMap<String, (String, DateTime<Utc>)>,
}

impl Reader {
    fn notices(&mut self, english: bool, now: DateTime<Utc>) -> Vec<Notice> {
        let mut listed: Vec<(NativeSessionSummary, Tone, Option<String>)> = self
            .native
            .list_sessions()
            .into_iter()
            .filter_map(|summary| {
                let need = (summary.is_active && should_replay_decoration_events(&summary.status))
                    .then(|| self.native.attention_summary(&summary.runtime_id).ok()?.attention_kind())
                    .flatten();
                let tone = native_tone(&summary.status, summary.is_active, need.is_some(), age(now, summary.updated_at))?;
                // A lead sums up what its workers did, but cannot answer for the user.
                (summary.report_to.is_none() || tone == Tone::Attention).then_some((summary, tone, need))
            })
            .collect();
        let mut summaries: Vec<_> = listed.iter().map(|(summary, ..)| summary.clone()).collect();
        TitleOverrides::load().apply_native_session_titles(&mut summaries);
        self.native.enrich_initial_user_prompts(&mut summaries);
        for (entry, summary) in listed.iter_mut().zip(summaries) {
            entry.0 = summary;
        }

        self.words.retain(|id, _| listed.iter().any(|(summary, ..)| summary.runtime_id == *id));
        let mut notices: Vec<Notice> = listed
            .into_iter()
            .map(|(summary, tone, need)| Notice {
                title: tray_session_title(&summary).unwrap_or_else(|| project_name(&summary.project_dir)),
                message: match need {
                    Some(kind) => need_message(&kind, english).to_string(),
                    None if tone == Tone::Attention => String::new(),
                    None => self.words(&summary),
                },
                provider: summary.provider.as_str().to_string(),
                runtime_id: summary.runtime_id,
                provider_session_id: summary.provider_session_id,
                status: summary.status,
                tone,
                created_at: summary.created_at,
                updated_at: summary.updated_at,
            })
            .collect();

        let sessions = self.terminal.list_sessions();
        self.changed.retain(|id, _| sessions.iter().any(|session| session.id == *id));
        notices.extend(sessions.into_iter().filter_map(|session| self.terminal_notice(session, english, now)));
        notices
    }

    fn terminal_notice(&mut self, session: Session, english: bool, now: DateTime<Utc>) -> Option<Notice> {
        let started = DateTime::parse_from_rfc3339(&session.start_time)
            .map_or(now, |time| time.with_timezone(&Utc));
        let known = self.changed.get(&session.id).cloned();
        let since = match &known {
            Some((status, since)) if *status == session.status => *since,
            Some(_) => now,
            None => started,
        };
        self.changed.insert(session.id.clone(), (session.status.clone(), since));
        // Seen running before, so this is news and not an old leftover.
        let finished = session.status == "stopped" && known.is_some() && age(now, since) <= FINISHED_FOR && since != started;
        let tone = if finished { Tone::Done } else { terminal_tone(&session.status, age(now, since))? };
        Some(Notice {
            title: project_name(&session.working_dir),
            message: match tone {
                Tone::Running if english => "Running in the terminal".to_string(),
                Tone::Running => "正在终端里运行".to_string(),
                _ => String::new(),
            },
            provider: session.client,
            runtime_id: session.id,
            provider_session_id: None,
            status: session.status,
            tone,
            created_at: started,
            updated_at: since,
        })
    }

    fn words(&mut self, summary: &NativeSessionSummary) -> String {
        if let Some((seq, words)) = self.words.get(&summary.runtime_id) {
            if *seq == summary.last_event_seq && seq.is_some() {
                return words.clone();
            }
        }
        let Ok(batch) = self.native.replay_preview(&summary.runtime_id, PREVIEW_EVENTS) else {
            return String::new();
        };
        let words = latest_words(batch.events.iter().map(|event| &event.payload));
        self.words
            .insert(summary.runtime_id.clone(), (summary.last_event_seq, words.clone()));
        words
    }
}

fn apply(state: &State) {
    let text = serde_json::to_string(state).ok().and_then(|text| CString::new(text).ok());
    if let Some(text) = text {
        // SAFETY: Swift copies the string before returning.
        unsafe { ccem_pet_apply(text.as_ptr()) };
    }
}

fn run(app: AppHandle, wake: Receiver<()>) {
    let mut reader = Reader {
        native: app.state::<Arc<NativeRuntimeManager>>().inner().clone(),
        terminal: app.state::<Arc<SessionManager>>().inner().clone(),
        words: HashMap::new(),
        changed: HashMap::new(),
    };
    let mut last = None;
    loop {
        let settings = config::read_settings().unwrap_or_default();
        let english = settings
            .language
            .as_deref()
            .is_some_and(|language| language.trim().eq_ignore_ascii_case("en"));
        let now = Utc::now();
        let notices = reader.notices(english, now);
        let state = {
            let mut board = BOARD.lock().unwrap_or_else(|error| error.into_inner());
            let board = board.get_or_insert_with(Board::default);
            board.update(notices);
            board.state(settings.theme, english)
        };
        let busy = matches!(state.mood, Mood::Thinking | Mood::Working | Mood::Attention);
        if last.as_ref() != Some(&state) {
            apply(&state);
            last = Some(state);
        }
        match wake.recv_timeout(if busy { REFRESH_BUSY } else { REFRESH_QUIET }) {
            Ok(()) => {
                std::thread::sleep(SETTLE);
                while wake.try_recv().is_ok() {}
            }
            Err(RecvTimeoutError::Timeout) => {}
            // Hidden.
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

// ------------------------------------------------------------------ control

fn refresh() {
    if let Ok(worker) = WORKER.lock() {
        if let Some(sender) = worker.as_ref() {
            let _ = sender.send(());
        }
    }
}

/// The folder with the painted pets. Dev builds do not copy resources.
fn pictures(app: &AppHandle) -> PathBuf {
    if cfg!(debug_assertions) {
        return PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/pets");
    }
    app.path()
        .resolve("resources/pets", BaseDirectory::Resource)
        .unwrap_or_default()
}

/// Shows or hides the cat. Also called after every settings change.
pub(crate) fn set_enabled(app: &AppHandle, enabled: bool) -> Result<(), String> {
    if APP.set(app.clone()).is_ok() {
        for event in SESSION_EVENTS {
            app.listen_any(event, |_| refresh());
        }
    }
    let mut worker = WORKER.lock().map_err(|_| "pet worker lock".to_string())?;
    if !enabled {
        if worker.take().is_some() {
            // SAFETY: no arguments; Swift hops to the main thread itself.
            unsafe { ccem_pet_hide() };
        }
        return Ok(());
    }
    if let Some(sender) = worker.as_ref() {
        // The theme may have changed.
        let _ = sender.send(());
        return Ok(());
    }
    let host = app
        .get_webview_window("main")
        .and_then(|window| window.ns_window().ok())
        .unwrap_or(std::ptr::null_mut());
    let pictures = pictures(app);
    let pictures = CString::new(pictures.to_string_lossy().as_ref())
        .map_err(|error| format!("desktop pet pictures: {error}"))?;
    // SAFETY: the main window lives as long as the app; Swift retains it, and
    // copies the path before it returns.
    unsafe { ccem_pet_show(host, pictures.as_ptr(), on_action) };
    let (sender, receiver) = mpsc::channel();
    let app = app.clone();
    std::thread::Builder::new()
        .name("desktop-pet".into())
        .spawn(move || run(app, receiver))
        .map_err(|error| format!("start desktop pet: {error}"))?;
    *worker = Some(sender);
    Ok(())
}

#[derive(Deserialize)]
struct Action {
    #[serde(rename = "type")]
    kind: String,
    id: Option<String>,
}

extern "C" fn on_action(json: *const c_char) {
    // SAFETY: Swift passes a NUL-terminated string that outlives this call.
    let text = unsafe { CStr::from_ptr(json) }.to_string_lossy().into_owned();
    // Off the main thread, which this is called on.
    std::thread::spawn(move || {
        let result = serde_json::from_str(&text)
            .map_err(|error| error.to_string())
            .and_then(perform);
        if let Err(error) = result {
            eprintln!("Desktop pet action {text} failed: {error}");
        }
    });
}

fn perform(action: Action) -> Result<(), String> {
    let app = APP.get().ok_or("no app")?;
    let dismiss = |id: Option<String>| {
        let mut board = BOARD.lock().unwrap_or_else(|error| error.into_inner());
        board.as_mut()?.dismiss(&id?)
    };
    match action.kind.as_str() {
        "open" => {
            let notice = dismiss(action.id).ok_or("no such notice")?;
            refresh();
            open_pet_notification(
                app.clone(),
                PetOpenSessionRequest {
                    notification_id: String::new(),
                    runtime_id: notice.runtime_id,
                    provider_session_id: notice.provider_session_id,
                    provider: Some(notice.provider),
                    status: notice.status,
                    mark_read: false,
                },
            )
        }
        "dismiss" => {
            dismiss(action.id);
            refresh();
            Ok(())
        }
        "app" => {
            let window = app.get_window("main").ok_or("no main window")?;
            let _ = window.show();
            let _ = window.unminimize();
            window.set_focus().map_err(|error| error.to_string())
        }
        "hide" => {
            config::update_settings(|settings| settings.desktop_pet_enabled = false)?;
            set_enabled(app, false)?;
            // An open settings page would otherwise save the old value back.
            app.emit("pet-window-enabled-changed", false)
                .map_err(|error| error.to_string())
        }
        kind => Err(format!("unknown action {kind}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RECENT: Duration = Duration::from_secs(30);
    const OLD: Duration = Duration::from_secs(3600);

    fn notice(id: &str, tone: Tone, minute: i64) -> Notice {
        let time = DateTime::from_timestamp(minute * 60, 0).unwrap();
        Notice {
            runtime_id: id.into(),
            provider: "claude".into(),
            provider_session_id: None,
            status: "ready".into(),
            title: id.into(),
            message: String::new(),
            tone,
            created_at: time,
            updated_at: time,
        }
    }

    fn ids(board: &Board) -> Vec<&str> {
        board.notices.iter().map(|notice| notice.runtime_id.as_str()).collect()
    }

    #[test]
    fn a_finished_turn_is_done_not_running() {
        assert_eq!(native_tone("processing", true, false, OLD), Some(Tone::Running));
        assert_eq!(native_tone("ready", true, false, RECENT), Some(Tone::Done));
        assert_eq!(native_tone("ready", true, false, OLD), None);
        assert_eq!(native_tone("stopped", false, false, RECENT), None);
        assert_eq!(native_tone("error", false, false, RECENT), Some(Tone::Failed));
        assert_eq!(native_tone("error", false, false, OLD), None);
    }

    #[test]
    fn a_session_waiting_for_the_user_is_flagged_while_processing() {
        assert_eq!(native_tone("processing", true, true, OLD), Some(Tone::Attention));
        assert_eq!(native_tone("permission_quarantined", true, false, OLD), Some(Tone::Attention));
    }

    #[test]
    fn those_waiting_come_first_and_running_ones_keep_their_order() {
        let mut board = Board::default();
        let mut busy = notice("old-but-busy", Tone::Running, 1);
        busy.updated_at = DateTime::from_timestamp(9_000, 0).unwrap();
        board.update(vec![busy, notice("new", Tone::Running, 5), notice("done", Tone::Done, 3), notice("ask", Tone::Attention, 0)]);
        assert_eq!(ids(&board), ["ask", "done", "new", "old-but-busy"]);
        assert_eq!(board.mood(), Mood::Attention);
        assert_eq!(board.state("system".into(), false).notices.len(), NOTICE_LIMIT);
    }

    #[test]
    fn a_dismissal_ends_when_the_session_moves_on() {
        let mut board = Board::default();
        board.update(vec![notice("a", Tone::Running, 1)]);
        assert!(board.dismiss("a").is_some());
        board.update(vec![notice("a", Tone::Running, 1)]);
        assert!(ids(&board).is_empty());
        board.update(vec![notice("a", Tone::Done, 1)]);
        assert_eq!(ids(&board), ["a"]);
        board.update(vec![notice("a", Tone::Running, 1)]);
        assert_eq!(ids(&board), ["a"]);
    }

    #[test]
    fn mood_tells_thinking_from_working() {
        let mut board = Board::default();
        assert_eq!(board.mood(), Mood::Idle);
        board.update(vec![notice("a", Tone::Running, 1), notice("b", Tone::Failed, 2)]);
        assert_eq!(board.mood(), Mood::Thinking);
        assert_eq!(board.state("system".into(), false).notices[1].message, "正在思考");
        board.notices[1].message = "hi".into();
        assert_eq!(board.mood(), Mood::Working);
        board.update(vec![notice("b", Tone::Failed, 2)]);
        assert_eq!(board.mood(), Mood::Failed);
    }

    #[test]
    fn words_come_from_the_last_answer_as_one_plain_line() {
        let chunk = |text: &str| SessionEventPayload::AssistantChunk { text: text.into() };
        let tool = SessionEventPayload::SystemMessage { message: "tool".into() };
        let events = [chunk("old"), tool.clone(), chunk("## **Do"), chunk("ne**\n- see `a.rs`"), tool.clone()];
        assert_eq!(latest_words(events.iter()), "Done see a.rs");
        let prompt = SessionEventPayload::UserPrompt {
            text: "next".into(),
            image_count: 0,
            client_message_id: None,
            images: None,
            annotations: None,
            canonical_hash: None,
            origin: None,
        };
        assert_eq!(latest_words([chunk("old"), prompt].iter()), "");
        assert_eq!(plain_line(&"字".repeat(200)).chars().count(), MESSAGE_CHARS + 1);
    }
}
