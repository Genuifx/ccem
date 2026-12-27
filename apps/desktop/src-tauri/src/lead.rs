//! CCEM 主理人 (leads): Claude or Antigravity sessions that dispatch work to
//! other sessions and talk to the user. There can be several, each with its
//! own name, avatar, notebook and models. CCEM only records, delivers and
//! wakes; dispatching, review and escalation are left to the model's own
//! judgment.
//! Design: docs/plans/2026-12-12-ccem-lead-module-design.md

mod asks;
pub(crate) mod codex_catalog;
mod roster;
mod settings;

pub(crate) use asks::{answer_ask, dismiss_ask, raise_ask, record_receipt, settle_asks_on_user_reply, AskRequest};
use roster::{create_lead, remove_lead, update_lead};
pub(crate) use settings::AgentChoice;
pub use settings::LeadSettings;
use settings::project_holds;

use crate::config::EnvironmentMutationCoordinator;
use crate::external_control::{build_runtime_link, ExternalControlManager};
use crate::native_runtime::{
    validate_task_model, NativeProvider, NativeRuntimeManager, NativeSessionSummary,
    REPORT_CLIENT_PREFIX,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};

const RULES_TEMPLATE: &str = include_str!("lead/rules.md");
const RULES_MARKER: &str = "<!-- ccem:lead-rules";
/// The same rules under each provider's native instruction file name.
const RULE_FILES: [&str; 2] = ["CLAUDE.md", "GEMINI.md"];
const MAX_LEADS: usize = 12;
const MAX_NAME_CHARS: usize = 24;
const MAX_PROJECTS: usize = 20;
const MAX_PROJECT_CHARS: usize = 1024;
const MAX_RETIRED: usize = 20;
const MAX_ASKS: usize = 100;
const MAX_RECEIPTS: usize = 300;
const EFFORTS: [&str; 6] = ["minimal", "low", "medium", "high", "xhigh", "max"];
/// The first lead: the one single-lead builds kept, in the `lead_dir()` notebook.
const FIRST_LEAD_ID: &str = "default";
/// Avatar keys name the app's built-in cartoon set; the backend only stores them.
const DEFAULT_AVATAR: &str = "owl";
pub(crate) const ASK_CLIENT_PREFIX: &str = "lead-ask:";
pub(crate) const CHANGED_EVENT: &str = "lead-changed";
const BOOT_PROMPT: &str = "开工。先按规则读本，再用一两句话向我报到：在办几件，有没有要我拍板的；没有在办就说一句准备好了。";

/// Serializes read-modify-write of the state file inside this process.
static STATE_LOCK: Mutex<()> = Mutex::new(());
/// Two clicks must not start two leads.
static START_LOCK: Mutex<()> = Mutex::new(());

fn lead_dir() -> Result<PathBuf, String> {
    match std::env::var("CCEM_LEAD_DIR") {
        Ok(value) if !value.trim().is_empty() => {
            let path = PathBuf::from(value.trim());
            if path.is_absolute() {
                Ok(path)
            } else {
                Err("CCEM_LEAD_DIR must be an absolute path".into())
            }
        }
        _ => Ok(crate::config::get_ccem_dir().join("lead")),
    }
}

/// Notebooks of leads added later: `~/.ccem/leads/<id>`, beside the first
/// one. Never inside it: Claude also reads CLAUDE.md from parent folders.
fn leads_root(home: &Path) -> PathBuf {
    home.with_file_name("leads")
}

/// `~/.ccem/lead` -> `~/.ccem/lead.json`: CCEM state stays out of the notebook.
fn state_path_for(dir: &Path) -> PathBuf {
    let mut name = dir
        .file_name()
        .map(|name| name.to_os_string())
        .unwrap_or_else(|| "lead".into());
    name.push(".json");
    dir.with_file_name(name)
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut cut: String = text.chars().take(max.saturating_sub(1)).collect();
    cut.push('…');
    cut
}

fn shell_quote(value: &str) -> String {
    if !value.is_empty()
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-/:@".contains(c))
    {
        return value.to_string();
    }
    format!("'{}'", value.replace('\'', "'\\''"))
}

// ------------------------------------------------------------------- state

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AskStatus {
    Open,
    Answered,
    Dismissed,
    /// Its lead was replaced before the user answered.
    Transferred,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LeadAsk {
    pub id: String,
    /// The lead whose row shows it (see `asks::ask_owner`).
    #[serde(default)]
    pub lead_id: String,
    pub runtime_id: String,
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub options: Vec<String>,
    pub created_at: DateTime<Utc>,
    pub status: AskStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReceiptEntry {
    pub at: DateTime<Utc>,
    pub source: String,
    pub target: String,
    pub seq: u64,
    /// completed | failed | interrupted | needs_approval
    pub outcome: String,
    pub headline: String,
}

/// One lead: who it is to the user, where its notebook is, which sessions
/// were it (a restart retires the previous one) and the models it uses.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct LeadProfile {
    pub id: String,
    /// Empty: the app names it after its avatar.
    pub name: String,
    pub avatar: String,
    /// The notebook: the lead's working directory and memory.
    pub dir: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current: Option<String>,
    pub retired: Vec<String>,
    pub settings: LeadSettings,
}

impl LeadProfile {
    fn owns(&self, runtime_id: &str) -> bool {
        self.current.as_deref() == Some(runtime_id) || self.retired.iter().any(|id| id == runtime_id)
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct LeadState {
    pub leads: Vec<LeadProfile>,
    pub asks: Vec<LeadAsk>,
    pub receipts: Vec<ReceiptEntry>,
    // A single-lead state file's fields: read once into the first lead by
    // `settle`, never written back.
    #[serde(skip_serializing)]
    current: Option<String>,
    #[serde(skip_serializing)]
    retired: Vec<String>,
    #[serde(skip_serializing)]
    settings: Option<LeadSettings>,
}

fn not_found(id: &str) -> String {
    format!("LEAD_NOT_FOUND: lead {id} does not exist")
}

impl LeadState {
    /// Fills in what fresh and older state files lack: there is always a
    /// first lead (notebook `home`), a single-lead file becomes it, and asks
    /// raised before leads had ids belong to it.
    fn settle(&mut self, home: &Path) {
        let current = self.current.take();
        let retired = std::mem::take(&mut self.retired);
        let settings = self.settings.take();
        if self.leads.is_empty() {
            self.leads.push(LeadProfile {
                id: FIRST_LEAD_ID.into(),
                avatar: DEFAULT_AVATAR.into(),
                dir: home.display().to_string(),
                current,
                retired,
                settings: settings.unwrap_or_default(),
                ..LeadProfile::default()
            });
        }
        let first = self.leads[0].id.clone();
        for ask in self.asks.iter_mut().filter(|ask| ask.lead_id.is_empty()) {
            ask.lead_id = first.clone();
        }
    }

    /// The lead a session is (or was, before a restart).
    fn lead_of(&self, runtime_id: &str) -> Option<&LeadProfile> {
        self.leads.iter().find(|lead| lead.owns(runtime_id))
    }

    fn is_lead(&self, runtime_id: &str) -> bool {
        self.lead_of(runtime_id).is_some()
    }

    /// The lead focused on the project `dir` is in. The most specific
    /// project wins; on a tie, the lead added first.
    fn lead_for_project(&self, dir: &str) -> Option<&LeadProfile> {
        let mut best: Option<(&LeadProfile, usize)> = None;
        for lead in &self.leads {
            for project in &lead.settings.projects {
                let deeper = best.is_none_or(|(_, len)| project.len() > len);
                if deeper && project_holds(project, dir, cfg!(windows)) {
                    best = Some((lead, project.len()));
                }
            }
        }
        best.map(|(lead, _)| lead)
    }

    fn find(&self, id: &str) -> Option<&LeadProfile> {
        self.leads.iter().find(|lead| lead.id == id)
    }

    fn find_mut(&mut self, id: &str) -> Result<&mut LeadProfile, String> {
        self.leads
            .iter_mut()
            .find(|lead| lead.id == id)
            .ok_or_else(|| not_found(id))
    }

    fn bound(&mut self) {
        for lead in &mut self.leads {
            let excess = lead.retired.len().saturating_sub(MAX_RETIRED);
            lead.retired.drain(..excess);
        }
        let excess = self.receipts.len().saturating_sub(MAX_RECEIPTS);
        self.receipts.drain(..excess);
        // Open asks always stay; the oldest closed ones go first.
        let mut excess = self.asks.len().saturating_sub(MAX_ASKS);
        self.asks.retain(|ask| {
            if excess > 0 && ask.status != AskStatus::Open {
                excess -= 1;
                return false;
            }
            true
        });
    }
}

/// `home` is the first lead's notebook, should the file not name one yet.
fn load_at(path: &Path, home: &Path) -> Result<LeadState, String> {
    let mut state: LeadState = match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|error| format!("LEAD_STATE_INVALID: {}: {error}", path.display()))?,
        Err(error) if error.kind() == ErrorKind::NotFound => LeadState::default(),
        Err(error) => return Err(format!("Failed to read {}: {error}", path.display())),
    };
    state.settle(home);
    Ok(state)
}

fn save_at(path: &Path, state: &LeadState) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(state)
        .map_err(|error| format!("Failed to serialize lead state: {error}"))?;
    crate::secure_fs::write_private_atomic(path, &bytes)
        .map_err(|error| format!("Failed to write {}: {error}", path.display()))
}

fn lock_state() -> std::sync::MutexGuard<'static, ()> {
    // The guarded value is `()`: a poisoned lock carries no broken data.
    STATE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn read_state() -> Result<LeadState, String> {
    let _guard = lock_state();
    let home = lead_dir()?;
    load_at(&state_path_for(&home), &home)
}

fn update_state<T>(apply: impl FnOnce(&mut LeadState) -> Result<T, String>) -> Result<T, String> {
    let _guard = lock_state();
    let home = lead_dir()?;
    let path = state_path_for(&home);
    let mut state = load_at(&path, &home)?;
    let value = apply(&mut state)?;
    state.bound();
    save_at(&path, &state)?;
    Ok(value)
}

// ------------------------------------------------------------------- rules

/// How the rules spell the CLI: plain `ccem`, unless `CCEM_LEAD_CLI` names an
/// absolute path (a dev build pointing its lead at the matching CLI).
pub(crate) fn cli_command() -> String {
    match std::env::var("CCEM_LEAD_CLI") {
        Ok(value) if Path::new(value.trim()).is_absolute() => shell_quote(value.trim()),
        _ => "ccem".to_string(),
    }
}

/// The rules' section on the lead's focus projects; nothing when it has none.
fn projects_section(projects: &[String], cli: &str) -> String {
    if projects.is_empty() {
        return String::new();
    }
    let list: String = projects.iter().map(|path| format!("- `{path}`\n")).collect();
    format!(
        "## 你重点关注的项目\n\n用户让你重点照看这些项目：\n\n{list}\n\
         - 派活、核对、汇报都先顾着它们。\n\
         - 读本时顺带跑 `{cli} desktop sessions --cwd 〔项目路径〕 --json`，看看这些项目里还有谁在跑，用户自己开的也算，别让同一个仓库同时有两个会话写代码。\n\
         - 用户交代的事不在这些项目里，照常办；拿不准该在哪个仓库做，就问用户。\n\n"
    )
}

/// The models the user set for each worker role, as `desktop create` flags.
fn roles_section(settings: &LeadSettings) -> String {
    let list = |choices: &[AgentChoice]| -> String {
        choices.iter().map(|choice| format!("  - `{}`\n", choice.cli_flags())).collect()
    };
    format!(
        "用户在 CCEM 设好的分工，模型参数直接接在 `desktop create` 后面：\n\n\
         - 实现模型：\n{}\
         - 审查模型：\n{}",
        list(&settings.implementers),
        list(&settings.reviewers),
    )
}

/// Fills `{{NAME}}` placeholders in one pass, so the text put in (paths,
/// environment names) is never searched for placeholders itself.
fn fill_placeholders(template: &str, values: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(template.len() + 1024);
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let tail = &rest[start..];
        let filled = tail[2..].find("}}").and_then(|end| {
            let name = &tail[2..2 + end];
            values
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value, end + 4))
        });
        match filled {
            Some((value, used)) => {
                out.push_str(value);
                rest = &tail[used..];
            }
            None => {
                out.push_str("{{");
                rest = &tail[2..];
            }
        }
    }
    out.push_str(rest);
    out
}

pub(crate) fn render_rules(notebook: &Path, settings: &LeadSettings, cli: &str) -> String {
    fill_placeholders(
        RULES_TEMPLATE,
        &[
            ("CCEM", cli),
            ("NOTEBOOK", &notebook.display().to_string()),
            ("ROLES", &roles_section(settings)),
            ("PROJECTS", &projects_section(&settings.projects, cli)),
        ],
    )
}

/// Writes the rules as each provider's instruction file. A same-named file
/// CCEM did not write is renamed aside first, never overwritten.
fn write_rules_at(dir: &Path, content: &str) -> Result<(), String> {
    fs::create_dir_all(dir)
        .map_err(|error| format!("Failed to create {}: {error}", dir.display()))?;
    for name in RULE_FILES {
        let path = dir.join(name);
        match fs::read(&path) {
            Ok(existing) if existing == content.as_bytes() => continue,
            Ok(existing) if !existing.starts_with(RULES_MARKER.as_bytes()) => {
                let stem = name.trim_end_matches(".md");
                let backup = dir.join(format!(
                    "{stem}.before-ccem-{}.md",
                    Utc::now().format("%Y%m%d-%H%M%S")
                ));
                fs::rename(&path, &backup)
                    .map_err(|error| format!("Failed to keep {}: {error}", path.display()))?;
            }
            Ok(_) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(format!("Failed to read {}: {error}", path.display())),
        }
        fs::write(&path, content)
            .map_err(|error| format!("Failed to write {}: {error}", path.display()))?;
    }
    Ok(())
}

// ---------------------------------------------------------------- overview

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    pub runtime_id: String,
    pub link: String,
    pub provider: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub env_name: String,
    pub status: String,
    pub is_active: bool,
    pub title: Option<String>,
    pub project_dir: String,
    pub updated_at: DateTime<Utc>,
}

impl From<&NativeSessionSummary> for SessionView {
    fn from(summary: &NativeSessionSummary) -> Self {
        let title = summary
            .display_title
            .as_deref()
            .or(summary.initial_user_prompt.as_deref())
            .map(|title| truncate_chars(&one_line(title), 80))
            .filter(|title| !title.is_empty());
        Self {
            runtime_id: summary.runtime_id.clone(),
            link: build_runtime_link(summary),
            provider: summary.provider.as_str().to_string(),
            model: summary.model.clone(),
            effort: summary.effort.clone(),
            env_name: summary.env_name.clone(),
            status: summary.status.clone(),
            is_active: summary.is_active,
            title,
            project_dir: summary.project_dir.clone(),
            updated_at: summary.updated_at,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AskView {
    #[serde(flatten)]
    pub ask: LeadAsk,
    pub source: Option<SessionView>,
    pub from_lead: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LeadView {
    pub id: String,
    pub name: String,
    pub avatar: String,
    pub notebook_dir: String,
    pub settings: LeadSettings,
    pub lead: Option<SessionView>,
    /// Open asks on this lead's row, newest first.
    pub asks: Vec<AskView>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LeadOverview {
    /// In the order the user added them; the first is never missing.
    pub leads: Vec<LeadView>,
}

fn build_overview(state: &LeadState, sessions: &[NativeSessionSummary]) -> LeadOverview {
    let view_of = |id: &str| {
        sessions
            .iter()
            .find(|session| session.runtime_id == id)
            .map(SessionView::from)
    };
    // An ask whose lead is gone shows with the first lead.
    let first = state.leads.first().map_or("", |lead| lead.id.as_str());
    let owner = |ask: &LeadAsk| match state.find(&ask.lead_id) {
        Some(lead) => lead.id.as_str(),
        None => first,
    };
    let leads = state
        .leads
        .iter()
        .map(|lead| LeadView {
            id: lead.id.clone(),
            name: lead.name.clone(),
            avatar: lead.avatar.clone(),
            notebook_dir: lead.dir.clone(),
            settings: lead.settings.clone(),
            lead: lead.current.as_deref().and_then(view_of),
            asks: state
                .asks
                .iter()
                .rev()
                .filter(|ask| ask.status == AskStatus::Open && owner(ask) == lead.id)
                .map(|ask| AskView {
                    ask: ask.clone(),
                    source: view_of(&ask.runtime_id),
                    from_lead: state.is_lead(&ask.runtime_id),
                })
                .collect(),
        })
        .collect();
    LeadOverview { leads }
}

/// Only the sessions shown (and, for a handover, the ones reporting to a
/// lead) get titles and first prompts: that costs event I/O.
fn relevant_sessions(
    native: &NativeRuntimeManager,
    state: &LeadState,
    with_reporting: bool,
) -> Vec<NativeSessionSummary> {
    let mut sessions: Vec<NativeSessionSummary> = native
        .list_sessions()
        .into_iter()
        .filter(|session| {
            state.is_lead(&session.runtime_id)
                || (with_reporting
                    && session.report_to.as_deref().is_some_and(|t| state.is_lead(t)))
                || state.asks.iter().any(|ask| {
                    ask.status == AskStatus::Open && ask.runtime_id == session.runtime_id
                })
        })
        .collect();
    crate::title_overrides::TitleOverrides::load().apply_native_session_titles(&mut sessions);
    native.enrich_initial_user_prompts(&mut sessions);
    sessions
}

pub(crate) fn overview(native: &NativeRuntimeManager) -> Result<LeadOverview, String> {
    let state = read_state()?;
    let sessions = relevant_sessions(native, &state, false);
    Ok(build_overview(&state, &sessions))
}

// ------------------------------------------------------------ start / swap

fn session_label(session: &NativeSessionSummary) -> String {
    let provider = match session.provider {
        NativeProvider::Claude => "Claude",
        NativeProvider::Codex => "Codex",
        NativeProvider::Agy => "Antigravity",
    };
    let detail = match session.provider {
        NativeProvider::Claude => Some(session.env_name.clone()),
        _ => session.model.clone(),
    };
    [Some(provider.to_string()), detail, session.effort.clone()]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" / ")
}

fn handover_text(
    previous: &str,
    previous_session: Option<&NativeSessionSummary>,
    handed: &[&NativeSessionSummary],
    open_asks: &[&LeadAsk],
) -> String {
    let who = previous_session
        .map(|session| format!("{}，{previous}", session_label(session)))
        .unwrap_or_else(|| previous.to_string());
    let mut text = format!("[CCEM 交接] 你接替上一任主理人（{who}）。");
    if handed.is_empty() {
        text.push_str("\n它名下没有在办会话。");
    } else {
        text.push_str(&format!(
            "\nCCEM 已把它名下 {} 个会话的回执改投给你：",
            handed.len()
        ));
        for session in handed {
            let view = SessionView::from(*session);
            text.push_str(&format!(
                "\n- {}｜{}｜{}｜{}｜{}",
                view.title.as_deref().unwrap_or("（无标题）"),
                session.runtime_id,
                session_label(session),
                session.status,
                session.project_dir,
            ));
        }
    }
    if !open_asks.is_empty() {
        text.push_str("\n上一任发出、用户还没回的“找用户”（已标为已转交，仍需要就重新发）：");
        for ask in open_asks {
            text.push_str(&format!("\n- {}", ask.title));
            if !ask.body.is_empty() {
                text.push_str(&format!("：{}", truncate_chars(&one_line(&ask.body), 200)));
            }
        }
    }
    text.push_str("\n先读本，再用 status 逐个核对这些会话，然后向用户报到。");
    text
}

fn compose_initial_prompt(handover: Option<&str>, user_prompt: Option<&str>) -> String {
    match (handover, user_prompt) {
        (None, None) => BOOT_PROMPT.to_string(),
        (None, Some(prompt)) => prompt.to_string(),
        (Some(handover), None) => handover.to_string(),
        (Some(handover), Some(prompt)) => format!("{handover}\n\n用户的话：{prompt}"),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartResult {
    pub runtime_id: String,
    pub link: String,
    /// Sessions whose receipts now go to the new lead.
    pub handed_over: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

/// guanjia's rule before any swap: the one being replaced stops first. Its
/// queued receipts are dropped (the new lead rechecks every handed-over
/// session with `status`) and a turn in flight is interrupted, as the
/// workspace stop button would. An idle lead is left as it is.
fn stand_down(app: &AppHandle, native: &Arc<NativeRuntimeManager>, runtime_id: &str) -> Vec<String> {
    let mut problems = Vec::new();
    if let Ok(queue) = native.input_queue_snapshot(runtime_id) {
        for item in queue
            .iter()
            .filter(|item| item.client_message_id.starts_with(REPORT_CLIENT_PREFIX))
        {
            if let Err(error) = native.cancel_pending_queued_input(runtime_id, &item.client_message_id) {
                problems.push(error);
            }
        }
    }
    let busy = native
        .get_session_summary(runtime_id)
        .ok()
        .flatten()
        .is_some_and(|session| {
            matches!(session.status.as_str(), "processing" | "initializing" | "waiting_permission")
        });
    if busy {
        if let Err(error) = native.stop_session(app, runtime_id) {
            problems.push(error);
        }
    }
    problems
}

pub(crate) fn start(
    app: &AppHandle,
    control: &ExternalControlManager,
    native: &Arc<NativeRuntimeManager>,
    lead_id: &str,
    prompt: Option<String>,
) -> Result<StartResult, String> {
    let _start = START_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let state = read_state()?;
    let profile = state.find(lead_id).ok_or_else(|| not_found(lead_id))?;
    let dir = PathBuf::from(&profile.dir);
    let settings = profile.settings.normalized();
    settings.validate()?;
    write_rules_at(&dir, &render_rules(&dir, &settings, &cli_command()))?;

    let previous = profile.current.clone();
    let handover = previous.as_deref().map(|previous| {
        let sessions = relevant_sessions(native, &state, true);
        let handed: Vec<&NativeSessionSummary> = sessions
            .iter()
            .filter(|session| session.report_to.as_deref() == Some(previous))
            .collect();
        let open_asks: Vec<&LeadAsk> = state
            .asks
            .iter()
            .filter(|ask| ask.runtime_id == previous && ask.status == AskStatus::Open)
            .collect();
        let previous_session = sessions.iter().find(|s| s.runtime_id == previous);
        handover_text(previous, previous_session, &handed, &open_asks)
    });
    let prompt = prompt
        .map(|prompt| prompt.trim().to_string())
        .filter(|prompt| !prompt.is_empty());
    let choice = &settings.lead;
    let mut params = json!({
        "provider": choice.provider,
        "cwd": dir.display().to_string(),
        "prompt": compose_initial_prompt(handover.as_deref(), prompt.as_deref()),
        "permissionMode": "yolo",
    });
    if let Some(model) = choice.model.as_deref() {
        params["model"] = json!(model);
    }
    if let Some(effort) = choice.effort.as_deref() {
        params["effort"] = json!(effort);
    }
    if let Some(env) = choice.env_name.as_deref() {
        params["envName"] = json!(env);
    }
    let created = control.create_session_value(app.clone(), params)?;
    let runtime_id = created["runtimeId"]
        .as_str()
        .ok_or("LEAD_START_FAILED: the new session has no runtime id")?
        .to_string();
    let link = created["link"].as_str().unwrap_or_default().to_string();

    // The new lead exists from here on: record it even if the handover fails.
    let (handed_over, warning) = match previous.as_deref() {
        Some(previous) => {
            let (moved, mut problems) = match native.repoint_report_to(previous, &runtime_id) {
                Ok(moved) => (moved.len(), Vec::new()),
                Err(error) => (0, vec![format!("在办会话没能改投给新主理人：{error}")]),
            };
            problems.extend(
                stand_down(app, native, previous)
                    .into_iter()
                    .map(|error| format!("上一任主理人没能停手：{error}")),
            );
            (moved, (!problems.is_empty()).then(|| problems.join("；")))
        }
        None => (0, None),
    };
    update_state(|state| {
        let profile = state.find_mut(lead_id)?;
        let retiring = profile.current.take().filter(|id| id != &runtime_id);
        if let Some(previous) = &retiring {
            profile.retired.retain(|id| id != previous);
            profile.retired.push(previous.clone());
        }
        profile.current = Some(runtime_id.clone());
        if let Some(previous) = retiring {
            let now = Utc::now();
            for ask in state
                .asks
                .iter_mut()
                .filter(|ask| ask.runtime_id == previous && ask.status == AskStatus::Open)
            {
                ask.status = AskStatus::Transferred;
                ask.closed_at = Some(now);
            }
        }
        Ok(())
    })?;
    if let Some(previous) = previous.as_deref() {
        crate::team::repoint_lead(app, native, previous, &runtime_id);
    }
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(StartResult {
        runtime_id,
        link,
        handed_over,
        warning,
    })
}

// ---------------------------------------------------------------- settings

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveSettingsResult {
    /// The live lead was told about new worker defaults.
    pub notified: bool,
}

pub(crate) fn save_settings(
    app: &AppHandle,
    native: &Arc<NativeRuntimeManager>,
    mutations: &EnvironmentMutationCoordinator,
    lead_id: &str,
    settings: LeadSettings,
) -> Result<SaveSettingsResult, String> {
    let settings = settings.normalized();
    settings.validate()?;
    let (previous, current, dir) = update_state(|state| {
        let lead = state.find_mut(lead_id)?;
        let previous = std::mem::replace(&mut lead.settings, settings.clone());
        Ok((previous, lead.current.clone(), PathBuf::from(&lead.dir)))
    })?;
    if dir.exists() {
        write_rules_at(&dir, &render_rules(&dir, &settings, &cli_command()))?;
    }
    let mut notified = false;
    // A running session does not reread its rules file: tell it, once per save.
    if let (Some(lead), Some(text)) = (current, settings.change_note(&previous)) {
        if native.ensure_report_target(&lead).is_ok() {
            let client_message_id = format!("lead-settings:{}", Utc::now().timestamp_millis());
            let _mutation = mutations.lock()?;
            native.send_user_message(app, &lead, &text, None, None, None, Some(&client_message_id))?;
            notified = true;
        }
    }
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(SaveSettingsResult { notified })
}

// ---------------------------------------------------------------- commands

fn blocking_error(error: tauri::Error) -> String {
    format!("Lead task failed: {error}")
}

#[tauri::command]
pub async fn lead_overview(
    native: State<'_, Arc<NativeRuntimeManager>>,
) -> Result<LeadOverview, String> {
    let native = Arc::clone(native.inner());
    tauri::async_runtime::spawn_blocking(move || overview(&native))
        .await
        .map_err(blocking_error)?
}

/// Returns the new lead's id.
#[tauri::command]
pub async fn lead_create(app: AppHandle, name: Option<String>, avatar: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        create_lead(&app, name.as_deref().unwrap_or_default(), &avatar)
    })
    .await
    .map_err(blocking_error)?
}

/// Renames a lead or changes its avatar; a missing field stays as it is.
#[tauri::command]
pub async fn lead_update(
    app: AppHandle,
    lead_id: String,
    name: Option<String>,
    avatar: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || update_lead(&app, &lead_id, name, avatar))
        .await
        .map_err(blocking_error)?
}

/// The Codex models a worker role can pick; empty when Codex has no list.
#[tauri::command]
pub async fn lead_codex_models() -> Result<Vec<codex_catalog::CodexModel>, String> {
    tauri::async_runtime::spawn_blocking(codex_catalog::codex_models)
        .await
        .map_err(blocking_error)
}

#[tauri::command]
pub async fn lead_remove(app: AppHandle, lead_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || remove_lead(&app, &lead_id))
        .await
        .map_err(blocking_error)?
}

#[tauri::command]
pub async fn lead_start(
    app: AppHandle,
    native: State<'_, Arc<NativeRuntimeManager>>,
    control: State<'_, Arc<ExternalControlManager>>,
    lead_id: String,
    prompt: Option<String>,
) -> Result<StartResult, String> {
    let native = Arc::clone(native.inner());
    let control = Arc::clone(control.inner());
    tauri::async_runtime::spawn_blocking(move || start(&app, &control, &native, &lead_id, prompt))
        .await
        .map_err(blocking_error)?
}

#[tauri::command]
pub async fn lead_save_settings(
    app: AppHandle,
    native: State<'_, Arc<NativeRuntimeManager>>,
    mutations: State<'_, Arc<EnvironmentMutationCoordinator>>,
    lead_id: String,
    settings: LeadSettings,
) -> Result<SaveSettingsResult, String> {
    let native = Arc::clone(native.inner());
    let mutations = Arc::clone(mutations.inner());
    tauri::async_runtime::spawn_blocking(move || {
        save_settings(&app, &native, &mutations, &lead_id, settings)
    })
    .await
    .map_err(blocking_error)?
}

#[tauri::command]
pub async fn lead_answer_ask(
    app: AppHandle,
    native: State<'_, Arc<NativeRuntimeManager>>,
    mutations: State<'_, Arc<EnvironmentMutationCoordinator>>,
    id: String,
    text: String,
) -> Result<(), String> {
    let native = Arc::clone(native.inner());
    let mutations = Arc::clone(mutations.inner());
    tauri::async_runtime::spawn_blocking(move || answer_ask(&app, &native, &mutations, &id, &text))
        .await
        .map_err(blocking_error)?
}

#[tauri::command]
pub async fn lead_dismiss_ask(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || dismiss_ask(&app, &id))
        .await
        .map_err(blocking_error)?
}

#[cfg(test)]
#[path = "lead_tests.rs"]
mod tests;
