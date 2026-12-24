//! Agent teams and swarms: any Claude or Antigravity session can lead other
//! sessions.
//!
//! - A **team** is a few named members with a shared task board who can write
//!   to each other. Each member's turn still wakes the lead with a receipt.
//! - A **swarm** is a batch of independent tasks. CCEM starts one worker per
//!   task, a few at a time, and wakes the lead once, when all have settled.
//!
//! CCEM records, queues, delivers and wakes. How to split the work, whom to
//! give it to and whether it is good enough stay the model's call.
//! Design: docs/architecture/desktop-backend.md

mod engine;
mod rpc;
mod text;

pub(crate) use engine::{intercept_report, reconcile_after_restart, repoint_lead, session_identified};
pub(crate) use rpc::handle_rpc;

use crate::external_control::build_runtime_link;
use crate::lead::AgentChoice;
use crate::native_runtime::{NativeRuntimeManager, NativeSessionSummary};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, State};

pub(crate) const CHANGED_EVENT: &str = "team-changed";
const MAX_TEAMS: usize = 50;
const MAX_MEMBERS: usize = 8;
const MAX_TASKS: usize = 200;
const MAX_NAME_CHARS: usize = 40;
const MAX_TITLE_CHARS: usize = 200;
const MAX_PROMPT_CHARS: usize = 20_000;
const MAX_RESULT_CHARS: usize = 4_000;
const DEFAULT_CONCURRENCY: usize = 4;
const MAX_CONCURRENCY: usize = 8;
/// The name every member uses to write to the lead.
const LEAD_NAME: &str = "lead";
/// So many workers failing in a row points at a shared cause (quota, login, a
/// bad prompt): the swarm pauses instead of spending the rest of the batch.
const FAILURE_BREAKER: usize = 3;

static STATE_LOCK: Mutex<()> = Mutex::new(());

// ------------------------------------------------------------------- state

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TeamMode {
    #[default]
    Team,
    Swarm,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TeamStatus {
    #[default]
    Active,
    /// Swarm only: no new workers until someone resumes it.
    Paused,
    /// Swarm only: every task settled.
    Finished,
    Closed,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    #[default]
    Pending,
    Running,
    Done,
    Failed,
    /// Cut off by a CCEM restart; resuming queues it again.
    Interrupted,
    /// A task it depends on did not succeed.
    Skipped,
    Cancelled,
}

impl TaskStatus {
    fn is_open(self) -> bool {
        matches!(self, Self::Pending | Self::Running)
    }
}

/// A CCEM session as a team remembers it: enough to find its sidebar row and
/// open it again after its runtime record is gone.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct SessionRef {
    pub runtime_id: String,
    pub provider: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_session_id: Option<String>,
    pub codex_isolated: bool,
    pub link: String,
}

impl From<&NativeSessionSummary> for SessionRef {
    fn from(summary: &NativeSessionSummary) -> Self {
        Self {
            runtime_id: summary.runtime_id.clone(),
            provider: summary.provider.as_str().to_string(),
            provider_session_id: summary.provider_session_id.clone(),
            codex_isolated: summary.codex_isolated.unwrap_or(false),
            link: build_runtime_link(summary),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Member {
    pub name: String,
    pub session: SessionRef,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub prompt: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub after: Vec<String>,
    /// Team only: the member's name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    pub status: TaskStatus,
    /// The owner's note, or the end of the worker's final reply.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    /// Swarm only: the worker. Absent while it is still being started.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session: Option<SessionRef>,
    /// Workers of earlier attempts, so their sessions stay the swarm's.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub past_sessions: Vec<SessionRef>,
    pub attempts: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<DateTime<Utc>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<DateTime<Utc>>,
}

/// How a swarm starts its workers.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct WorkerSetup {
    pub choice: AgentChoice,
    pub cwd: String,
    pub perm_mode: String,
    pub concurrency: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Team {
    pub id: String,
    pub name: String,
    pub mode: TeamMode,
    pub status: TeamStatus,
    pub lead: SessionRef,
    pub members: Vec<Member>,
    pub tasks: Vec<Task>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worker: Option<WorkerSetup>,
    /// Swarm failures since the last success; see `FAILURE_BREAKER`.
    pub failure_streak: usize,
    /// Sessions being stopped with the team: their last receipt is dropped.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub closing: Vec<String>,
    /// Something the user should know, e.g. a summary that did not arrive.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
struct TeamState {
    teams: Vec<Team>,
}

/// Who is acting on a team.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Role {
    Lead,
    Member(String),
    /// A swarm worker, by its task id.
    Worker(String),
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct NewTask {
    id: Option<String>,
    title: String,
    prompt: String,
    after: Vec<String>,
    owner: Option<String>,
}

/// What settling one task led to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SwarmTurn {
    /// More work is running or waiting.
    Continue,
    /// The breaker tripped.
    Paused,
    Finished,
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn clip(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut cut: String = text.chars().take(max.saturating_sub(1)).collect();
    cut.push('…');
    cut
}

/// Names are typed in shell commands and shown in one-line rows.
fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.chars().count() <= MAX_NAME_CHARS
        && name.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_')
}

impl Task {
    fn worker_title(&self) -> String {
        format!("{} · {}", self.id, self.title)
    }
}

impl Team {
    fn role_of(&self, runtime_id: &str) -> Option<Role> {
        if self.lead.runtime_id == runtime_id {
            return Some(Role::Lead);
        }
        if let Some(member) = self.members.iter().find(|m| m.session.runtime_id == runtime_id) {
            return Some(Role::Member(member.name.clone()));
        }
        self.tasks
            .iter()
            .find(|task| task.session.as_ref().is_some_and(|s| s.runtime_id == runtime_id))
            .map(|task| Role::Worker(task.id.clone()))
    }

    fn member_title(&self, name: &str) -> String {
        format!("{name} · {}", self.name)
    }

    /// The sidebar title of a session this team started.
    fn title_of(&self, runtime_id: &str) -> Option<String> {
        match self.role_of(runtime_id)? {
            Role::Lead => None,
            Role::Member(name) => Some(self.member_title(&name)),
            Role::Worker(id) => self.task(&id).ok().map(Task::worker_title),
        }
    }

    /// A member of an open team, or a worker on a running task. What an
    /// interrupted worker was still asking can no longer be answered.
    fn is_at_work(&self, runtime_id: &str) -> bool {
        match self.role_of(runtime_id) {
            Some(Role::Member(_)) => self.status == TeamStatus::Active,
            Some(Role::Worker(id)) => self.task(&id).is_ok_and(|task| task.status == TaskStatus::Running),
            _ => false,
        }
    }

    /// Takes over what became known about a session. Its title if that is new.
    fn identify(&mut self, session: &SessionRef) -> Option<String> {
        let title = self.title_of(&session.runtime_id)?;
        let known = self
            .members
            .iter_mut()
            .map(|member| &mut member.session)
            .chain(self.tasks.iter_mut().filter_map(|task| task.session.as_mut()))
            .find(|known| known.runtime_id == session.runtime_id)?;
        if known == session {
            return None;
        }
        *known = session.clone();
        Some(title)
    }

    fn task(&self, id: &str) -> Result<&Task, String> {
        self.tasks
            .iter()
            .find(|task| task.id == id)
            .ok_or_else(|| format!("TEAM_TASK_NOT_FOUND: {} has no task {id}", self.id))
    }

    fn task_mut(&mut self, id: &str) -> Result<&mut Task, String> {
        let team = self.id.clone();
        self.tasks
            .iter_mut()
            .find(|task| task.id == id)
            .ok_or_else(|| format!("TEAM_TASK_NOT_FOUND: {team} has no task {id}"))
    }

    fn status_of(&self, id: &str) -> Option<TaskStatus> {
        self.tasks.iter().find(|task| task.id == id).map(|task| task.status)
    }

    /// Everything it waits for is done.
    fn is_ready(&self, task: &Task) -> bool {
        task.after.iter().all(|id| self.status_of(id) == Some(TaskStatus::Done))
    }

    fn running(&self) -> usize {
        self.tasks.iter().filter(|task| task.status == TaskStatus::Running).count()
    }

    fn count(&self, status: TaskStatus) -> usize {
        self.tasks.iter().filter(|task| task.status == status).count()
    }

    /// Adds tasks as one batch, so they may refer to each other in any order.
    /// Nothing is added unless every one is valid. Returns the new ids.
    fn add_tasks(&mut self, new: Vec<NewTask>) -> Result<Vec<String>, String> {
        if new.is_empty() {
            return Err("TEAM_TASKS_INVALID: at least one task is required".into());
        }
        if self.tasks.len() + new.len() > MAX_TASKS {
            return Err(format!("TEAM_TASKS_INVALID: at most {MAX_TASKS} tasks per team"));
        }
        let mut taken: HashSet<String> = self.tasks.iter().map(|task| task.id.clone()).collect();
        for id in new.iter().filter_map(|task| task.id.as_deref()) {
            if !valid_name(id) {
                return Err(format!("TEAM_TASKS_INVALID: bad task id '{}'", clip(&one_line(id), 60)));
            }
            if !taken.insert(id.to_string()) {
                return Err(format!("TEAM_TASKS_INVALID: duplicate task id {id}"));
            }
        }
        let mut next = self.tasks.len();
        let mut added = Vec::with_capacity(new.len());
        for task in new {
            let id = match task.id {
                Some(id) => id,
                None => loop {
                    next += 1;
                    let id = format!("t{next}");
                    if taken.insert(id.clone()) {
                        break id;
                    }
                },
            };
            let prompt = task.prompt.trim().to_string();
            if prompt.chars().count() > MAX_PROMPT_CHARS {
                return Err(format!(
                    "TEAM_TASKS_INVALID: task {id}: the prompt is over {MAX_PROMPT_CHARS} characters"
                ));
            }
            let title = one_line(if task.title.trim().is_empty() { &prompt } else { &task.title });
            if title.is_empty() {
                return Err(format!("TEAM_TASKS_INVALID: task {id} needs a title"));
            }
            if self.mode == TeamMode::Swarm && prompt.is_empty() {
                return Err(format!("TEAM_TASKS_INVALID: task {id} needs a prompt"));
            }
            // Not necessarily a member yet: the board is filled first, so a
            // member finds its tasks the moment it starts.
            if let Some(owner) = task.owner.as_deref().filter(|owner| !valid_name(owner)) {
                return Err(format!("TEAM_TASKS_INVALID: bad owner '{}'", clip(&one_line(owner), 60)));
            }
            added.push(Task {
                id,
                title: clip(&title, MAX_TITLE_CHARS),
                prompt,
                after: task.after,
                owner: task.owner,
                ..Task::default()
            });
        }
        if let Some((id, dep)) = added.iter().find_map(|task| {
            task.after.iter().find(|dep| !taken.contains(*dep)).map(|dep| (&task.id, dep))
        }) {
            return Err(format!("TEAM_TASKS_INVALID: task {id} waits for unknown task {dep}"));
        }
        // Existing tasks cannot wait for new ones, so a cycle can only be in the batch.
        let mut settled: HashSet<&str> = self.tasks.iter().map(|task| task.id.as_str()).collect();
        let mut left: Vec<&Task> = added.iter().collect();
        while !left.is_empty() {
            let before = left.len();
            left.retain(|task| {
                let ready = task.after.iter().all(|dep| settled.contains(dep.as_str()));
                if ready {
                    settled.insert(&task.id);
                }
                !ready
            });
            if left.len() == before {
                return Err(format!(
                    "TEAM_TASKS_INVALID: tasks wait for each other: {}",
                    left.iter().map(|task| task.id.as_str()).collect::<Vec<_>>().join(", ")
                ));
            }
        }
        let ids = added.iter().map(|task| task.id.clone()).collect();
        self.tasks.extend(added);
        Ok(ids)
    }

    fn check_owner(&self, owner: &str) -> Result<(), String> {
        if owner == LEAD_NAME || self.members.iter().any(|member| member.name == owner) {
            return Ok(());
        }
        Err(format!("TEAM_MEMBER_NOT_FOUND: {} has no member '{owner}'", self.id))
    }

    /// Two members can never both get a task: claiming runs under the state lock.
    fn claim(&mut self, id: &str, who: &str) -> Result<(), String> {
        let task = self.task(id)?;
        let mine = task.owner.as_deref().is_none_or(|owner| owner == who);
        match task.status {
            TaskStatus::Running if mine => return Ok(()),
            TaskStatus::Pending if mine => {}
            _ if !mine => {
                return Err(format!(
                    "TEAM_TASK_TAKEN: task {id} belongs to {}",
                    task.owner.as_deref().unwrap_or_default()
                ))
            }
            status => return Err(format!("TEAM_TASK_NOT_OPEN: task {id} is {status:?}")),
        }
        if !self.is_ready(task) {
            let waiting: Vec<&str> = task
                .after
                .iter()
                .filter(|dep| self.status_of(dep) != Some(TaskStatus::Done))
                .map(String::as_str)
                .collect();
            return Err(format!("TEAM_TASK_BLOCKED: task {id} waits for {}", waiting.join(", ")));
        }
        let task = self.task_mut(id)?;
        task.owner = Some(who.to_string());
        task.status = TaskStatus::Running;
        task.attempts += 1;
        task.started_at = Some(Utc::now());
        task.finished_at = None;
        Ok(())
    }

    /// Settles a board task. Returns the tasks this made ready.
    fn finish(&mut self, id: &str, role: &Role, done: bool, note: Option<&str>) -> Result<Vec<Task>, String> {
        let task = self.task(id)?;
        let who = match role {
            Role::Lead => LEAD_NAME,
            Role::Member(name) => name.as_str(),
            Role::Worker(_) => return Err("TEAM_FORBIDDEN: a swarm worker's final reply is its result".into()),
        };
        // The lead may settle anyone's; members only their own, or one they forgot to claim.
        if *role != Role::Lead && task.owner.as_deref().is_some_and(|owner| owner != who) {
            return Err(format!(
                "TEAM_TASK_TAKEN: task {id} belongs to {}",
                task.owner.as_deref().unwrap_or_default()
            ));
        }
        let waiting: Vec<String> = self
            .tasks
            .iter()
            .filter(|task| task.status == TaskStatus::Pending && !self.is_ready(task))
            .map(|task| task.id.clone())
            .collect();
        let task = self.task_mut(id)?;
        task.owner.get_or_insert_with(|| who.to_string());
        task.status = if done { TaskStatus::Done } else { TaskStatus::Failed };
        task.finished_at = Some(Utc::now());
        task.result = note
            .map(str::trim)
            .filter(|note| !note.is_empty())
            .map(|note| clip(note, MAX_RESULT_CHARS));
        Ok(self
            .tasks
            .iter()
            .filter(|task| waiting.contains(&task.id) && self.is_ready(task))
            .cloned()
            .collect())
    }

    /// Back to the board, optionally for someone else.
    fn reopen(&mut self, id: &str, owner: Option<&str>) -> Result<(), String> {
        if let Some(owner) = owner {
            self.check_owner(owner)?;
        }
        let task = self.task_mut(id)?;
        if let Some(owner) = owner {
            task.owner = Some(owner.to_string());
        }
        task.status = TaskStatus::Pending;
        task.result = None;
        task.started_at = None;
        task.finished_at = None;
        Ok(())
    }

    // ------------------------------------------------------- swarm queue

    /// Takes the next task to start and marks it running before its worker
    /// exists, so the concurrency limit counts workers still starting.
    fn reserve_next(&mut self) -> Option<Task> {
        self.skip_unreachable();
        let limit = self.worker.as_ref().map_or(0, |worker| worker.concurrency);
        if self.status != TeamStatus::Active || self.running() >= limit {
            return None;
        }
        let id = self
            .tasks
            .iter()
            .find(|task| task.status == TaskStatus::Pending && self.is_ready(task))?
            .id
            .clone();
        let task = self.task_mut(&id).ok()?;
        task.status = TaskStatus::Running;
        let past = task.session.take();
        task.past_sessions.extend(past);
        task.result = None;
        task.attempts += 1;
        task.started_at = Some(Utc::now());
        task.finished_at = None;
        Some(task.clone())
    }

    /// Tasks behind one that did not succeed can never start.
    fn skip_unreachable(&mut self) {
        loop {
            let dead: Vec<(String, String)> = self
                .tasks
                .iter()
                .filter(|task| task.status == TaskStatus::Pending)
                .filter_map(|task| {
                    let dep = task.after.iter().find(|dep| {
                        matches!(
                            self.status_of(dep),
                            Some(TaskStatus::Failed | TaskStatus::Skipped | TaskStatus::Cancelled)
                        )
                    })?;
                    Some((task.id.clone(), dep.clone()))
                })
                .collect();
            if dead.is_empty() {
                return;
            }
            for (id, dep) in dead {
                if let Ok(task) = self.task_mut(&id) {
                    task.status = TaskStatus::Skipped;
                    task.result = Some(format!("依赖的 {dep} 没有成功"));
                    task.finished_at = Some(Utc::now());
                }
            }
        }
    }

    /// Records how a running task ended and what the swarm does next.
    fn settle(&mut self, id: &str, done: bool, result: &str) -> SwarmTurn {
        let Ok(task) = self.task_mut(id) else {
            return SwarmTurn::Continue;
        };
        task.status = if done { TaskStatus::Done } else { TaskStatus::Failed };
        let result = result.trim();
        task.result = (!result.is_empty()).then(|| clip(result, MAX_RESULT_CHARS));
        task.finished_at = Some(Utc::now());
        self.failure_streak = if done { 0 } else { self.failure_streak + 1 };
        self.skip_unreachable();
        if self.status != TeamStatus::Active {
            return SwarmTurn::Continue;
        }
        if !self.tasks.iter().any(|task| task.status.is_open()) {
            self.status = TeamStatus::Finished;
            return SwarmTurn::Finished;
        }
        let limit = self.worker.as_ref().map_or(0, |worker| worker.concurrency);
        // Never below the workers already out: they may fail for one shared reason.
        if self.failure_streak >= FAILURE_BREAKER.max(limit) && self.count(TaskStatus::Pending) > 0 {
            self.status = TeamStatus::Paused;
            return SwarmTurn::Paused;
        }
        SwarmTurn::Continue
    }

    /// Queues interrupted tasks again, and failed ones when asked to.
    fn resume(&mut self, retry_failed: bool) -> Result<usize, String> {
        if self.mode != TeamMode::Swarm {
            return Err("TEAM_NOT_A_SWARM: only a swarm can be resumed".into());
        }
        if self.status == TeamStatus::Closed {
            return Err(format!("TEAM_CLOSED: {} was closed", self.id));
        }
        for task in &mut self.tasks {
            let again = match task.status {
                TaskStatus::Interrupted => true,
                TaskStatus::Failed | TaskStatus::Skipped => retry_failed,
                _ => false,
            };
            if again {
                task.status = TaskStatus::Pending;
                task.result = None;
                task.finished_at = None;
            }
        }
        // Without a retry, what waited on a failure stays skipped.
        self.skip_unreachable();
        let waiting = self.count(TaskStatus::Pending);
        if waiting == 0 && self.running() == 0 {
            return Err("TEAM_NOTHING_TO_RESUME: no task is waiting; use --retry-failed to run failed ones again".into());
        }
        self.status = TeamStatus::Active;
        self.failure_streak = 0;
        self.note = None;
        Ok(waiting)
    }

    /// Ends the team. Returns every session it started, busy or not.
    fn close(&mut self) -> Vec<String> {
        self.status = TeamStatus::Closed;
        let mut sessions: Vec<String> =
            self.members.iter().map(|member| member.session.runtime_id.clone()).collect();
        for task in &mut self.tasks {
            if task.status == TaskStatus::Running {
                sessions.extend(task.session.as_ref().map(|session| session.runtime_id.clone()));
            }
            if task.status.is_open() || task.status == TaskStatus::Interrupted {
                task.status = TaskStatus::Cancelled;
                task.finished_at = Some(Utc::now());
            }
        }
        sessions
    }

    /// The app is starting: no worker from the last run is alive. Nothing
    /// restarts by itself, since that would spend tokens unasked.
    fn interrupt_for_restart(&mut self) -> bool {
        let mut changed = !self.closing.is_empty();
        self.closing.clear();
        if self.mode != TeamMode::Swarm || self.status != TeamStatus::Active {
            return changed;
        }
        for task in self.tasks.iter_mut().filter(|task| task.status == TaskStatus::Running) {
            task.status = TaskStatus::Interrupted;
            task.finished_at = Some(Utc::now());
        }
        self.status = TeamStatus::Paused;
        self.note = Some("CCEM 重启过，剩下的任务在等你继续".into());
        changed = true;
        changed
    }
}

impl TeamState {
    fn find_mut(&mut self, id: &str) -> Result<&mut Team, String> {
        self.teams
            .iter_mut()
            .find(|team| team.id == id)
            .ok_or_else(|| format!("TEAM_NOT_FOUND: {id} does not exist"))
    }

    /// The team a caller means: the one it names, else the only open one it
    /// is in. `closed_too` lets reads fall back to its latest ended team.
    fn resolve(&self, caller: &str, id: Option<&str>, closed_too: bool) -> Result<(&Team, Role), String> {
        let mine = |team: &&Team| team.role_of(caller).is_some();
        let team = match id.map(str::trim).filter(|id| !id.is_empty()) {
            Some(id) => self
                .teams
                .iter()
                .filter(mine)
                .find(|team| team.id == id)
                .ok_or_else(|| format!("TEAM_NOT_FOUND: this session is not in a team {id}"))?,
            None => {
                let open: Vec<&Team> = self
                    .teams
                    .iter()
                    .filter(mine)
                    .filter(|team| matches!(team.status, TeamStatus::Active | TeamStatus::Paused))
                    .collect();
                match open.as_slice() {
                    [team] => team,
                    [] => self
                        .teams
                        .iter()
                        .rev()
                        .filter(mine)
                        .find(|_| closed_too)
                        .ok_or("TEAM_NOT_FOUND: this session is not in an open team")?,
                    many => {
                        return Err(format!(
                            "TEAM_AMBIGUOUS: name one with --team: {}",
                            many.iter()
                                .map(|team| format!("{} ({})", team.id, team.name))
                                .collect::<Vec<_>>()
                                .join(", ")
                        ))
                    }
                }
            }
        };
        let role = team.role_of(caller).ok_or("TEAM_NOT_FOUND")?;
        Ok((team, role))
    }

    /// Open teams always stay; the oldest ended ones go first.
    fn bound(&mut self) {
        let mut excess = self.teams.len().saturating_sub(MAX_TEAMS);
        self.teams.retain(|team| {
            if excess > 0 && matches!(team.status, TeamStatus::Finished | TeamStatus::Closed) {
                excess -= 1;
                return false;
            }
            true
        });
    }
}

/// `CCEM_TEAMS_FILE` moves the state for isolated tests.
fn state_path() -> Result<PathBuf, String> {
    match std::env::var("CCEM_TEAMS_FILE") {
        Ok(value) if !value.trim().is_empty() => {
            let path = PathBuf::from(value.trim());
            if path.is_absolute() {
                Ok(path)
            } else {
                Err("CCEM_TEAMS_FILE must be an absolute path".into())
            }
        }
        _ => Ok(crate::config::get_ccem_dir().join("teams.json")),
    }
}

fn load_at(path: &Path) -> Result<TeamState, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|error| format!("TEAM_STATE_INVALID: {}: {error}", path.display())),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(TeamState::default()),
        Err(error) => Err(format!("Failed to read {}: {error}", path.display())),
    }
}

fn save_at(path: &Path, state: &TeamState) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(state)
        .map_err(|error| format!("Failed to serialize team state: {error}"))?;
    crate::secure_fs::write_private_atomic(path, &bytes)
        .map_err(|error| format!("Failed to write {}: {error}", path.display()))
}

fn lock_state() -> std::sync::MutexGuard<'static, ()> {
    // The guarded value is `()`: a poisoned lock carries no broken data.
    STATE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn read_state() -> Result<TeamState, String> {
    let _guard = lock_state();
    load_at(&state_path()?)
}

fn update_state<T>(apply: impl FnOnce(&mut TeamState) -> Result<T, String>) -> Result<T, String> {
    let _guard = lock_state();
    let path = state_path()?;
    let mut state = load_at(&path)?;
    let value = apply(&mut state)?;
    state.bound();
    save_at(&path, &state)?;
    Ok(value)
}

// ---------------------------------------------------------------- overview

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionState {
    #[serde(flatten)]
    pub session: SessionRef,
    /// Missing once CCEM no longer has the session's runtime.
    pub status: Option<String>,
    pub is_active: bool,
    pub model: Option<String>,
    pub env_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberView {
    pub name: String,
    pub session: SessionState,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskView {
    #[serde(flatten)]
    pub task: Task,
    /// Pending, and something it waits for is not done yet.
    pub blocked: bool,
    pub worker: Option<SessionState>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamView {
    pub id: String,
    pub name: String,
    pub mode: TeamMode,
    pub status: TeamStatus,
    pub lead: SessionState,
    pub members: Vec<MemberView>,
    pub tasks: Vec<TaskView>,
    pub concurrency: Option<usize>,
    pub note: Option<String>,
    pub created_at: DateTime<Utc>,
}

fn session_state(session: &SessionRef, live: &HashMap<&str, &NativeSessionSummary>) -> SessionState {
    match live.get(session.runtime_id.as_str()) {
        Some(summary) => SessionState {
            session: SessionRef::from(*summary),
            status: Some(summary.status.clone()),
            is_active: summary.is_active,
            model: summary.model.clone(),
            env_name: Some(summary.env_name.clone()),
        },
        None => SessionState {
            session: session.clone(),
            status: None,
            is_active: false,
            model: None,
            env_name: None,
        },
    }
}

fn team_view(team: &Team, live: &HashMap<&str, &NativeSessionSummary>) -> TeamView {
    TeamView {
        id: team.id.clone(),
        name: team.name.clone(),
        mode: team.mode,
        status: team.status,
        lead: session_state(&team.lead, live),
        members: team
            .members
            .iter()
            .map(|member| MemberView {
                name: member.name.clone(),
                session: session_state(&member.session, live),
            })
            .collect(),
        tasks: team
            .tasks
            .iter()
            .map(|task| TaskView {
                task: task.clone(),
                blocked: task.status == TaskStatus::Pending && !team.is_ready(task),
                worker: task.session.as_ref().map(|session| session_state(session, live)),
            })
            .collect(),
        concurrency: team.worker.as_ref().map(|worker| worker.concurrency),
        note: team.note.clone(),
        created_at: team.created_at,
    }
}

fn view_teams(native: &NativeRuntimeManager, teams: &[&Team]) -> Vec<TeamView> {
    if teams.is_empty() {
        return Vec::new();
    }
    let mut sessions = native.list_sessions();
    // A runtime stays "processing" while it waits for the user.
    for session in sessions.iter_mut().filter(|session| session.is_active) {
        let at_work = teams.iter().any(|team| team.is_at_work(&session.runtime_id));
        if at_work
            && native
                .attention_summary(&session.runtime_id)
                .is_ok_and(|summary| summary.attention_kind().is_some())
        {
            session.status = "waiting_permission".to_string();
        }
    }
    let live: HashMap<&str, &NativeSessionSummary> =
        sessions.iter().map(|session| (session.runtime_id.as_str(), session)).collect();
    teams.iter().map(|team| team_view(team, &live)).collect()
}

/// Every team, newest first. Prompts stay out: the sidebar never shows them.
pub(crate) fn overview(native: &NativeRuntimeManager) -> Result<Vec<TeamView>, String> {
    let state = read_state()?;
    let mut views = view_teams(native, &state.teams.iter().rev().collect::<Vec<_>>());
    for task in views.iter_mut().flat_map(|view| view.tasks.iter_mut()) {
        task.task.prompt.clear();
        task.task.result = task.task.result.take().map(|result| clip(&result, 600));
    }
    Ok(views)
}

// ---------------------------------------------------------------- commands

fn blocking_error(error: tauri::Error) -> String {
    format!("Team task failed: {error}")
}

#[tauri::command]
pub async fn team_overview(native: State<'_, Arc<NativeRuntimeManager>>) -> Result<Vec<TeamView>, String> {
    let native = Arc::clone(native.inner());
    tauri::async_runtime::spawn_blocking(move || overview(&native))
        .await
        .map_err(blocking_error)?
}

/// Stops everything the team is running and ends it.
#[tauri::command]
pub async fn team_close(
    app: AppHandle,
    native: State<'_, Arc<NativeRuntimeManager>>,
    team_id: String,
) -> Result<(), String> {
    let native = Arc::clone(native.inner());
    tauri::async_runtime::spawn_blocking(move || engine::close(&app, &native, &team_id))
        .await
        .map_err(blocking_error)?
}

#[tauri::command]
pub async fn team_resume(app: AppHandle, team_id: String, retry_failed: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || engine::resume(&app, &team_id, retry_failed).map(|_| ()))
        .await
        .map_err(blocking_error)?
}

/// Drops an ended team's record; its sessions stay.
#[tauri::command]
pub async fn team_forget(app: AppHandle, team_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || engine::forget(&app, &team_id))
        .await
        .map_err(blocking_error)?
}

#[cfg(test)]
#[path = "team_tests.rs"]
mod tests;
