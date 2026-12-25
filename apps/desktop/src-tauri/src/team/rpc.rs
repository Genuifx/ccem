//! `ccem.team.*`: what `ccem desktop team` and `ccem desktop swarm` call.
//! The caller names itself by runtime id, as with `ccem.lead.ask`.

use super::engine::{self, to_json};
use super::text;
use super::*;
use serde_json::{json, Value};

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Params {
    runtime_id: String,
    team_id: Option<String>,
    name: String,
    provider: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    env_name: Option<String>,
    cwd: Option<String>,
    permission_mode: Option<String>,
    prompt: String,
    concurrency: Option<usize>,
    tasks: Vec<NewTask>,
    task_id: Option<String>,
    owner: Option<String>,
    note: Option<String>,
    to: String,
    text: String,
    retry_failed: bool,
}

impl Params {
    fn choice(&self) -> AgentChoice {
        AgentChoice {
            provider: self.provider.clone().unwrap_or_default(),
            model: self.model.clone(),
            effort: self.effort.clone(),
            env_name: self.env_name.clone(),
        }
    }

    /// Members run where and as their lead does, unless told otherwise.
    fn setup(&self, lead: &NativeSessionSummary) -> Result<WorkerSetup, String> {
        let concurrency = self.concurrency.unwrap_or(DEFAULT_CONCURRENCY);
        if !(1..=MAX_CONCURRENCY).contains(&concurrency) {
            return Err(format!("TEAM_INVALID: concurrency must be 1 to {MAX_CONCURRENCY}"));
        }
        let given = |value: &Option<String>| {
            value.as_deref().map(str::trim).filter(|value| !value.is_empty()).map(str::to_string)
        };
        Ok(WorkerSetup {
            choice: engine::inherit_choice(self.choice(), lead)?,
            cwd: given(&self.cwd).unwrap_or_else(|| lead.project_dir.clone()),
            perm_mode: given(&self.permission_mode).unwrap_or_else(|| {
                lead.runtime_perm_mode.clone().unwrap_or_else(|| lead.perm_mode.clone())
            }),
            concurrency,
        })
    }

    fn task_id(&self) -> Result<&str, String> {
        self.task_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .ok_or_else(|| "TEAM_INVALID: a task id is required".into())
    }

    fn team(&self) -> Option<&str> {
        self.team_id.as_deref()
    }
}

/// Runs `apply` on the caller's team under the state lock.
fn with_team<T>(params: &Params, apply: impl FnOnce(&mut Team, &Role) -> Result<T, String>) -> Result<(Team, T), String> {
    update_state(|state| {
        let (team, role) = state.resolve(&params.runtime_id, params.team(), false)?;
        let id = team.id.clone();
        let team = state.find_mut(&id)?;
        if team.status == TeamStatus::Closed {
            return Err(format!("TEAM_CLOSED: {id} was closed"));
        }
        let value = apply(team, &role)?;
        Ok((team.clone(), value))
    })
}

fn lead_only(role: &Role) -> Result<(), String> {
    match role {
        Role::Lead => Ok(()),
        _ => Err("TEAM_FORBIDDEN: only the lead can do this".into()),
    }
}

fn team_only(team: &Team) -> Result<(), String> {
    match team.mode {
        TeamMode::Team => Ok(()),
        TeamMode::Swarm => Err("TEAM_IS_A_SWARM: swarm tasks are started and settled by CCEM".into()),
    }
}

/// A member or worker leading its own team could multiply without end.
fn check_can_lead(state: &TeamState, runtime_id: &str) -> Result<(), String> {
    let nested = state.teams.iter().any(|team| {
        matches!(team.status, TeamStatus::Active | TeamStatus::Paused)
            && team.role_of(runtime_id).is_some_and(|role| role != Role::Lead)
    });
    if nested {
        return Err("TEAM_NESTED: a team member cannot start a team or swarm; ask your lead".into());
    }
    Ok(())
}

fn check_name(name: &str) -> Result<String, String> {
    let name = one_line(name);
    if name.is_empty() || name.chars().count() > MAX_NAME_CHARS {
        return Err(format!("TEAM_INVALID: the team needs a name of at most {MAX_NAME_CHARS} characters"));
    }
    Ok(name)
}

fn view(native: &NativeRuntimeManager, team: &Team) -> Result<Value, String> {
    view_teams(native, &[team])
        .first()
        .map(to_json)
        .unwrap_or_else(|| Err("TEAM_NOT_FOUND".into()))
}

pub(crate) fn handle_rpc(
    app: &AppHandle,
    native: &Arc<NativeRuntimeManager>,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let mut params: Params =
        serde_json::from_value(params).map_err(|error| format!("Invalid params: {error}"))?;
    params.runtime_id = params.runtime_id.trim().to_string();
    if params.runtime_id.is_empty() {
        return Err("TEAM_CALLER_MISSING: a CCEM runtime id is required".into());
    }
    match method {
        "ccem.team.create" => create(app, native, &params, TeamMode::Team),
        "ccem.team.swarm" => create(app, native, &params, TeamMode::Swarm),
        "ccem.team.addMember" => add_member(app, native, &params),
        "ccem.team.show" => show(native, &params),
        "ccem.team.addTasks" => {
            let tasks = std::mem::take(&mut params.tasks);
            let (team, ids) = with_team(&params, |team, _| {
                team_only(team)?;
                team.add_tasks(tasks)
            })?;
            engine::changed(app);
            Ok(json!({ "teamId": team.id, "taskIds": ids }))
        }
        "ccem.team.claim" => {
            let (team, ()) = with_team(&params, |team, role| {
                team_only(team)?;
                match role {
                    Role::Lead => team.claim(params.task_id()?, LEAD_NAME),
                    Role::Member(name) => team.claim(params.task_id()?, name),
                    Role::Worker(_) => Err("TEAM_FORBIDDEN".into()),
                }
            })?;
            engine::changed(app);
            to_json(team.task(params.task_id()?)?)
        }
        "ccem.team.done" | "ccem.team.fail" => {
            let done = method == "ccem.team.done";
            let (team, (ready, actor)) = with_team(&params, |team, role| {
                team_only(team)?;
                let ready = team.finish(params.task_id()?, role, done, params.note.as_deref())?;
                let actor = match role {
                    Role::Member(name) => name.clone(),
                    _ => LEAD_NAME.to_string(),
                };
                Ok((ready, actor))
            })?;
            engine::announce_ready(app, native, &team, &ready, &actor);
            engine::changed(app);
            Ok(json!({
                "task": to_json(team.task(params.task_id()?)?)?,
                "nowReady": ready.iter().map(|task| json!({ "id": task.id, "title": task.title, "owner": task.owner })).collect::<Vec<_>>(),
            }))
        }
        "ccem.team.reopen" => {
            let (team, ()) = with_team(&params, |team, role| {
                team_only(team)?;
                lead_only(role)?;
                team.reopen(params.task_id()?, params.owner.as_deref())
            })?;
            engine::changed(app);
            to_json(team.task(params.task_id()?)?)
        }
        "ccem.team.send" => {
            let state = read_state()?;
            let (team, role) = state.resolve(&params.runtime_id, params.team(), false)?;
            team_only(team)?;
            let from = match &role {
                Role::Lead => LEAD_NAME,
                Role::Member(name) => name.as_str(),
                Role::Worker(_) => return Err("TEAM_FORBIDDEN".into()),
            };
            let reached = engine::send_message(app, native, team, from, params.to.trim(), &params.text)?;
            Ok(json!({ "delivered": reached }))
        }
        "ccem.team.resume" => {
            let (team, ()) = with_team(&params, |_, role| lead_only(role)).or_else(|error| {
                // A finished swarm is not open, but its failures can be retried.
                let state = read_state()?;
                let (team, role) = state.resolve(&params.runtime_id, params.team(), true)?;
                if team.status != TeamStatus::Finished {
                    return Err(error);
                }
                lead_only(&role)?;
                Ok((team.clone(), ()))
            })?;
            let waiting = engine::resume(app, &team.id, params.retry_failed)?;
            Ok(json!({ "teamId": team.id, "waiting": waiting }))
        }
        "ccem.team.close" => {
            let state = read_state()?;
            let (team, role) = state.resolve(&params.runtime_id, params.team(), false)?;
            lead_only(&role)?;
            engine::close(app, native, &team.id)?;
            Ok(json!({ "teamId": team.id, "status": "closed" }))
        }
        _ => Err(format!("Unknown method: {method}")),
    }
}

fn create(app: &AppHandle, native: &Arc<NativeRuntimeManager>, params: &Params, mode: TeamMode) -> Result<Value, String> {
    let name = check_name(&params.name)?;
    let lead = engine::lead_session(native, &params.runtime_id)?;
    let swarm = mode == TeamMode::Swarm;
    let mut team = Team {
        id: engine::new_team_id(if swarm { "swarm" } else { "team" }),
        name,
        mode,
        lead: SessionRef::from(&lead),
        worker: if swarm { Some(params.setup(&lead)?) } else { None },
        created_at: Utc::now(),
        ..Team::default()
    };
    if swarm && params.tasks.iter().any(|task| task.owner.is_some()) {
        return Err("TEAM_TASKS_INVALID: swarm tasks have no owner; CCEM starts a worker for each".into());
    }
    if swarm || !params.tasks.is_empty() {
        team.add_tasks(params.tasks.clone())?;
    }
    update_state(|state| {
        check_can_lead(state, &params.runtime_id)?;
        state.teams.push(team.clone());
        Ok(())
    })?;
    engine::changed(app);
    if swarm {
        engine::pump(app, &team.id);
    }
    Ok(json!({ "teamId": team.id, "taskIds": team.tasks.iter().map(|task| &task.id).collect::<Vec<_>>() }))
}

fn add_member(app: &AppHandle, native: &Arc<NativeRuntimeManager>, params: &Params) -> Result<Value, String> {
    let name = params.name.trim().to_string();
    if !valid_name(&name) || name == LEAD_NAME || name == "all" {
        return Err("TEAM_INVALID: a member name is letters, digits, '-' or '_', and not 'lead' or 'all'".into());
    }
    let prompt = params.prompt.trim();
    if prompt.is_empty() || prompt.chars().count() > MAX_PROMPT_CHARS {
        return Err(format!("TEAM_INVALID: the member needs a prompt of 1 to {MAX_PROMPT_CHARS} characters"));
    }
    let lead = engine::lead_session(native, &params.runtime_id)?;
    let setup = params.setup(&lead)?;
    // Take the name first: the member may look at the board before we return.
    let (team, ()) = with_team(params, |team, role| {
        team_only(team)?;
        lead_only(role)?;
        if team.members.iter().any(|member| member.name == name) {
            return Err(format!("TEAM_MEMBER_EXISTS: {} already has a member '{name}'", team.id));
        }
        if team.members.len() >= MAX_MEMBERS {
            return Err(format!("TEAM_FULL: at most {MAX_MEMBERS} members; use a swarm for many small tasks"));
        }
        team.members.push(Member { name: name.clone(), session: SessionRef::default() });
        Ok(())
    })?;
    let started = engine::start_session(
        app,
        &team.lead.runtime_id,
        &setup,
        &text::member_prompt(&team, &name, prompt),
        &team.member_title(&name),
    );
    let session = update_state(|state| {
        let team = state.find_mut(&team.id)?;
        match started {
            Ok(session) => {
                if let Some(member) = team.members.iter_mut().find(|member| member.name == name) {
                    member.session = session.clone();
                }
                Ok(Ok(session))
            }
            Err(error) => {
                team.members.retain(|member| member.name != name);
                Ok(Err(error))
            }
        }
    })??;
    engine::session_identified(app, &session.runtime_id);
    engine::changed(app);
    Ok(json!({ "teamId": team.id, "name": name, "runtimeId": session.runtime_id, "link": session.link }))
}

fn show(native: &NativeRuntimeManager, params: &Params) -> Result<Value, String> {
    let state = read_state()?;
    let (team, _) = state.resolve(&params.runtime_id, params.team(), true)?;
    if params.task_id.is_some() {
        return to_json(team.task(params.task_id()?)?);
    }
    // The board: enough to act on. One task in full is `--task <id>`.
    let mut team = team.clone();
    for task in &mut team.tasks {
        task.prompt = clip(&task.prompt, 200);
        task.result = task.result.take().map(|result| clip(&result, 300));
    }
    view(native, &team)
}
