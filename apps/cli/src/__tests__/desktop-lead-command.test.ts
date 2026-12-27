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

// Import the real CLI, but don't cold-load the unrelated interactive Ink renderer.
vi.mock('../components/index.js', () => ({
  runSkillSelector: () => {
    throw new Error('Desktop commands must not open the interactive skill selector');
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

const leadHealth = { capabilities: { reportBack: { version: 1 }, lead: { version: 1, actions: ['ask'] } } };

describe('desktop lead commands', () => {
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

  it('asks the user on behalf of the calling session, on the Desktop it checked', async () => {
    vi.stubEnv('CCEM_RUNTIME_ID', 'native-lead-1');
    desktopControlMocks.request.mockResolvedValueOnce(leadHealth)
      .mockResolvedValueOnce({ id: 'ask-1', status: 'open' });
    const output = await runDesktop([
      'ask', '--title', '设计卡 v2 待批', '--body', 'D1 推荐 A', '--option', '批准 v2', '--option', '先不做', '--json',
    ]);
    expect(desktopControlMocks.resolveDescriptor).toHaveBeenCalledOnce();
    expect(desktopControlMocks.request).toHaveBeenNthCalledWith(1, 'ccem.health', undefined, descriptor);
    expect(desktopControlMocks.request).toHaveBeenNthCalledWith(2, 'ccem.lead.ask', {
      runtimeId: 'native-lead-1',
      title: '设计卡 v2 待批',
      body: 'D1 推荐 A',
      options: ['批准 v2', '先不做'],
    }, descriptor);
    expect(output.stdout.map((line) => JSON.parse(line))).toEqual([{ id: 'ask-1', status: 'open' }]);
    expect(output.stderr).toEqual([]);
  });

  it('refuses to ask from outside a CCEM session before contacting Desktop', async () => {
    vi.stubEnv('CCEM_RUNTIME_ID', '');
    const output = await runDesktop(['ask', '--title', 'hello']);
    expect(desktopControlMocks.request).not.toHaveBeenCalled();
    expect(output.stderr.join('\n')).toContain('ASK_SOURCE_UNAVAILABLE');
    expect(process.exitCode).toBe(1);
  });

  it('refuses to ask a Desktop without lead support', async () => {
    vi.stubEnv('CCEM_RUNTIME_ID', 'native-lead-1');
    desktopControlMocks.request.mockResolvedValueOnce({ capabilities: { reportBack: { version: 1 } } });
    const output = await runDesktop(['ask', '--title', 'hello']);
    expect(desktopControlMocks.request).toHaveBeenCalledOnce();
    expect(output.stderr.join('\n')).toContain('LEAD_ASK_UNSUPPORTED');
    expect(process.exitCode).toBe(1);
  });

  it('lists only the sessions reporting to the calling lead', async () => {
    vi.stubEnv('CCEM_RUNTIME_ID', 'native-lead-1');
    // An older Desktop ignores the filter and returns everything.
    desktopControlMocks.request.mockResolvedValueOnce([
      { runtimeId: 'worker-1', reportTo: 'native-lead-1' },
      { runtimeId: 'worker-2', reportTo: 'someone-else' },
      { runtimeId: 'loose' },
    ]);
    const output = await runDesktop(['sessions', '--report-to', 'self', '--json']);
    expect(desktopControlMocks.request).toHaveBeenCalledWith('ccem.workspace.listSessions', {
      cwd: null, provider: null, status: null, reportTo: 'native-lead-1',
    });
    expect(output.stdout.map((line) => JSON.parse(line))).toEqual([
      [{ runtimeId: 'worker-1', reportTo: 'native-lead-1' }],
    ]);
  });

  it('keeps the plain session list unchanged without --report-to', async () => {
    desktopControlMocks.request.mockResolvedValueOnce([{ runtimeId: 'a' }, { runtimeId: 'b' }]);
    const output = await runDesktop(['sessions', '--json']);
    expect(desktopControlMocks.request.mock.calls[0][1]).not.toHaveProperty('reportTo');
    expect(output.stdout.map((line) => JSON.parse(line))).toEqual([[{ runtimeId: 'a' }, { runtimeId: 'b' }]]);
  });
});
