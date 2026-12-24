import { readFileSync } from 'node:fs';
import { type Command } from 'commander';
import {
  printJson,
  requestDesktopControl,
  resolveDesktopControlDescriptor,
  validateDesktopTaskModel,
} from './desktopControl.js';

/** Starting a session takes longer than the default control request allows. */
const START_TIMEOUT_MS = 60_000;
const TASK_KEYS = ['id', 'title', 'prompt', 'after', 'owner'];

interface TeamTaskInput {
  id?: string;
  title?: string;
  prompt?: string;
  after?: string[];
  owner?: string;
}

/** Teams belong to the CCEM session that runs the command. */
export function resolveTeamCaller(env: NodeJS.ProcessEnv = process.env): string {
  const runtimeId = env.CCEM_RUNTIME_ID?.trim();
  if (!runtimeId || !/^[A-Za-z0-9_-]{1,200}$/.test(runtimeId)) {
    throw new Error('TEAM_CALLER_UNAVAILABLE: team and swarm commands only work inside a CCEM Desktop session (CCEM_RUNTIME_ID is not set). Nothing was done.');
  }
  return runtimeId;
}

/** Reads a JSON array of tasks; a misspelled field fails instead of being dropped. */
export function parseTeamTasks(text: string): TeamTaskInput[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`TEAM_TASKS_INVALID: not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('TEAM_TASKS_INVALID: expected a non-empty JSON array of tasks.');
  }
  return value.map((task, index) => {
    const where = `task ${index + 1}`;
    if (typeof task !== 'object' || task === null || Array.isArray(task)) {
      throw new Error(`TEAM_TASKS_INVALID: ${where} is not an object.`);
    }
    const unknown = Object.keys(task).filter((key) => !TASK_KEYS.includes(key));
    if (unknown.length > 0) {
      throw new Error(`TEAM_TASKS_INVALID: ${where} has unknown field ${unknown.join(', ')}; use ${TASK_KEYS.join(', ')}.`);
    }
    const { after, ...texts } = task as Record<string, unknown>;
    if (Object.values(texts).some((text) => typeof text !== 'string')) {
      throw new Error(`TEAM_TASKS_INVALID: ${where}: id, title, prompt and owner must be strings.`);
    }
    if (after !== undefined && (!Array.isArray(after) || after.some((id) => typeof id !== 'string'))) {
      throw new Error(`TEAM_TASKS_INVALID: ${where}: "after" must be an array of task ids.`);
    }
    return task as TeamTaskInput;
  });
}

const readTasks = (source: string) => parseTeamTasks(readFileSync(source === '-' ? 0 : source, 'utf8'));

function requireTeamCapability(health: unknown): void {
  const capability = (health as { capabilities?: { team?: { version?: unknown } } } | null)?.capabilities?.team;
  if (capability?.version !== 1) {
    throw new Error('TEAM_UNSUPPORTED: this Desktop does not advertise team v1; update CCEM Desktop to use teams and swarms. Nothing was done.');
  }
}

async function callTeam(action: string, params: Record<string, unknown>, timeoutMs?: number): Promise<void> {
  const runtimeId = resolveTeamCaller();
  // Pin discovery once so the capability check and the call hit the same app.
  const descriptor = resolveDesktopControlDescriptor();
  requireTeamCapability(await requestDesktopControl('ccem.health', undefined, descriptor));
  printJson(await requestDesktopControl(
    `ccem.team.${action}`,
    { runtimeId, ...params },
    descriptor,
    ...(timeoutMs === undefined ? [] : [{ timeoutMs }]),
  ));
}

const collect = (value: string, previous: string[]) => [...previous, value];

/** The options that say what a member or worker runs on. */
function withWorkerOptions(command: Command): Command {
  return command
    .option('--provider <provider>', "claude, codex or agy; left out, the same provider, model and environment as this session")
    .option('--model <model>', 'Task model (Codex or Antigravity)')
    .option('--env <name>', 'CCEM environment (Claude)')
    .option('--effort <level>', 'Reasoning effort')
    .option('--cwd <path>', "Working directory (default: this session's)")
    .option('--perm <mode>', "Permission mode (default: this session's)");
}

function workerParams(opts: Record<string, any>): Record<string, unknown> {
  const provider = opts.provider?.trim().toLowerCase();
  if (provider !== undefined && !['claude', 'codex', 'agy'].includes(provider)) {
    throw new Error("Unsupported provider. Use 'claude', 'codex', or 'agy'.");
  }
  return {
    provider,
    // Without a provider, Desktop checks the model against this session's.
    model: provider === undefined ? opts.model : validateDesktopTaskModel(provider, opts.model),
    envName: opts.env,
    effort: opts.effort,
    cwd: opts.cwd,
    permissionMode: opts.perm,
  };
}

export function registerTeamCommands(desktop: Command): void {
  const team = desktop
    .command('team')
    .description('From inside a CCEM session, lead a few named members with a shared task board');
  const sub = (parent: Command, usage: string, description: string) => parent
    .command(usage)
    .description(description)
    .option('--team <id>', 'Which team or swarm, when this session is in several')
    .option('--json', 'Output JSON');

  team
    .command('create')
    .description('Start a team led by this session')
    .requiredOption('--name <name>', 'What the team is for, in a few words')
    .option('--tasks <file>', "JSON array of tasks for the board; '-' reads stdin")
    .option('--json', 'Output JSON')
    .action((opts) => callTeam('create', {
      name: opts.name,
      ...(opts.tasks === undefined ? {} : { tasks: readTasks(opts.tasks) }),
    }));

  withWorkerOptions(sub(team, 'add <member>', 'Start a session as a named member; its turns report to this session')
    .requiredOption('--prompt <text>', 'What this member owns, which files, and what done means'))
    .action((member, opts) => callTeam('addMember', {
      teamId: opts.team, name: member, prompt: opts.prompt, ...workerParams(opts),
    }, START_TIMEOUT_MS));

  sub(team, 'task [title]', 'Put a task on the board')
    .option('--owner <member>', 'Whose it is; left out, anyone may claim it')
    .option('--after <id>', 'Wait for this task (repeatable)', collect, [])
    .option('--detail <text>', 'What exactly to do')
    .option('--tasks <file>', "Add many at once from a JSON array; '-' reads stdin")
    .action((title, opts) => {
      if ((title === undefined) === (opts.tasks === undefined)) {
        throw new Error('TEAM_TASKS_INVALID: give either a title or --tasks.');
      }
      return callTeam('addTasks', {
        teamId: opts.team,
        tasks: opts.tasks !== undefined
          ? readTasks(opts.tasks)
          : [{ title, prompt: opts.detail ?? '', after: opts.after, owner: opts.owner }],
      });
    });

  sub(team, 'claim <task>', 'Take a task before starting on it')
    .action((task, opts) => callTeam('claim', { teamId: opts.team, taskId: task }));
  sub(team, 'done <task>', 'Mark a task done; owners of tasks waiting for it are told')
    .option('--note <text>', 'The result others need')
    .action((task, opts) => callTeam('done', { teamId: opts.team, taskId: task, note: opts.note }));
  sub(team, 'fail <task>', 'Mark a task as not achieved')
    .option('--note <text>', 'Why')
    .action((task, opts) => callTeam('fail', { teamId: opts.team, taskId: task, note: opts.note }));
  sub(team, 'reopen <task>', 'Lead only: put a task back on the board')
    .option('--owner <member>', 'Give it to someone else')
    .action((task, opts) => callTeam('reopen', { teamId: opts.team, taskId: task, owner: opts.owner }));

  sub(team, 'send <member>', "Write to a teammate; 'lead' and 'all' work too")
    .requiredOption('--text <text>', 'The message')
    .action((member, opts) => callTeam('send', { teamId: opts.team, to: member, text: opts.text }, START_TIMEOUT_MS));

  sub(team, 'show', 'The board: members, tasks and how each stands')
    .option('--task <id>', 'One task with its full result')
    .action((opts) => callTeam('show', { teamId: opts.team, taskId: opts.task }));
  sub(team, 'close', 'Lead only: stop what is still running and end the team or swarm')
    .action((opts) => callTeam('close', { teamId: opts.team }, START_TIMEOUT_MS));

  const swarm = desktop
    .command('swarm')
    .description('From inside a CCEM session, run many independent tasks, a few at a time, and get one summary');
  withWorkerOptions(swarm
    .command('start')
    .description('Start one worker per task; the summary arrives here as a message when all have settled')
    .requiredOption('--name <name>', 'What the swarm is for, in a few words')
    .requiredOption('--tasks <file>', "JSON array of {id?, title, prompt, after?}; '-' reads stdin")
    .option('--concurrency <count>', 'Workers at a time, 1 to 8 (default 4)')
    .option('--json', 'Output JSON'))
    .action((opts) => {
      const concurrency = opts.concurrency === undefined ? undefined : Number(opts.concurrency);
      if (concurrency !== undefined && !Number.isInteger(concurrency)) {
        throw new Error('TEAM_INVALID: --concurrency must be a whole number from 1 to 8.');
      }
      return callTeam('swarm', { name: opts.name, tasks: readTasks(opts.tasks), concurrency, ...workerParams(opts) });
    });
  sub(swarm, 'show', 'Every task and how it stands')
    .option('--task <id>', "One task with its worker's full reply")
    .action((opts) => callTeam('show', { teamId: opts.team, taskId: opts.task }));
  sub(swarm, 'resume', 'Go on after a pause; interrupted tasks run again')
    .option('--retry-failed', 'Run failed and skipped tasks again too')
    .action((opts) => callTeam('resume', { teamId: opts.team, retryFailed: opts.retryFailed === true }));
  sub(swarm, 'close', 'Stop the running workers and end the swarm')
    .action((opts) => callTeam('close', { teamId: opts.team }, START_TIMEOUT_MS));
}
