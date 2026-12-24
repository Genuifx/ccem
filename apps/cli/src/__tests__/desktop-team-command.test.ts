import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const desktopControlMocks = vi.hoisted(() => ({
  request: vi.fn(),
  resolveDescriptor: vi.fn(),
}));

vi.mock('@ccem/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ccem/core')>();
  return {
    ...actual,
    ensureCcemDir: () => '/tmp/.ccem-test',
    getCcemConfigDir: () => '/tmp/.ccem-test',
  };
});

vi.mock('conf', () => ({
  default: class MockConf {
    store: Record<string, unknown>;

    constructor(options: { defaults?: Record<string, unknown> } = {}) {
      this.store = structuredClone(options.defaults ?? {});
    }

    get(key: string): unknown {
      return this.store[key];
    }

    set(key: string, value: unknown): void {
      this.store[key] = value;
    }
  },
}));

vi.mock('../desktopControl.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../desktopControl.js')>();
  return {
    ...actual,
    requestDesktopControl: desktopControlMocks.request,
    resolveDesktopControlDescriptor: desktopControlMocks.resolveDescriptor,
  };
});

const teamHealth = { capabilities: { team: { version: 1 } } };

describe('desktop team and swarm commands', () => {
  const originalArgv = process.argv;
  const originalExitCode = process.exitCode;
  const descriptor = { endpoint: 'http://127.0.0.1:1234/rpc', token: 'fixture' };

  beforeEach(() => {
    vi.resetModules();
    desktopControlMocks.request.mockReset();
    desktopControlMocks.resolveDescriptor.mockReset();
    desktopControlMocks.resolveDescriptor.mockReturnValue(descriptor);
    process.exitCode = undefined;
  });

  afterEach(() => {
    process.argv = originalArgv;
    process.exitCode = originalExitCode;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function runDesktop(args: string[]) {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exited = new Error('CLI exited');
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      process.exitCode = code ?? 0;
      throw exited;
    });
    vi.spyOn(console, 'log').mockImplementation((...values: unknown[]) => {
      stdout.push(values.map(String).join(' '));
    });
    vi.spyOn(console, 'error').mockImplementation((...values: unknown[]) => {
      stderr.push(values.map(String).join(' '));
    });
    process.argv = [process.execPath, 'index.ts', 'desktop', ...args];
    try {
      await import('../index.js');
    } catch (error) {
      if (error !== exited) throw error;
    }
    return { stdout, stderr };
  }

  async function call(args: string[], result: unknown = {}) {
    vi.stubEnv('CCEM_RUNTIME_ID', 'native-lead-1');
    desktopControlMocks.request.mockResolvedValueOnce(teamHealth).mockResolvedValueOnce(result);
    const output = await runDesktop(args);
    return { output, sent: desktopControlMocks.request.mock.calls[1] };
  }

  function withTasks<T>(tasks: unknown, run: (file: string) => Promise<T>): Promise<T> {
    const dir = mkdtempSync(join(tmpdir(), 'ccem-team-'));
    const file = join(dir, 'tasks.json');
    writeFileSync(file, typeof tasks === 'string' ? tasks : JSON.stringify(tasks));
    return run(file).finally(() => rmSync(dir, { recursive: true, force: true }));
  }

  it('adds a member on behalf of the calling session', async () => {
    const { output, sent } = await call(
      ['team', 'add', 'backend', '--provider', 'codex', '--model', 'gpt-6-astra', '--prompt', 'own the API', '--json'],
      { runtimeId: 'native-2' },
    );
    expect(sent?.slice(0, 3)).toEqual(['ccem.team.addMember', {
      runtimeId: 'native-lead-1', name: 'backend', prompt: 'own the API', provider: 'codex', model: 'gpt-6-astra',
    }, descriptor]);
    expect(JSON.parse(output.stdout.join('\n'))).toEqual({ runtimeId: 'native-2' });
  });

  it('starts a swarm from a task file', async () => {
    const tasks = [{ id: 'a', title: 'A', prompt: 'do a' }, { title: 'B', prompt: 'do b', after: ['a'] }];
    const { sent } = await withTasks(tasks, (file) => call(
      ['swarm', 'start', '--name', 'tests', '--tasks', file, '--concurrency', '2'],
    ));
    expect(sent?.[0]).toBe('ccem.team.swarm');
    expect(sent?.[1]).toMatchObject({ runtimeId: 'native-lead-1', name: 'tests', concurrency: 2, tasks });
  });

  it.each([
    ['{', 'not valid JSON'],
    [[], 'non-empty'],
    [[{ title: 'A', prompt: 'x', dependsOn: ['b'] }], 'unknown field dependsOn'],
    [[{ title: 'A', prompt: 'x', after: 'b' }], 'array of task ids'],
  ])('refuses a bad task file before contacting Desktop: %j', async (tasks, expected) => {
    vi.stubEnv('CCEM_RUNTIME_ID', 'native-lead-1');
    const output = await withTasks(tasks, (file) => runDesktop(['swarm', 'start', '--name', 'x', '--tasks', file]));
    expect(output.stderr.join('\n')).toContain(expected);
    expect(desktopControlMocks.request).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('settles and sends as the calling member', async () => {
    const { sent } = await call(['team', 'done', 't1', '--note', 'ok', '--team', 'team-1']);
    expect(sent?.slice(0, 2)).toEqual(['ccem.team.done', {
      runtimeId: 'native-lead-1', teamId: 'team-1', taskId: 't1', note: 'ok',
    }]);
  });

  it('needs a CCEM session and a Desktop that knows teams', async () => {
    vi.stubEnv('CCEM_RUNTIME_ID', '');
    const outside = await runDesktop(['team', 'show']);
    expect(outside.stderr.join('\n')).toContain('TEAM_CALLER_UNAVAILABLE');
    expect(desktopControlMocks.request).not.toHaveBeenCalled();

    vi.resetModules();
    vi.stubEnv('CCEM_RUNTIME_ID', 'native-lead-1');
    desktopControlMocks.request.mockResolvedValueOnce({ capabilities: {} });
    const old = await runDesktop(['team', 'show']);
    expect(old.stderr.join('\n')).toContain('TEAM_UNSUPPORTED');
    expect(desktopControlMocks.request).toHaveBeenCalledOnce();
  });
});
