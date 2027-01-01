import * as fsPromises from 'fs/promises';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, realpath, appendFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('fs/promises', { spy: true });

const model = 'claude-sonnet-4-5';
const timestamp = new Date().toISOString();
const tokens = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheCreationTokens: 0 };
const message = (id?: unknown, text = 'block 1') => ({
  type: 'assistant', timestamp,
  message: {
    id, model,
    usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 0 },
    content: [{ type: 'text', text }],
  },
});

describe('JSONL usage accounting', () => {
  let home: string;
  let project: string;
  let cachePath: string;
  let usage: typeof import('../usage.js');

  beforeEach(async () => {
    home = await realpath(await mkdtemp(join(tmpdir(), 'ccem-usage-test-')));
    project = join(home, '.ccem', 'agents', 'claude', 'projects', 'synthetic');
    vi.stubEnv('HOME', home);
    vi.stubEnv('CCEM_AGENT_HOME', join(home, '.ccem', 'agents'));
    cachePath = join(home, '.ccem', 'usage-cache.json');
    await mkdir(project, { recursive: true });
    await mkdir(join(home, '.ccem'), { recursive: true });
    vi.resetModules();
    vi.doMock('os', () => ({ homedir: () => home }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ [model]: {
        input_cost_per_token: 3e-6, output_cost_per_token: 15e-6,
        cache_read_input_token_cost: 0.3e-6, cache_creation_input_token_cost: 3.75e-6,
      } }),
    }));
    usage = await import('../usage.js');
  });

  afterEach(async () => {
    vi.doUnmock('os');
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });

  async function writeSession(rows: unknown[], name = 'session.jsonl') {
    const file = join(project, name);
    await writeFile(file, rows.map(row => typeof row === 'string' ? row : JSON.stringify(row)).join('\n') + '\n');
    return file;
  }

  async function readStats() {
    const writes = vi.mocked(fsPromises.writeFile);
    writes.mockClear();
    const result = await usage.getUsageStats();
    await vi.waitFor(() => expect(writes.mock.calls.some(([file]) => file === cachePath)).toBe(true));
    await Promise.all(writes.mock.results.map(result => result.value));
    // The production API saves asynchronously; wait before reading or removing its cache.
    await vi.waitFor(async () => {
      const cache = JSON.parse(await readFile(cachePath, 'utf8'));
      expect(cache.lastUpdated).toBeTruthy();
      expect(usage.getUsageStatsFromCache()?.total).toEqual(result.total);
    });
    return result;
  }

  async function waitForUsageCache() {
    await vi.waitFor(() => expect(usage.getUsageStatsFromCache()?.total.inputTokens).toBeGreaterThan(0));
  }

  it('ends today and week-to-date at the next local midnight, including cached reports', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2026, 11, 31, 12));
      const dates = [
        new Date(2026, 11, 26, 23, 59, 59, 999), // Saturday
        new Date(2026, 11, 27), // Sunday
        new Date(2026, 11, 31, 23, 59, 59, 999),
        new Date(2027, 0, 1),
      ];
      await writeSession(dates.map((date, i) => ({
        ...message(String(i)), timestamp: date.toISOString(),
      })));
      for (const stats of [await readStats(), usage.getUsageStatsFromCache()!]) {
        expect(stats.today.inputTokens).toBe(100);
        expect(stats.week.inputTokens).toBe(200);
        expect(stats.total.inputTokens).toBe(400);
        expect(stats.dailyHistory['2027-01-01'].inputTokens).toBe(100);
      }
      vi.setSystemTime(new Date(2027, 0, 1));
      expect(usage.getUsageStatsFromCache()?.week.inputTokens).toBe(300);
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts local calendar days including today across year and leap day boundaries', () => {
    expect(usage.usageDateRange({ days: '7' }, new Date(2026, 0, 1, 0, 5)))
      .toEqual({ since: '2025-12-26', until: '2026-01-01' });
    expect(usage.usageDateRange({ days: '2' }, new Date(2024, 2, 1, 23, 55)))
      .toEqual({ since: '2024-02-29', until: '2024-03-01' });
    expect(usage.usageDateRange({ days: '1' }, new Date(2026, 2, 8)))
      .toEqual({ since: '2026-03-08', until: '2026-03-08' });
  });

  it('rejects invalid day counts and conflicting date filters', () => {
    for (const days of ['', '0', '-2', '1.5', '7d', '1e3', '999999999']) {
      expect(() => usage.usageDateRange({ days })).toThrow('--days');
    }
    for (const flag of ['since', 'until']) {
      expect(() => usage.usageDateRange({ days: '7', [flag]: '2026-01-01' })).toThrow('--days');
    }
  });

  it('includes both local dates in both reports without trimming cached history', async () => {
    const rows = [
      new Date(2024, 1, 28, 23, 59, 59, 999), new Date(2024, 1, 29),
      new Date(2024, 2, 1, 23, 59, 59, 999), new Date(2024, 2, 2),
    ].map((time, i) => ({ ...message(String(i)), timestamp: time.toISOString() }));
    const other = message('other');
    other.message.model = 'other';
    await writeSession([...rows, { ...other, timestamp: rows[1].timestamp }]);
    const range = { since: '2024-02-29', until: '2024-03-01', model };
    const stats = await usage.getUsageStats(undefined, range);
    expect(stats.total.inputTokens).toBe(200);
    await waitForUsageCache();
    expect(usage.getUsageStatsFromCache()?.total.inputTokens).toBe(500);
    expect((await usage.getDailyModelUsage(range)).map(row => row.date)).toEqual([range.until, range.since]);
    await waitForUsageCache();
  });

  it('rejects invalid dates and inverted bounds before loading prices', async () => {
    await expect(usage.getDailyModelUsage({ since: '2025-02-29' })).rejects.toThrow('--since');
    await expect(usage.getDailyModelUsage({ until: '2025-2-1' })).rejects.toThrow('--until');
    await expect(usage.getDailyModelUsage({ since: '2025-03-01', until: '2025-02-28' })).rejects.toThrow('--until');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('filters both reports by normalized model without narrowing the cache', async () => {
    const dated = message('dated');
    dated.message.model = model + '-20250929';
    const other = message('other');
    other.message.model = model + '-extra';
    const file = await writeSession([message('base'), dated, other]);

    const stats = await usage.getUsageStats(undefined, { model });
    expect(stats.total.inputTokens).toBe(200);
    expect(stats.today).toEqual(stats.total);
    expect(stats.week).toEqual(stats.total);
    expect(Object.values(stats.dailyHistory)).toEqual([stats.total]);
    expect(stats.byModel).toEqual({ [model]: stats.total });
    await waitForUsageCache();
    expect(usage.getUsageStatsFromCache()?.total.inputTokens).toBe(300);

    await rm(file);
    expect(await usage.getDailyModelUsage({ model: dated.message.model })).toEqual([
      { date: usage.localDateKey(new Date(timestamp)), model, ...stats.total },
    ]);
    await waitForUsageCache();
    expect((await usage.getUsageStats(undefined, { model: 'missing' })).total.inputTokens).toBe(0);
    await waitForUsageCache();
  });

  it('uses cached prices offline without suppressing a subsequent online refresh', async () => {
    await writeSession([message('offline')]);
    await writeFile(join(home, '.ccem', 'model-prices.json'), JSON.stringify({
      [model]: { input_cost_per_token: 0.001, output_cost_per_token: 0.005 },
    }));
    const stats = await usage.getUsageStats(undefined, { offline: true });
    await waitForUsageCache();
    expect(stats.total).toMatchObject({ ...tokens, cost: 0.2 });
    expect(fetch).not.toHaveBeenCalled();
    await usage.loadPrices();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('refreshes cached estimates when prices change without losing archived usage', async () => {
    const file = await writeSession([message('repriced')]);
    const initial = await readStats();
    expect(initial.total.cost).toBeCloseTo(0.00069, 9);
    await writeFile(join(home, '.ccem', 'model-prices.json'), JSON.stringify({
      [model]: { input_cost_per_token: 0.001, output_cost_per_token: 0.005 },
    }));
    vi.mocked(fetch).mockClear();
    const rows = await usage.getDailyModelUsage({ offline: true });
    expect(rows).toMatchObject([{ model, ...tokens, cost: 0.2 }]);
    await vi.waitFor(() => expect(usage.getUsageStatsFromCache()?.total.cost).toBe(0.2));
    expect(fetch).not.toHaveBeenCalled();

    await rm(file);
    expect((await readStats()).total).toEqual(initial.total);
  });

  it('can report daily usage offline with no cached price file', async () => {
    await writeSession([message('offline')]);
    const rows = await usage.getDailyModelUsage({ offline: true });
    await waitForUsageCache();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ model, ...tokens });
    expect(rows[0].cost).toBeGreaterThan(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('groups deduplicated responses by local day and normalized model', async () => {
    const row = (id: string, hour: number, name: string) => ({
      ...message(id), timestamp: new Date(2026, 11, 21, hour, 30).toISOString(),
      message: { ...message(id).message, model: name },
    });
    const opus = 'claude-opus-5-6';
    await writeSession([
      row('a', 23, model), row('b', 24, model), row('b', 24, model),
      row('c', 24, model + '-20261221'), row('d', 24, opus),
    ]);
    const stats = await readStats();
    const rows = await usage.getDailyModelUsage();
    await Promise.all(vi.mocked(fsPromises.writeFile).mock.results.map(result => result.value));
    expect(rows).toHaveLength(3);
    expect(rows[0].date).toBe('2026-12-22');
    expect(rows).toContainEqual(expect.objectContaining({ date: '2026-12-22', model, inputTokens: 200 }));
    expect(rows).toContainEqual(expect.objectContaining({ date: '2026-12-22', model: opus, ...tokens }));
    expect(rows[2]).toMatchObject({ date: '2026-12-21', model, ...tokens });
    expect(rows.reduce((sum, row) => sum + row.cost, 0)).toBeCloseTo(stats.total.cost, 9);
  });

  it('adds decimal strings numerically and isolates invalid counters in fresh and legacy data', async () => {
    const mixed = { input_tokens: '100', output_tokens: 'oops', cache_read_input_tokens: -2, cache_creation_input_tokens: '4' };
    await writeSession([
      { ...message('a'), message: { ...message('a').message, usage: mixed } },
      message('b'),
    ]);
    const stats = await readStats();
    expect(stats.total).toMatchObject({ ...tokens, inputTokens: 200, cacheCreationTokens: 4 });
    expect(stats.total.cost).toBeCloseTo(0.001005, 9);
    const cache = JSON.parse(await readFile(cachePath, 'utf8'));
    cache.files[join(project, 'session.jsonl')].stats.entries[0].usage = {
      inputTokens: '100', outputTokens: 'oops', cacheReadTokens: -2, cacheCreationTokens: '4', cost: null,
    };
    await writeFile(cachePath, JSON.stringify(cache));
    expect(usage.getUsageStatsFromCache()?.total).toEqual(stats.total);
    expect((await readStats()).total).toEqual(stats.total);
  });

  it('splits fresh and cached usage at local midnight across a year boundary', async () => {
    const midnight = new Date(2026, 0, 1);
    await writeSession([
      { ...message('before'), timestamp: new Date(midnight.getTime() - 1).toISOString() },
      { ...message('after'), timestamp: midnight.toISOString() },
    ]);
    const stats = await readStats();
    expect(stats.dailyHistory).toMatchObject({ '2025-12-31': tokens, '2026-01-01': tokens });
    expect(usage.getUsageStatsFromCache()?.dailyHistory).toEqual(stats.dailyHistory);
    expect(stats.total.inputTokens).toBe(200);
  });

  it('counts two content blocks of one response once in every aggregate and the cache', async () => {
    await writeSession([message('msg_same'), message('msg_same', 'block 2')]);
    const stats = await readStats();
    for (const total of [stats.total, stats.today, stats.week, stats.byModel[model], stats.dailyHistory[usage.localDateKey(new Date(timestamp))]]) {
      expect(total).toMatchObject(tokens);
      expect(total.cost).toBeCloseTo(0.00069, 10);
    }
    expect((await readStats()).total).toEqual(stats.total);
  });

  it('replaces a partial usage snapshot with the final snapshot, including cached reparses', async () => {
    const partial = message('msg_partial');
    partial.message.usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    await writeSession([partial]);
    expect((await readStats()).total.inputTokens).toBe(0);
    await writeSession([partial, message('msg_partial')]);
    const stats = await readStats();
    expect(stats.total).toMatchObject(tokens);
    expect(stats.total.cost).toBeCloseTo(0.00069, 10);
  });

  it('counts distinct response IDs even with identical usage', async () => {
    await writeSession([message('msg_a'), message('msg_b')]);
    expect((await readStats()).total.inputTokens).toBe(200);
  });

  it('keeps per-line accounting for missing, empty, or non-string IDs', async () => {
    await writeSession([undefined, undefined, '', '', 123, 123].map(id => message(id)));
    expect((await readStats()).total.inputTokens).toBe(600);
  });

  it('does not let ignored rows consume a response ID', async () => {
    await writeSession([
      '{invalid json',
      { ...message('msg_a'), type: 'user' },
      { type: 'assistant', message: { id: 'msg_a', model } },
      message('msg_a'), message('msg_a', 'block 2'),
    ]);
    expect((await readStats()).total.inputTokens).toBe(100);
  });

  it('scopes response IDs to each file', async () => {
    await writeSession([message('msg_same'), message('msg_same')]);
    await writeSession([message('msg_same')], 'another-session.jsonl');
    expect((await readStats()).total.inputTokens).toBe(200);
  });

  it('reparses an appended file without recounting the original response', async () => {
    await writeSession([message('msg_a')]);
    await readStats();
    await writeSession([message('msg_a'), message('msg_a', 'block 2'), message('msg_b')]);
    expect((await readStats()).total.inputTokens).toBe(200);
  });

  it('rejects version 1 cache in both readers and recomputes unchanged files', async () => {
    const file = await writeSession([message('msg_same'), message('msg_same', 'block 2')]);
    const meta = await stat(file);
    const inflated = { timestamp, model, usage: { ...tokens, cost: 0.00069 } };
    await writeFile(cachePath, JSON.stringify({
      version: 1, lastUpdated: timestamp,
      files: { [file]: { meta: { mtime: meta.mtimeMs, size: meta.size }, stats: { entries: [inflated, inflated] } } },
    }));
    const initial = usage.getUsageStatsFromCache();
    const stats = await readStats();
    expect(initial).toBeNull();
    expect(stats.total.inputTokens).toBe(100);
    expect(JSON.parse(await readFile(cachePath, 'utf8')).version).toBe(4);
  });

  async function writeOfficial(rows: unknown[], name = 'session.jsonl') {
    const dir = join(home, '.claude', 'projects', 'synthetic');
    await mkdir(dir, { recursive: true });
    const file = join(dir, name);
    await writeFile(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    return file;
  }

  it('upgrades version 3 without losing retained history and refreshes missing identities', async () => {
    const live = await writeSession([message('copied')]);
    const archived = await writeSession([message('archived')], 'archived.jsonl');
    await readStats();
    const legacy = JSON.parse(await readFile(cachePath, 'utf8'));
    legacy.version = 3;
    for (const file of [live, archived]) {
      delete legacy.files[file].stats.entries[0].messageId;
    }
    await writeFile(cachePath, JSON.stringify(legacy));
    await rm(archived);
    await writeOfficial([message('copied')]);
    expect(usage.getUsageStatsFromCache()?.total.inputTokens).toBe(200);
    expect((await readStats()).total.inputTokens).toBe(200);
    expect((await readStats()).total.inputTokens).toBe(200);
    // A retained legacy entry must gain its identity if its unchanged source returns.
    const restored = await writeSession([message('archived')], 'archived.jsonl');
    const current = JSON.parse(await readFile(cachePath, 'utf8'));
    const meta = await stat(restored);
    current.files[archived].meta = { mtime: meta.mtimeMs, size: meta.size };
    await writeFile(cachePath, JSON.stringify(current));
    await writeOfficial([message('archived')], 'archived.jsonl');
    expect((await readStats()).total.inputTokens).toBe(200);
    expect(JSON.parse(await readFile(cachePath, 'utf8')).version).toBe(4);
  });

  it('reads both live profiles, unions copied history, and preserves the source data', async () => {
    const isolated = await writeSession([message('copied'), message('ccem-only')]);
    const official = await writeOfficial([message('copied'), message('official-only')]);
    const original = await Promise.all([isolated, official].map(file => readFile(file, 'utf8')));
    const stats = await readStats();
    expect(stats.total.inputTokens).toBe(300);
    expect(await Promise.all([isolated, official].map(file => readFile(file, 'utf8')))).toEqual(original);
    for (const [file, id] of [[isolated, 'ccem-new'], [official, 'official-new']]) {
      await appendFile(file, JSON.stringify(message(id)) + '\n');
    }
    expect((await readStats()).total.inputTokens).toBe(500);
    await rm(official);
    expect((await readStats()).total.inputTokens).toBe(500);
    await expect(stat(join(home, '.ccem', 'agents', 'claude', '.claude.json'))).rejects.toThrow();
  });

  it('uses the latest snapshot across profiles without collapsing unrelated sessions', async () => {
    const partial = message('copied');
    partial.message.usage.input_tokens = 10;
    await writeSession([partial]);
    const official = await writeOfficial([partial]);
    expect((await readStats()).total.inputTokens).toBe(10);
    await appendFile(official, JSON.stringify({ ...message('copied'), timestamp: new Date(Date.parse(timestamp) + 1000).toISOString() }) + '\n');
    expect((await readStats()).total.inputTokens).toBe(100);
    await writeOfficial([message('copied')], 'other.jsonl');
    expect((await readStats()).total.inputTokens).toBe(200);
  });

  it('deduplicates idless copies as a multiset, preserving repeated original rows', async () => {
    await writeSession([message(), message()]);
    await writeOfficial([message(), message(), message()]);
    expect((await readStats()).total.inputTokens).toBe(300);
  });

  it('does not confuse equal idless usage with identical messages', async () => {
    await writeSession([message(undefined, 'ccem content')]);
    await writeOfficial([message(undefined, 'official content')]);
    expect((await readStats()).total.inputTokens).toBe(200);
  });

  it('deduplicates exact idless copies even when their timestamp is missing', async () => {
    const { timestamp: _timestamp, ...row } = message();
    await writeSession([row]);
    await writeOfficial([row]);
    expect((await readStats()).total.inputTokens).toBe(100);
  });

  it('ignores unfinished live JSONL rows until their newline arrives', async () => {
    const file = await writeOfficial([]);
    await writeFile(file, JSON.stringify(message('native')));
    expect((await readStats()).total.inputTokens).toBe(0);
    await appendFile(file, '\n');
    expect((await readStats()).total.inputTokens).toBe(100);
  });

  it('includes subagent transcripts from both profiles', async () => {
    await mkdir(join(project, 'session', 'subagents'), { recursive: true });
    await writeSession([message('agent')], 'session/subagents/agent-a.jsonl');
    await writeOfficial([message('native')]);
    expect((await readStats()).total.inputTokens).toBe(200);
  });

  it.skipIf(process.platform === 'win32')('retains previous usage if a source temporarily becomes unreadable', async () => {
    const file = await writeOfficial([message('native')]);
    expect((await readStats()).total.inputTokens).toBe(100);
    await appendFile(file, JSON.stringify(message('new')) + '\n');
    await chmod(file, 0);
    try {
      expect((await readStats()).total.inputTokens).toBe(100);
    } finally { await chmod(file, 0o600); }
    expect((await readStats()).total.inputTokens).toBe(200);
  });
});
