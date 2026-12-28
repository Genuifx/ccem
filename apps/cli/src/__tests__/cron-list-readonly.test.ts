import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('read-only cron queries', () => {
  const argv = process.argv;
  let home: string;
  let dir: string;

  beforeEach(() => {
    vi.resetModules();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccem-cron-list-'));
    dir = path.join(home, '.ccem');
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('CCEM_CONTROL_FILE', undefined);
    process.argv = [process.execPath, 'index.ts', 'cron', 'list', '--json'];
  });

  afterEach(() => {
    process.argv = argv;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fs.rmSync(home, { recursive: true, force: true });
  });

  async function list() {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await import('../index.js');
    expect(log).toHaveBeenCalledOnce();
    return JSON.parse(log.mock.calls[0][0]);
  }

  it.each(['cron-2', '每周总结'])('shows one complete task by exact selector %s offline', async selector => {
    fs.mkdirSync(dir);
    const task = { id: 'cron-2', name: '每周总结', enabled: false, prompt: '摘要\n检查' };
    const store = JSON.stringify({ tasks: [{ name: '每周总结副本' }, task] });
    fs.writeFileSync(path.join(dir, 'cron-tasks.json'), store);
    process.argv.splice(3, 1, 'show', selector);

    expect(await list()).toEqual(task);
    expect(fs.readdirSync(dir)).toEqual(['cron-tasks.json']);
    expect(fs.readFileSync(path.join(dir, 'cron-tasks.json'), 'utf8')).toBe(store);
  });

  it('rejects ambiguous names without printing either task', async () => {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'cron-tasks.json'), JSON.stringify({
      tasks: [{ id: 'a', name: 'same' }, { id: 'b', name: 'same' }],
    }));
    process.argv.splice(3, 1, 'show', 'same');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const previous = process.exitCode;
    try {
      await import('../index.js');
      expect(process.exitCode).toBe(1);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('ambiguous'));
      expect(log).not.toHaveBeenCalled();
    } finally {
      process.exitCode = previous;
    }
  });

  it('returns an empty list without initializing a profile', async () => {
    expect(await list()).toEqual([]);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('prefers Desktop results even when the unrelated environment config is unreadable', async () => {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'config.json'), 'invalid JSON');
    fs.writeFileSync(path.join(dir, 'control.json'), JSON.stringify({
      endpoint: 'http://127.0.0.1:1234/rpc', token: 'fixture', pid: process.pid,
    }));
    const tasks = [{ id: 'cron-live', name: 'Live check' }];
    const request = vi.fn().mockResolvedValue(Response.json({ result: tasks }));
    vi.stubGlobal('fetch', request);

    expect(await list()).toEqual(tasks);
    expect(request).toHaveBeenCalledOnce();
    expect(JSON.parse(request.mock.calls[0][1].body).method).toBe('ccem.cron.list');
    expect(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).toBe('invalid JSON');
  });

  it('limits --here to the current directory and combines it with name and status', async () => {
    fs.mkdirSync(dir);
    const project = path.join(home, '工作 repo');
    fs.mkdirSync(project);
    fs.mkdirSync(path.join(project, 'child'));
    const task = { name: 'Check', enabled: true, workingDir: project };
    const tasks = [
      task,
      { ...task, workingDir: '~/工作 repo/' },
      { ...task, workingDir: path.join(project, 'child') },
      { ...task, workingDir: '.' },
      { ...task, workingDir: '~' },
      { ...task, workingDir: undefined },
      { ...task, enabled: false },
      { ...task, name: 'Other' },
    ];
    fs.writeFileSync(path.join(dir, 'cron-tasks.json'), JSON.stringify({ tasks }));
    vi.spyOn(process, 'cwd').mockReturnValue(project);
    process.argv.push('--here', '--name', 'check', '--status', 'enabled');

    expect(await list()).toEqual(tasks.slice(0, 2));
  });

  it('matches literal name fragments ignoring case and respecting status offline', async () => {
    fs.mkdirSync(dir);
    const tasks = [
      { name: '周报 [CCEM] Monday', enabled: true },
      { name: '[ccem] Tuesday', enabled: false },
      { name: '周报 CCEM', enabled: true },
      { id: '[ccem]', enabled: true },
      { name: '[ccem] 周五', enabled: true },
    ];
    const store = path.join(dir, 'cron-tasks.json');
    const original = JSON.stringify({ tasks });
    fs.writeFileSync(store, original);
    process.argv.push('--name', '[ccem]', '--status', 'enabled');

    expect(await list()).toEqual([tasks[0], tasks[4]]);
    expect(fs.readFileSync(store, 'utf8')).toBe(original);
  });

  it.each(['enabled', 'disabled'])('filters %s tasks offline without rewriting the store', async status => {
    fs.mkdirSync(dir);
    const tasks = [
      { id: 'a', enabled: true },
      { id: 'b', enabled: false },
      { id: 'c', enabled: true },
      { id: 'unknown' },
    ];
    const store = path.join(dir, 'cron-tasks.json');
    const original = JSON.stringify({ tasks });
    fs.writeFileSync(store, original);
    process.argv.push('--status', status);

    expect(await list()).toEqual(status === 'enabled' ? [tasks[0], tasks[2]] : [tasks[1]]);
    expect(fs.readFileSync(store, 'utf8')).toBe(original);
    expect(fs.readdirSync(dir)).toEqual(['cron-tasks.json']);
  });

  it('reads the local store without changing permissions or cleaning up a stale descriptor', async () => {
    fs.mkdirSync(dir);
    if (process.platform !== 'win32') fs.chmodSync(dir, 0o750);
    const mode = fs.statSync(dir).mode;
    const tasks = [{ id: 'cron-1', name: 'Daily check' }];
    fs.writeFileSync(path.join(dir, 'cron-tasks.json'), JSON.stringify({ tasks }));
    const descriptor = JSON.stringify({ endpoint: 'http://127.0.0.1:1234/rpc', token: 'fixture', pid: 999999999 });
    const control = path.join(dir, 'control.json');
    fs.writeFileSync(control, descriptor);
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('Process exited'), { code: 'ESRCH' });
    });
    vi.stubGlobal('fetch', vi.fn());

    expect(await list()).toEqual(tasks);
    expect(fetch).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(dir, 'config.json'))).toBe(false);
    expect(fs.statSync(dir).mode).toBe(mode);
    expect(fs.readFileSync(control, 'utf8')).toBe(descriptor);
  });
});
