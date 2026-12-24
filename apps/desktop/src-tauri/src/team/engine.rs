//! The side effects: starting and stopping sessions, delivering messages.

use super::text;
use super::*;
use crate::external_control::ExternalControlManager;
use crate::native_runtime::NativeProvider;
use serde_json::{json, Value};
use tauri::{Emitter, Manager};

/// Held while a worker is started and recorded, and while a receipt is
/// matched to its task: a worker may settle before its id is written down.
static LAUNCH_LOCK: Mutex<()> = Mutex::new(());

fn launch_guard() -> std::sync::MutexGuard<'static, ()> {
    LAUNCH_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(super) fn changed(app: &AppHandle) {
    let _ = app.emit(CHANGED_EVENT, ());
}

fn native_of(app: &AppHandle) -> Result<Arc<NativeRuntimeManager>, String> {
    app.try_state::<Arc<NativeRuntimeManager>>()
        .map(|state| Arc::clone(state.inner()))
        .ok_or_else(|| "Native runtime is unavailable".to_string())
}

pub(super) fn new_team_id(prefix: &str) -> String {
    let mut bytes = [0u8; 4];
    rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut bytes);
    format!("{prefix}-{}", hex::encode(bytes))
}

/// The session a team starts from. It has to accept queued prompts, or no
/// receipt could ever reach it.
pub(super) fn lead_session(native: &NativeRuntimeManager, runtime_id: &str) -> Result<NativeSessionSummary, String> {
    native.ensure_report_target(runtime_id)?;
    native
        .get_session_summary(runtime_id)?
        .ok_or_else(|| format!("TEAM_LEAD_NOT_FOUND: session {runtime_id} does not exist"))
}

/// A choice without a provider means "the same as the lead".
pub(super) fn inherit_choice(choice: AgentChoice, lead: &NativeSessionSummary) -> Result<AgentChoice, String> {
    let choice = if choice.provider.trim().is_empty() {
        let is_claude = lead.provider == NativeProvider::Claude;
        AgentChoice {
            provider: lead.provider.as_str().to_string(),
            model: choice.model.or_else(|| lead.model.clone()),
            effort: choice.effort.or_else(|| lead.effort.clone()),
            env_name: choice.env_name.or_else(|| is_claude.then(|| lead.env_name.clone())),
        }
    } else {
        choice
    }
    .normalized();
    choice.validate("member", true)?;
    Ok(choice)
}

/// Starts one member or worker reporting to the lead, titled for the sidebar.
pub(super) fn start_session(
    app: &AppHandle,
    lead: &str,
    setup: &WorkerSetup,
    prompt: &str,
    title: &str,
) -> Result<SessionRef, String> {
    let control = app
        .try_state::<Arc<ExternalControlManager>>()
        .map(|state| Arc::clone(state.inner()))
        .ok_or("Session control is unavailable")?;
    let mut params = json!({
        "provider": setup.choice.provider,
        "cwd": setup.cwd,
        "prompt": prompt,
        "permissionMode": setup.perm_mode,
        "reportTo": lead,
        "open": false,
    });
    for (key, value) in [
        ("model", &setup.choice.model),
        ("effort", &setup.choice.effort),
        ("envName", &setup.choice.env_name),
    ] {
        if let Some(value) = value {
            params[key] = json!(value);
        }
    }
    let created = control.create_session_value(app.clone(), params)?;
    let runtime_id = created["runtimeId"].as_str().ok_or("The new session has no runtime id")?;
    let summary = native_of(app)?
        .get_session_summary(runtime_id)?
        .ok_or("The new session is gone")?;
    let session = SessionRef::from(&summary);
    name_session(&session, title);
    Ok(session)
}

fn name_session(session: &SessionRef, title: &str) {
    if let Err(error) = crate::title_overrides::set_runtime_title(
        &session.provider,
        &session.runtime_id,
        session.provider_session_id.as_deref(),
        title,
    ) {
        eprintln!("Team session {} keeps its default title: {error}", session.runtime_id);
    }
}

/// A session gets its provider id a moment after it starts. From then on its
/// title and its sidebar row go by that id, and only that id outlives the
/// runtime, so the team takes it over at once.
pub(crate) fn session_identified(app: &AppHandle, runtime_id: &str) {
    let Ok(native) = native_of(app) else {
        return;
    };
    if refresh_session(&native, runtime_id) {
        changed(app);
    }
}

// ------------------------------------------------------------------ swarm

/// Starts workers until the limit is reached or nothing is ready. Returns at
/// once; starting a session takes a moment each.
pub(super) fn pump(app: &AppHandle, team_id: &str) {
    let app = app.clone();
    let team_id = team_id.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        while start_next(&app, &team_id) {}
    });
}

fn start_next(app: &AppHandle, team_id: &str) -> bool {
    let turn = {
        let _launch = launch_guard();
        let reserved = update_state(|state| {
            let team = state.find_mut(team_id)?;
            Ok(team.reserve_next().map(|task| (team.clone(), task)))
        });
        let (team, task) = match reserved {
            Ok(Some(reserved)) => reserved,
            Ok(None) => return false,
            Err(error) => {
                eprintln!("Swarm {team_id} could not queue its next task: {error}");
                return false;
            }
        };
        let Some(setup) = team.worker.as_ref() else {
            return false;
        };
        let started = start_session(
            app,
            &team.lead.runtime_id,
            setup,
            &text::worker_prompt(&team, &task),
            &task.worker_title(),
        );
        let mut recorded_session = None;
        let recorded = update_state(|state| {
            let team = state.find_mut(team_id)?;
            match started {
                Ok(session) => {
                    let task = team.task_mut(&task.id)?;
                    task.session = Some(session.clone());
                    recorded_session = Some(session.runtime_id.clone());
                    // Closed while it was starting: stop it again.
                    let orphan = task.status != TaskStatus::Running;
                    if orphan {
                        team.closing.push(session.runtime_id.clone());
                    }
                    Ok((SwarmTurn::Continue, orphan.then_some(session.runtime_id)))
                }
                Err(error) => Ok((team.settle(&task.id, false, &format!("没能开工：{error}")), None)),
            }
        });
        // Its provider id may have come before the team knew the session.
        if let Some(runtime_id) = recorded_session {
            session_identified(app, &runtime_id);
        }
        match recorded {
            Ok((turn, orphan)) => {
                if let (Some(runtime_id), Ok(native)) = (orphan, native_of(app)) {
                    stop_sessions(app, &native, &[runtime_id]);
                }
                turn
            }
            Err(error) => {
                eprintln!("Swarm {team_id} lost track of task {}: {error}", task.id);
                return false;
            }
        }
    };
    changed(app);
    after_turn(app, team_id, turn);
    turn == SwarmTurn::Continue
}

fn after_turn(app: &AppHandle, team_id: &str, turn: SwarmTurn) {
    if turn == SwarmTurn::Continue {
        return;
    }
    if let Err(error) = send_summary(app, team_id) {
        eprintln!("Swarm {team_id} summary was not delivered: {error}");
        let _ = update_state(|state| {
            state.find_mut(team_id)?.note = Some(format!("汇总没送到队长：{error}"));
            Ok(())
        });
        changed(app);
    }
}

fn send_summary(app: &AppHandle, team_id: &str) -> Result<(), String> {
    let state = read_state()?;
    let team = state
        .teams
        .iter()
        .find(|team| team.id == team_id)
        .ok_or("the swarm no longer exists")?;
    let (text, line) = text::summary(team);
    let attempts: u32 = team.tasks.iter().map(|task| task.attempts).sum();
    native_of(app)?.deliver_agent_note(
        app,
        &team.lead.runtime_id,
        &text,
        &line,
        &format!("{team_id}:{attempts}"),
        true,
    )
}

/// Report-back asks here first. True: the receipt belongs to a swarm (its lead
/// gets one summary instead) or to a session being closed, so it is not sent.
pub(crate) fn intercept_report(
    app: &AppHandle,
    source: &str,
    outcome: &str,
    reason: &str,
    reply: &str,
) -> bool {
    // An approval request does not end the task; only the user can answer it.
    if outcome == "needs_approval" {
        if read_state().is_ok_and(|state| state.teams.iter().any(|team| team.title_of(source).is_some())) {
            changed(app);
        }
        return false;
    }
    let settled = {
        let _launch = launch_guard();
        // Most receipts have nothing to do with teams: leave the file alone.
        let involved = read_state().is_ok_and(|state| {
            state.teams.iter().any(|team| {
                team.closing.iter().any(|id| id == source)
                    || matches!(team.role_of(source), Some(Role::Worker(_)))
            })
        });
        if !involved {
            return false;
        }
        update_state(|state| Ok(settle_report(state, source, outcome, reason, reply)))
    };
    let (team_id, turn) = match settled {
        Ok(Some(settled)) => settled,
        Ok(None) => return false,
        Err(error) => {
            eprintln!("Receipt from {source} was not matched to its team: {error}");
            return false;
        }
    };
    if let Ok(native) = native_of(app) {
        refresh_session(&native, source);
        release_when_idle(native, source.to_string());
    }
    changed(app);
    if let Some(turn) = turn {
        after_turn(app, &team_id, turn);
        if turn == SwarmTurn::Continue {
            pump(app, &team_id);
        }
    }
    true
}

/// The turn has ended, but its session may take a moment to turn idle.
fn release_when_idle(native: Arc<NativeRuntimeManager>, runtime_id: String) {
    tauri::async_runtime::spawn(async move {
        for _ in 0..10 {
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            let (native, id) = (Arc::clone(&native), runtime_id.clone());
            match tauri::async_runtime::spawn_blocking(move || native.release_idle_helper(&id)).await {
                Ok(Ok(false)) => {}
                Ok(Ok(true)) => return,
                Ok(Err(error)) => return eprintln!("Worker {runtime_id} keeps running idle: {error}"),
                Err(_) => return,
            }
        }
    });
}

/// `None`: an ordinary receipt. The inner turn is absent for a closed session.
pub(super) fn settle_report(
    state: &mut TeamState,
    source: &str,
    outcome: &str,
    reason: &str,
    reply: &str,
) -> Option<(String, Option<SwarmTurn>)> {
    for team in &mut state.teams {
        if let Some(index) = team.closing.iter().position(|id| id == source) {
            team.closing.remove(index);
            return Some((team.id.clone(), None));
        }
        let Some(Role::Worker(task_id)) = team.role_of(source) else {
            continue;
        };
        // Later turns of a worker are follow-ups its lead asked for directly.
        if team.status_of(&task_id) != Some(TaskStatus::Running) {
            return None;
        }
        let done = outcome == "completed";
        let result = match (done, reason.trim()) {
            (true, _) => reply.to_string(),
            (false, "") => format!("本轮{}\n{reply}", if outcome == "interrupted" { "被中断" } else { "失败" }),
            (false, reason) => format!("{reason}\n{reply}"),
        };
        let turn = team.settle(&task_id, done, &result);
        return Some((team.id.clone(), Some(turn)));
    }
    None
}

/// Brings a member's or worker's record up to date. True if it had changed.
fn refresh_session(native: &NativeRuntimeManager, runtime_id: &str) -> bool {
    // Called for every session's turns: only a team's own touch the file.
    let involved = read_state().is_ok_and(|state| state.teams.iter().any(|team| team.title_of(runtime_id).is_some()));
    if !involved {
        return false;
    }
    let Ok(Some(summary)) = native.get_session_summary(runtime_id) else {
        return false;
    };
    let session = SessionRef::from(&summary);
    let title = update_state(|state| Ok(state.teams.iter_mut().find_map(|team| team.identify(&session))));
    match title {
        Ok(Some(title)) => {
            name_session(&session, &title);
            true
        }
        Ok(None) => false,
        Err(error) => {
            eprintln!("Team session {runtime_id} was not updated: {error}");
            false
        }
    }
}

pub(super) fn resume(app: &AppHandle, team_id: &str, retry_failed: bool) -> Result<usize, String> {
    let waiting = update_state(|state| state.find_mut(team_id)?.resume(retry_failed))?;
    changed(app);
    pump(app, team_id);
    Ok(waiting)
}

// --------------------------------------------------------------- messages

/// Delivers a teammate's message. Returns who it reached.
pub(super) fn send_message(
    app: &AppHandle,
    native: &Arc<NativeRuntimeManager>,
    team: &Team,
    from: &str,
    to: &str,
    body: &str,
) -> Result<Vec<String>, String> {
    let body = body.trim();
    if body.is_empty() || body.chars().count() > MAX_PROMPT_CHARS {
        return Err(format!("TEAM_MESSAGE_INVALID: 1 to {MAX_PROMPT_CHARS} characters"));
    }
    let everyone = std::iter::once((LEAD_NAME, &team.lead))
        .chain(team.members.iter().map(|member| (member.name.as_str(), &member.session)));
    let targets: Vec<(&str, &SessionRef)> =
        everyone.filter(|(name, _)| *name != from && (to == "all" || *name == to)).collect();
    if targets.is_empty() {
        return Err(format!("TEAM_MEMBER_NOT_FOUND: nobody else called '{to}' in {}", team.id));
    }
    let (text, line) = text::message(team, from, body);
    let mut reached = Vec::new();
    let mut problems = Vec::new();
    for (name, session) in targets {
        match deliver(app, native, &session.runtime_id, &text, &line, from != LEAD_NAME) {
            Ok(()) => reached.push(name.to_string()),
            Err(error) => problems.push(format!("{name}: {error}")),
        }
    }
    if reached.is_empty() {
        return Err(format!("TEAM_MESSAGE_NOT_DELIVERED: {}", problems.join("; ")));
    }
    if !problems.is_empty() {
        eprintln!("Team {} message reached only some: {}", team.id, problems.join("; "));
        return Err(format!(
            "TEAM_MESSAGE_PARTIAL: delivered to {}; not to {}",
            reached.join(", "),
            problems.join("; ")
        ));
    }
    Ok(reached)
}

/// `unattended`: counts toward the loop guard, so two agents cannot keep each
/// other awake. The lead's own messages do not; its receipts already do.
fn deliver(
    app: &AppHandle,
    native: &Arc<NativeRuntimeManager>,
    runtime_id: &str,
    text: &str,
    line: &str,
    unattended: bool,
) -> Result<(), String> {
    let key = new_team_id("msg");
    native.deliver_agent_note(app, runtime_id, text, line, &key, unattended)?;
    if !unattended {
        native.resume_report_back(runtime_id);
    }
    Ok(())
}

/// Wakes the owners of tasks that just became ready.
pub(super) fn announce_ready(app: &AppHandle, native: &Arc<NativeRuntimeManager>, team: &Team, ready: &[Task], actor: &str) {
    for member in team.members.iter().filter(|member| member.name != actor) {
        let mine: Vec<&Task> =
            ready.iter().filter(|task| task.owner.as_deref() == Some(member.name.as_str())).collect();
        if mine.is_empty() {
            continue;
        }
        let (text, line) = text::unblocked(team, &mine);
        if let Err(error) = deliver(app, native, &member.session.runtime_id, &text, &line, true) {
            eprintln!("Team {}: {} was not told about ready tasks: {error}", team.id, member.name);
        }
    }
}

// ---------------------------------------------------------------- closing

pub(super) fn close(app: &AppHandle, native: &Arc<NativeRuntimeManager>, team_id: &str) -> Result<(), String> {
    let sessions = update_state(|state| {
        let team = state.find_mut(team_id)?;
        if team.status == TeamStatus::Closed {
            return Ok(Vec::new());
        }
        let sessions = team.close();
        // Only a busy session still owes a receipt.
        team.closing = sessions.iter().filter(|id| is_busy(native, id)).cloned().collect();
        Ok(sessions)
    })?;
    stop_sessions(app, native, &sessions);
    changed(app);
    Ok(())
}

fn is_busy(native: &NativeRuntimeManager, runtime_id: &str) -> bool {
    native.get_session_summary(runtime_id).ok().flatten().is_some_and(|session| {
        matches!(session.status.as_str(), "processing" | "initializing" | "waiting_permission")
    })
}

/// A busy session is interrupted and released when that turn's receipt comes
/// in (`intercept_report`); an idle one is released right away.
fn stop_sessions(app: &AppHandle, native: &Arc<NativeRuntimeManager>, sessions: &[String]) {
    for runtime_id in sessions {
        let result = if is_busy(native, runtime_id) {
            native.stop_session(app, runtime_id)
        } else {
            native.release_idle_helper(runtime_id).map(|_| ())
        };
        if let Err(error) = result {
            eprintln!("Team session {runtime_id} was not stopped cleanly: {error}");
        }
    }
}

pub(super) fn forget(app: &AppHandle, team_id: &str) -> Result<(), String> {
    update_state(|state| {
        let team = state.find_mut(team_id)?;
        if matches!(team.status, TeamStatus::Active | TeamStatus::Paused) {
            return Err(format!("TEAM_OPEN: close {team_id} first"));
        }
        state.teams.retain(|team| team.id != team_id);
        Ok(())
    })?;
    changed(app);
    Ok(())
}

// -------------------------------------------------------------- lifecycle

/// A lead (主理人) handover moves its teams along with its receipts.
pub(crate) fn repoint_lead(app: &AppHandle, native: &NativeRuntimeManager, from: &str, to: &str) {
    let Ok(Some(summary)) = native.get_session_summary(to) else {
        return;
    };
    let leads_any =
        read_state().is_ok_and(|state| state.teams.iter().any(|team| team.lead.runtime_id == from));
    if !leads_any {
        return;
    }
    let moved = update_state(|state| {
        for team in state.teams.iter_mut().filter(|team| team.lead.runtime_id == from) {
            team.lead = SessionRef::from(&summary);
        }
        Ok(())
    });
    match moved {
        Ok(()) => changed(app),
        Err(error) => eprintln!("Teams of {from} stay with it: {error}"),
    }
}

/// Runs once at startup, before any session can report.
pub(crate) fn reconcile_after_restart() {
    let needed = read_state().is_ok_and(|mut state| {
        state.teams.iter_mut().fold(false, |any, team| team.interrupt_for_restart() || any)
    });
    if !needed {
        return;
    }
    let result = update_state(|state| {
        for team in &mut state.teams {
            team.interrupt_for_restart();
        }
        Ok(())
    });
    if let Err(error) = result {
        eprintln!("Swarms from the last run were not paused: {error}");
    }
}

pub(super) fn to_json<T: Serialize>(value: &T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|error| error.to_string())
}
