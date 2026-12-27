import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import { stop as stopEsbuild } from 'esbuild';
import { createHermesHarness } from './helpers/hermes-dom-harness.mjs';

let harness;
let temp;
let dom;
let root;
let container;
let intervalCallbacks;
let invokeCalls;
let current;
let handler;

const source = { accountRef: 'bot-account-reference-one' };
const connection = (patch = {}) => ({ accountRef: source.accountRef, platform: 'custom-transport', label: 'Transport one', configuredFields: [], enabled: true, state: 'running', pending: [], ...patch });
const snapshot = (patch = {}) => ({ installer: { state: 'installed', version: 'fixture-v1', downloadedBytes: 0, totalBytes: null, retryable: false },
  gateway: { state: 'ready', platforms: [] }, connections: [], routes: [], operations: [], deliveries: [], workspaces: [], ...patch });

test.before(async () => { ({ temp, dom, harness } = await createHermesHarness()); });
test.beforeEach(() => {
  invokeCalls = [];
  intervalCallbacks = [];
  handler = async () => structuredClone(current);
  globalThis.__hermesInvoke = async (name, args) => { invokeCalls.push({ name, args }); return handler(name, args); };
  dom.window.setInterval = (callback) => { intervalCallbacks.push(callback); return intervalCallbacks.length; };
  dom.window.clearInterval = (id) => { intervalCallbacks[id - 1] = null; };
  container = document.body;
});
test.afterEach(async () => {
  if (root) await harness.act(async () => root.unmount());
  root = null;
  container.innerHTML = '';
});
test.after(async () => { dom.window.close(); await fs.rm(temp, { recursive: true, force: true }); stopEsbuild(); });

async function settle() { await harness.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); }
async function mount(wholePage = false) {
  root = harness.mount(container.appendChild(document.createElement('main')), wholePage);
  await settle(); await settle(); await settle();
}
async function click(node) {
  assert.ok(node, 'click target exists');
  await harness.act(async () => { node.click(); await new Promise((resolve) => setTimeout(resolve, 0)); });
}
async function poll() { await harness.act(async () => { for (const callback of intervalCallbacks) callback?.(); }); await settle(); }
const button = (label) => [...container.querySelectorAll('button')].find((node) => node.textContent === label);

const chat = (patch = {}) => ({ kind: 'chat', id: 'chat-one', accountRef: source.accountRef, routeId: 'route-one', generation: 1, title: 'Renew the server?',
  preview: 'latest reply', model: 'chat-model', messageCount: 4, updatedAt: 2000, userName: 'Ada', userId: 'actual-user', chatType: 'dm', ...patch });
const task = (patch = {}) => ({ kind: 'task', id: 'native-one', accountRef: source.accountRef, title: 'Ship it', bound: true, available: true, status: 'ready',
  provider: 'codex', providerSessionId: 'provider-one', codexIsolated: false, projectDir: '/projects/one', envName: 'main', updatedAt: 1000, ...patch });
function withSessions(sessions, messages = {}, taskMessages = null) {
  handler = async (name, args) => {
    if (name === 'hermes_sessions') return structuredClone(sessions.current);
    if (name === 'hermes_chat_messages') return [{ msgType: 'user', content: [{ type: 'text', text: messages[args.sessionId] ?? 'hello' }], segmentIndex: 0, isCompactBoundary: false }];
    if (name === 'get_conversation_detail') return { messages: taskMessages ?? [{ msgType: 'user', content: [{ type: 'text', text: `task ${args.sessionId}` }], segmentIndex: 0, isCompactBoundary: false }], segments: [] };
    return structuredClone(current);
  };
}
const paneText = () => container.querySelector('[data-transcript="ready"]')?.textContent;
const sessionRow = (key) => container.querySelector(`[data-hermes-session="${key}"]`);

test('a bot shows its chats and CCEM sessions, opens the latest one and rereads it only on new activity', async () => {
  current = snapshot({ connections: [connection()] });
  const sessions = { current: [chat(), task(), chat({ id: 'stranger', accountRef: 'removed-bot' })] };
  withSessions(sessions);
  await mount();
  assert.equal(container.querySelector(`[data-hermes-connection="${source.accountRef}"]`).querySelectorAll('[data-hermes-session]').length, 2);
  assert.equal(container.querySelectorAll('[data-hermes-session]').length, 2, 'sessions of a removed bot are not shown');
  assert.equal(paneText(), 'hello');
  assert.equal(sessionRow('chat:route-one:1:chat-one').getAttribute('aria-current'), 'true');
  const reads = () => invokeCalls.filter((call) => call.name === 'hermes_chat_messages');
  assert.deepEqual(reads()[0].args, { routeId: 'route-one', generation: 1, sessionId: 'chat-one' });
  await poll();
  assert.equal(reads().length, 1, 'an unchanged chat is not reread');
  sessions.current = [chat({ updatedAt: 3000 }), task()];
  await poll();
  assert.equal(reads().length, 2);

  await click(sessionRow('task:native-one')); await settle();
  assert.equal(paneText(), 'task provider-one');
  sessions.current = [chat({ updatedAt: 9000 }), task()];
  await poll();
  assert.equal(paneText(), 'task provider-one', 'newer activity elsewhere never switches the open session');
  sessions.current = [chat({ updatedAt: 9000 })];
  await poll(); await settle();
  assert.equal(paneText(), 'hello', 'a vanished session falls back to the latest one');
});

test('a CCEM session opens in Workspace, and a closed one says so instead of offering it', async () => {
  current = snapshot({ connections: [connection()] });
  const sessions = { current: [task()] };
  withSessions(sessions);
  const links = [];
  globalThis.__openSessionLink = (link) => links.push(link);
  await mount(true);
  await click(container.querySelector('[data-hermes-open-workspace]'));
  assert.equal(links.length, 1);
  const link = new URL(links[0]);
  assert.equal(link.searchParams.get('id'), 'native-one');
  assert.equal(link.searchParams.get('idKind'), 'runtime');
  assert.equal(link.searchParams.get('source'), 'codex');
  sessions.current = [task({ available: false, provider: null, providerSessionId: null, updatedAt: 5000 })];
  await poll(); await settle();
  assert.ok(container.querySelector('[data-hermes-open-workspace]') === null);
  assert.ok(container.textContent.includes('hermes.sessionClosed'));
  withSessions(sessions, {}, []);
  sessions.current = [task({ status: 'stopped', updatedAt: 6000 })];
  await poll(); await settle();
  assert.ok(container.textContent.includes('hermes.sessionRecordMissing'), 'a cleaned-up transcript is not called empty');
});

test('activity and component stay one click away while a session is open', async () => {
  current = snapshot({ connections: [connection()] });
  withSessions({ current: [chat()] });
  await mount(true);
  assert.ok(button('hermes.existingConnections') === undefined);
  await click(container.querySelector('[data-hermes-overview]'));
  assert.ok(container.querySelector('[data-hermes-session-pane]') === null);
  assert.ok(button('hermes.existingConnections'));
  await poll();
  assert.ok(button('hermes.existingConnections'), 'polling does not leave the overview');
});

test('a failed chat read is reported in place and recovers with the next activity', async () => {
  current = snapshot({ connections: [connection()] });
  const sessions = { current: [chat()] };
  withSessions(sessions);
  const ready = handler;
  handler = async (name, args) => { if (name === 'hermes_chat_messages') throw 'chat busy'; return ready(name, args); };
  await mount();
  assert.equal(container.querySelector('[data-hermes-session-pane] [role=alert]').textContent, 'chat busy');
  handler = ready;
  sessions.current = [chat({ updatedAt: 4000 })];
  await poll(); await settle();
  assert.ok(container.querySelector('[data-hermes-session-pane] [role=alert]') === null);
  assert.equal(paneText(), 'hello');
});

test('a custom avatar can be reset, and WeCom explains why name and avatar are set here', async () => {
  current = snapshot({ connections: [connection({ platform: 'wecom', label: 'wecom', customAvatar: true })] });
  await mount();
  await click(container.querySelector(`[data-hermes-open="${source.accountRef}"]`)); await settle();
  const drawer = container.querySelector(`[data-hermes-drawer="${source.accountRef}"]`);
  assert.ok(drawer.querySelector('[data-hermes-identity-hint]'));
  assert.ok(drawer.querySelector('[data-hermes-avatar-change]'));
  await click(drawer.querySelector('[data-hermes-avatar-reset]'));
  assert.deepEqual(invokeCalls.find((call) => call.args?.action === 'setBotAvatar').args.payload, { accountRef: source.accountRef, avatarDataUrl: null });
  current.connections[0] = connection({ platform: 'wecom', label: 'My bot', customAvatar: true });
  await poll();
  assert.ok(drawer.querySelector('[data-hermes-identity-hint]') === null);
});
