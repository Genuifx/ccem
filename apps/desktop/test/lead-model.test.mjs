import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

async function loadLeadModule(name) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-lead-model-'));
  const outfile = path.join(directory, `${name}.mjs`);
  await build({
    entryPoints: [path.resolve(import.meta.dirname, '..', 'src', 'components', 'lead', `${name}.ts`)],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
  });
  return import(pathToFileURL(outfile).href);
}

const loadLeadModel = () => loadLeadModule('leadModel');

const catalog = [
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
  { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'high', 'xhigh'], defaultEffort: 'high' },
];

function view(overrides = {}) {
  return {
    runtimeId: 'native-1', link: 'ccem://x', provider: 'agy', model: 'claude-sonnet-5-5', effort: 'low',
    envName: 'Antigravity', status: 'idle', isActive: true, title: null, projectDir: '/repo/app',
    updatedAt: '2026-12-12T00:00:00Z', ...overrides,
  };
}

test('session tones separate running, approval, idle, stopped and failed sessions', async () => {
  const { sessionTone } = await loadLeadModel();
  assert.equal(sessionTone('processing', true), 'running');
  assert.equal(sessionTone('initializing', true), 'running');
  assert.equal(sessionTone('waiting_permission', true), 'waiting');
  assert.equal(sessionTone('idle', true), 'idle');
  assert.equal(sessionTone('ready', true), 'idle');
  assert.equal(sessionTone('idle', false), 'stopped');
  assert.equal(sessionTone('interrupted', false), 'stopped');
  assert.equal(sessionTone('error', false), 'error');
});

test('model labels use catalog names and Claude environments', async () => {
  const { choiceLabel, sessionModelLabel } = await loadLeadModel();
  assert.equal(choiceLabel({ provider: 'agy', model: 'claude-sonnet-5-5', effort: 'low' }, catalog),
    'Antigravity · Claude Sonnet 5.5 · low');
  assert.equal(choiceLabel({ provider: 'agy', model: 'unknown-model', effort: null }, catalog), 'Antigravity · unknown-model');
  assert.equal(choiceLabel({ provider: 'claude', envName: 'work', effort: 'high' }, []), 'Claude · work · high');
  assert.equal(sessionModelLabel(view({ provider: 'claude', model: null, envName: 'work', effort: null }), catalog), 'Claude · work');
});

test('a running lead needs a restart only when the chosen model really differs', async () => {
  const { leadDiffersFromChoice } = await loadLeadModel();
  const running = view();
  assert.equal(leadDiffersFromChoice(running, { provider: 'agy', model: 'claude-sonnet-5-5', effort: 'low' }), false);
  assert.equal(leadDiffersFromChoice(running, { provider: 'agy', model: 'claude-sonnet-5-5', effort: 'high' }), true);
  assert.equal(leadDiffersFromChoice(running, { provider: 'agy', model: 'gemini-4-neon', effort: 'low' }), true);
  assert.equal(leadDiffersFromChoice(running, { provider: 'claude', envName: 'work' }), true);
  const claude = view({ provider: 'claude', model: null, envName: 'work', effort: null });
  assert.equal(leadDiffersFromChoice(claude, { provider: 'claude', envName: 'work', effort: null }), false);
  assert.equal(leadDiffersFromChoice(claude, { provider: 'claude', envName: 'home', effort: null }), true);
});

test('settings comparison treats empty and missing values alike', async () => {
  const { sameSettings } = await loadLeadModel();
  const base = {
    lead: { provider: 'agy', model: 'claude-sonnet-5-5', effort: 'low' },
    implementers: [{ provider: 'agy', model: 'gemini-4-neon', effort: 'high', envName: null }],
    reviewers: [{ provider: 'claude', envName: 'work' }],
  };
  assert.equal(sameSettings(base, structuredClone(base)), true);
  assert.equal(sameSettings(base, { ...base, reviewers: [{ provider: 'claude', envName: 'work', effort: '' }] }), true);
  assert.equal(sameSettings(base, { ...base, reviewers: [{ provider: 'claude', envName: 'home' }] }), false);
  const crossReview = { ...base, reviewers: [...base.reviewers, { provider: 'codex', model: null, effort: 'high' }] };
  assert.equal(sameSettings(base, crossReview), false, 'a second reviewer is a change');
  assert.equal(sameSettings(crossReview, { ...crossReview, reviewers: [...crossReview.reviewers].reverse() }), false,
    'the order is the user\'s: the first implementer is the default');

  const focused = { ...base, projects: ['/work/shop', '/work/blog'] };
  assert.equal(sameSettings(base, { ...base, projects: [] }), true, 'no projects either way');
  assert.equal(sameSettings(focused, structuredClone(focused)), true);
  assert.equal(sameSettings(focused, { ...base, projects: ['/work/blog', '/work/shop'] }), false, 'order is the user\'s');
  assert.equal(sameSettings(focused, { ...base, projects: ['/work/shop'] }), false);
});

test('the grouped model picker round-trips choices and keeps efforts that still fit', async () => {
  const { choiceKey, choiceFromKey, effortOptions } = await loadLeadModel();
  const agy = { provider: 'agy', model: 'gemini-4-neon', effort: 'high', envName: null };
  assert.equal(choiceKey(agy), 'agy:gemini-4-neon');
  assert.equal(choiceKey({ provider: 'claude', envName: 'work' }), 'claude:work');
  assert.equal(choiceKey({ provider: 'agy', model: ' ' }), null);
  assert.deepEqual(choiceFromKey('agy:gemini-4-neon', agy, catalog), agy);
  assert.equal(choiceFromKey('agy:claude-sonnet-5-5', agy, catalog).effort, 'high');
  // The new model lacks the old effort: fall back to its default.
  assert.deepEqual(choiceFromKey('agy:claude-sonnet-5-5', { ...agy, effort: 'xhigh' }, catalog),
    { provider: 'agy', model: 'claude-sonnet-5-5', envName: null, effort: 'medium' });
  assert.deepEqual(choiceFromKey('claude:work', agy, catalog),
    { provider: 'claude', envName: 'work', model: null, effort: null });
  assert.deepEqual(choiceFromKey('claude:home', { provider: 'claude', envName: 'work', effort: 'high' }, catalog),
    { provider: 'claude', envName: 'home', model: null, effort: 'high' });
  // Environment names may contain the separator.
  assert.equal(choiceFromKey('claude:team:eu', agy, catalog).envName, 'team:eu');
  // Codex: an empty model is its own configured default; efforts that fit Codex stay.
  const codexDefault = { provider: 'codex', model: null, envName: null, effort: 'high' };
  assert.equal(choiceKey(codexDefault), 'codex:');
  assert.equal(choiceKey({ provider: 'codex', model: 'gpt-5.6-terra' }), 'codex:gpt-5.6-terra');
  assert.deepEqual(choiceFromKey('codex:', agy, catalog), codexDefault);
  assert.equal(choiceFromKey('codex:', { ...agy, effort: 'max' }, catalog).effort, null);
  assert.equal(choiceFromKey('codex:gpt-5.6-terra', codexDefault, catalog).model, 'gpt-5.6-terra');
  assert.deepEqual(effortOptions(codexDefault, catalog, ['low']), ['minimal', 'low', 'medium', 'high', 'xhigh']);
  // With Codex's own model list, efforts follow the picked model.
  const codexList = [{ id: 'gpt-6-astra', name: 'GPT-6-Astra', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' }];
  assert.deepEqual(choiceFromKey('codex:gpt-6-astra', { ...codexDefault, effort: 'xhigh' }, catalog, codexList),
    { provider: 'codex', model: 'gpt-6-astra', envName: null, effort: 'medium' }, 'an effort the model lacks gives way to its default');
  assert.equal(choiceFromKey('codex:gpt-6-astra', codexDefault, catalog, codexList).effort, 'high');
  assert.deepEqual(effortOptions({ provider: 'codex', model: 'gpt-6-astra', effort: null }, catalog, [], codexList),
    ['low', 'medium', 'high']);

  assert.deepEqual(effortOptions(agy, catalog, ['low', 'medium']), ['low', 'high', 'xhigh']);
  assert.deepEqual(effortOptions({ provider: 'agy', model: 'gemini-4-neon', effort: 'max' }, catalog, []),
    ['low', 'high', 'xhigh', 'max']);
  assert.deepEqual(effortOptions({ provider: 'claude', envName: 'work', effort: null }, catalog, ['low', 'high']),
    ['low', 'high']);
});

test("every lead's sessions leave the sidebar tree, even under /private/tmp", async () => {
  const { leadDirKey, leadDirKeys, isLeadSession, withoutLeadSessions, withoutLeadNodes, leadEntriesFromOverview } =
    await loadLeadModule('leadSidebar');
  const key = leadDirKey('/tmp/ccem-lead-trial/lead/');
  assert.equal(key, '/tmp/ccem-lead-trial/lead');
  assert.equal(leadDirKey('/Users/Me/.ccem/lead'), '/users/me/.ccem/lead');
  assert.equal(leadDirKey(''), null);
  const keys = leadDirKeys([
    { notebookDir: '/tmp/ccem-lead-trial/lead' },
    { notebookDir: '/tmp/ccem-lead-trial/leads/3f9a1c2b' },
    { notebookDir: null },
  ]);
  assert.deepEqual([...keys], ['/tmp/ccem-lead-trial/lead', '/tmp/ccem-lead-trial/leads/3f9a1c2b']);
  const none = new Set();
  assert.equal(isLeadSession({ project: '/private/tmp/ccem-lead-trial/lead' }, keys), true);
  assert.equal(isLeadSession({ project: '/tmp/ccem-lead-trial/leads/3f9a1c2b' }, keys), true);
  assert.equal(isLeadSession({ project: '/tmp/ccem-lead-trial/lead/notes' }, keys), false);
  assert.equal(isLeadSession({ project: '/tmp/ccem-lead-trial/lead' }, none), false);

  const lead = { id: 'a', project: '/tmp/ccem-lead-trial/lead' };
  const fox = { id: 'f', project: '/tmp/ccem-lead-trial/leads/3f9a1c2b' };
  const worker = { id: 'b', project: '/repo/app' };
  const sessions = [lead, worker, fox];
  assert.deepEqual(withoutLeadSessions(sessions, keys), [worker]);
  const untouched = [worker];
  assert.equal(withoutLeadSessions(untouched, keys), untouched, 'same array when nothing is dropped');
  assert.equal(withoutLeadSessions(sessions, none), sessions);

  const leadNode = { project: lead.project, sessions: [lead] };
  const mixedNode = { project: 'agents', sessions: [lead, worker, fox] };
  const workerNode = { project: worker.project, sessions: [worker] };
  const filtered = withoutLeadNodes([leadNode, mixedNode, workerNode], keys);
  assert.deepEqual(filtered.map((node) => node.sessions.map((session) => session.id)), [['b'], ['b']]);
  assert.equal(filtered[1], workerNode);
  const clean = [workerNode];
  assert.equal(withoutLeadNodes(clean, keys), clean);

  const ask = { id: 'q', status: 'open' };
  assert.deepEqual(leadEntriesFromOverview({
    leads: [
      { id: 'default', name: '', avatar: 'owl', notebookDir: '/n', lead: { runtimeId: 'r', link: 'ccem://r' }, asks: [ask, ask] },
      { id: 'f', name: '狐狸', avatar: 'fox', notebookDir: '', lead: null, asks: [] },
    ],
  }), [
    { id: 'default', name: '', avatar: 'owl', runtimeId: 'r', link: 'ccem://r', notebookDir: '/n', openAsks: 2 },
    { id: 'f', name: '狐狸', avatar: 'fox', runtimeId: null, link: null, notebookDir: null, openAsks: 0 },
  ]);
});

test('leads are named after their avatar until the user names them', async () => {
  const { LEAD_AVATARS, DEFAULT_LEAD_AVATAR, avatarNameKey, leadAvatarKey, leadDisplayName, nameToStore, pickNewAvatar } =
    await loadLeadModule('leadAvatars');
  assert.equal(LEAD_AVATARS.length, new Set(LEAD_AVATARS).size, 'no duplicates');
  assert.equal(DEFAULT_LEAD_AVATAR, 'owl', 'matches DEFAULT_AVATAR in lead.rs');
  assert.equal(avatarNameKey('fox'), 'lead.avatarFox');
  assert.equal(avatarNameKey('who-knows'), 'lead.avatarOwl', 'unknown avatars fall back to the default');
  assert.equal(leadAvatarKey('robot'), 'robot');
  const t = (key) => ({ 'lead.avatarFox': '狐狸', 'lead.avatarOwl': '猫头鹰' })[key] ?? key;
  assert.equal(leadDisplayName({ name: '', avatar: 'fox' }, t), '狐狸');
  assert.equal(leadDisplayName({ name: '  ', avatar: 'owl' }, t), '猫头鹰');
  assert.equal(leadDisplayName({ name: 'CCEM 开发', avatar: 'fox' }, t), 'CCEM 开发');
  assert.equal(nameToStore('  CCEM   开发 ', 'fox', t), 'CCEM 开发');
  assert.equal(nameToStore('狐狸', 'fox', t), '', "the avatar's own name keeps following the avatar");
  assert.equal(nameToStore('', 'fox', t), '');
  assert.equal(nameToStore('狐狸', 'owl', t), '狐狸', "another avatar's name is a name");

  const used = LEAD_AVATARS.filter((avatar) => avatar !== 'frog');
  assert.equal(pickNewAvatar(used, () => 0.99), 'frog', 'the only one nobody wears');
  assert.equal(pickNewAvatar(['owl'], () => 0), 'fox');
  assert.equal(pickNewAvatar([...LEAD_AVATARS], () => 0.999), LEAD_AVATARS.at(-1), 'all worn: any of them');

  // Every avatar has a name in both languages.
  for (const lang of ['zh', 'en']) {
    const messages = JSON.parse(await fs.readFile(path.resolve(import.meta.dirname, '..', 'src', 'locales', `${lang}.json`), 'utf8'));
    for (const avatar of LEAD_AVATARS) {
      const name = messages.lead[avatarNameKey(avatar).slice('lead.'.length)];
      assert.ok(name, `${lang} names ${avatar}`);
    }
  }
});

test('focus projects are offered from favorites and recent folders, once each', async () => {
  const { projectPath, projectLabel, projectCandidates, followersOf } = await loadLeadModule('leadProjects');
  assert.equal(projectPath(' /work/shop/ '), '/work/shop');
  assert.equal(projectPath('/'), '/');

  const names = new Map([['/Users/me/work/shop', 'Shop']]);
  assert.deepEqual(projectLabel('/Users/me/work/shop/', names), { name: 'Shop', parent: '~/work' });
  assert.deepEqual(projectLabel('/srv/blog', names), { name: 'blog', parent: '/srv' });
  assert.deepEqual(projectLabel('/home/me/code/app', names), { name: 'app', parent: '~/code' });
  assert.deepEqual(projectLabel('/data', names), { name: 'data', parent: '/' });

  const favorites = [{ path: '/work/shop', name: 'Shop' }, { path: '/work/blog/' }];
  const recent = [{ path: '/work/blog', lastUsed: 'x' }, { path: '/work/api' }, { path: 'relative/dir' }, { path: '/work/shop' }];
  assert.deepEqual(projectCandidates(favorites, recent, []), ['/work/shop', '/work/blog', '/work/api']);
  assert.deepEqual(projectCandidates(favorites, recent, ['/work/shop/']), ['/work/blog', '/work/api'], 'chosen ones are not offered');
  const many = Array.from({ length: 30 }, (_, index) => ({ path: `/work/p${index}` }));
  assert.equal(projectCandidates([], many, []).length, 12, 'the menu stays short');

  const others = [
    { id: 'fox', name: '狐狸', avatar: 'fox', projects: ['/work/shop'] },
    { id: 'owl', name: '猫头鹰', avatar: 'owl', projects: ['/work/blog', '/work/shop/'] },
  ];
  assert.deepEqual(followersOf('/work/shop', others).map((lead) => lead.id), ['fox', 'owl']);
  assert.deepEqual(followersOf('/work/api', others), []);
});

test('focus projects take Windows paths, and leave a backslash alone elsewhere', async () => {
  const { projectPath, projectKey, projectLabel, projectCandidates, followersOf } = await loadLeadModule('leadProjects');
  assert.equal(projectPath(' C:\\work\\shop\\ '), 'C:\\work\\shop');
  assert.equal(projectPath('C:\\'), 'C:\\', 'a drive root stays absolute');
  assert.equal(projectPath('D:\\\\'), 'D:\\');
  assert.equal(projectPath('\\\\nas\\team\\'), '\\\\nas\\team');
  assert.equal(projectPath('/work/a\\'), '/work/a\\');
  assert.equal(projectKey('c:/Work/shop/'), projectKey('C:\\work\\shop'));
  assert.notEqual(projectKey('/work/Shop'), projectKey('/work/shop'));

  const names = new Map([[projectKey('C:\\work\\blog'), 'My blog']]);
  assert.deepEqual(projectLabel('C:\\Users\\me\\code\\shop', names), { name: 'shop', parent: '~\\code' });
  assert.deepEqual(projectLabel('c:/work/Blog', names), { name: 'My blog', parent: 'c:/work' });
  assert.deepEqual(projectLabel('C:\\data', names), { name: 'data', parent: 'C:\\' });
  assert.deepEqual(projectLabel('C:\\', names), { name: 'C:\\', parent: 'C:\\' });
  assert.deepEqual(projectLabel('\\\\nas\\team', names), { name: 'team', parent: '\\\\nas' });
  assert.deepEqual(projectLabel('/work/a\\b', names), { name: 'a\\b', parent: '/work' });

  const favorites = [{ path: 'C:\\work\\shop' }];
  const recent = [{ path: 'c:/work/shop/' }, { path: 'C:\\work\\blog' }, { path: 'work\\api' }, { path: 'C:work' }];
  assert.deepEqual(projectCandidates(favorites, recent, []), ['C:\\work\\shop', 'C:\\work\\blog']);
  assert.deepEqual(projectCandidates(favorites, recent, ['C:/Work/Shop']), ['C:\\work\\blog']);
  const others = [{ id: 'fox', name: 'Fox', avatar: 'fox', projects: ['C:\\work\\shop'] }];
  assert.deepEqual(followersOf('c:/work/shop', others).map((lead) => lead.id), ['fox']);
});

test('a model added to a role is one the role does not list yet, Codex first', async () => {
  const { nextChoice, choiceKey, MAX_ROLE_MODELS } = await loadLeadModel();
  assert.equal(MAX_ROLE_MODELS, 4, 'matches MAX_ROLE_MODELS in lead/settings.rs');
  const carbon = { provider: 'agy', model: 'gemini-4-carbon', effort: 'medium', envName: null };
  assert.equal(choiceKey(nextChoice([carbon], catalog, ['work'])), 'codex:');
  const codex = { provider: 'codex', model: null, envName: null, effort: null };
  assert.deepEqual(nextChoice([carbon, codex], catalog, ['work']),
    { provider: 'agy', model: 'claude-sonnet-5-5', envName: null, effort: 'medium' }, 'then catalog models, with their default effort');
  const everyAgy = catalog.map((item) => ({ provider: 'agy', model: item.id }));
  assert.equal(choiceKey(nextChoice([codex, ...everyAgy], catalog, ['work'])), 'claude:work', 'then Claude environments');
});

test('a role menu lists platforms in order and keeps a saved pick its lists no longer have', async () => {
  const { modelGroups } = await loadLeadModel();
  const envs = [{ name: 'GLM-5.4', iconHint: 'glm-5.4' }, { name: '3891' }];
  const codex = { models: [{ id: 'gpt-6-astra', name: 'GPT-6-Astra', efforts: ['low', 'high'] }], defaultName: 'Codex default' };
  const keys = (group) => group.options.map((option) => option.key);

  const lead = modelGroups({ provider: 'claude', envName: 'GLM-5.4', model: null, effort: null }, catalog, envs, null);
  assert.deepEqual(lead.map((group) => group.provider), ['agy', 'claude'], 'no Codex for the lead');
  assert.deepEqual(lead[1].options.map((option) => [option.key, option.iconHint]),
    [['claude:GLM-5.4', 'glm-5.4'], ['claude:3891', null]]);

  const worker = modelGroups({ provider: 'codex', model: 'gpt-6.3-astra', envName: null, effort: null }, catalog, envs, codex);
  assert.deepEqual(worker.map((group) => group.provider), ['agy', 'codex', 'claude'], 'Codex before the long environment list');
  assert.deepEqual(keys(worker[1]), ['codex:', 'codex:gpt-6-astra', 'codex:gpt-6.3-astra'], 'the saved model stays pickable');

  const disabled = modelGroups({ provider: 'claude', envName: 'Off-Env', model: null, effort: null }, [], envs, null);
  assert.deepEqual(disabled.map((group) => group.provider), ['claude'], 'empty platforms are left out');
  assert.deepEqual(keys(disabled[0]), ['claude:GLM-5.4', 'claude:3891', 'claude:Off-Env']);

  const unpicked = modelGroups({ provider: 'claude', envName: null, model: null, effort: null }, [], envs, null);
  assert.deepEqual(keys(unpicked[0]), ['claude:GLM-5.4', 'claude:3891'], 'nothing to keep before a pick');
});
