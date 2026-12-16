#!/usr/bin/env node
// End-to-end "fake phone": pairs with a real desktop through a real relay and
// walks the main path: pair → list → create → approve permission → send input
// (with an idempotent retry) → stop. Writes a JSON evidence log.
//
//   node server/scripts/relay-e2e-phone.mjs '<pairing link>' <project cwd> <out.json>
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import { RelayDeviceClient, generateKeyPair, parsePairingLink, randomToken, toBase64Url } from '@ccem/relay-protocol';

const [link, cwd, outFile = '.artifacts/relay/e2e-phone.json'] = process.argv.slice(2);
if (!link || !cwd) {
  console.error('usage: relay-e2e-phone.mjs <pairing link> <cwd> [out.json]');
  process.exit(2);
}

const log = [];
const step = (name, data) => {
  const entry = { at: new Date().toISOString(), step: name, ...data };
  log.push(entry);
  console.log(`[phone] ${name}`, JSON.stringify(data ?? {}).slice(0, 300));
};
const save = (extra = {}) => {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify({ log, ...extra }, null, 2)}\n`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rid = () => `e2e-${randomToken(9)}`;

const offer = parsePairingLink(link);
step('offer-parsed', { relayOrigin: offer.relayOrigin, hostId: offer.hostId, hostLabel: offer.hostLabel });
const deviceKey = generateKeyPair();
let credentials;
const client = new RelayDeviceClient({
  WebSocket,
  relayOrigin: offer.relayOrigin,
  hostId: offer.hostId,
  hostPublicKey: offer.hostPublicKey,
  deviceKey,
  invite: { inviteToken: offer.inviteToken, pairingCode: offer.pairingCode, label: 'E2E Phone' },
  onPaired: (creds) => { credentials = creds; },
  onStatus: (status, detail) => step('status', { status, detail }),
}).connect();

const call = async (method, params = {}) => {
  const started = Date.now();
  try {
    const result = await client.call(method, params, { timeoutMs: 60_000 });
    step(`rpc ${method}`, { ms: Date.now() - started, ok: true });
    return result;
  } catch (error) {
    step(`rpc ${method}`, { ms: Date.now() - started, ok: false, code: error.code, message: error.message });
    throw error;
  }
};

const events = [];
let cursor = 0;
const pullEvents = async (runtimeId) => {
  for (;;) {
    const page = await client.call('ccem.workspace.getEventPage', { runtimeId, afterSeq: cursor, limit: 100 });
    events.push(...page.events);
    cursor = page.next_cursor ?? (page.events.at(-1)?.seq ?? cursor);
    if (!page.has_more) return;
  }
};
const waitFor = async (runtimeId, label, predicate, timeoutMs = 180_000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await pullEvents(runtimeId);
    const found = events.find(predicate);
    if (found) {
      step(`saw ${label}`, { seq: found.seq, type: found.payload.type });
      return found;
    }
    await sleep(1000);
  }
  throw new Error(`timed out waiting for ${label}`);
};

try {
  const hostInfo = await client.ready();
  step('paired', { deviceId: credentials?.deviceId, hostLabel: hostInfo.hostLabel, hostVersion: hostInfo.hostVersion });

  await call('ccem.health');
  const listed = await call('ccem.workspace.listSessions', { limit: 20 });
  step('sessions-listed', { returned: listed.sessions.length, total: listed.total, titled: listed.sessions.filter((s) => s.title).length });
  const environments = await call('ccem.environment.list');
  const leaked = JSON.stringify(environments).match(/ANTHROPIC|base_?url|auth_?token|sk-/i);
  step('environments-listed', { names: environments.environments.map((e) => e.name), leakedSecretField: Boolean(leaked) });
  await call('ccem.workspace.listProjects');

  try {
    await client.call('ccem.environment.delete', { name: 'anything' });
    step('admin-method-denied', { denied: false });
  } catch (error) {
    step('admin-method-denied', { denied: error.code === -32601, code: error.code });
  }
  try {
    await client.call('ccem.workspace.sendInput', { runtimeId: 'x', text: 'no id' });
  } catch (error) {
    step('missing-client-request-id-rejected', { code: error.code });
  }

  const created = await call('ccem.workspace.createSession', {
    clientRequestId: rid(),
    provider: 'claude',
    cwd,
    permissionMode: 'safe',
    prompt: 'Use the Bash tool to run exactly this command: echo relay-e2e-ok > relay-e2e.txt && cat relay-e2e.txt . Then reply with one short sentence.',
  });
  const runtimeId = created.runtimeId;
  step('session-created', { runtimeId, status: created.status });

  const permission = await waitFor(runtimeId, 'permission_required', (e) => e.payload.type === 'permission_required');
  step('permission-requested', { requestId: permission.payload.request_id, tool: permission.payload.tool_name, input: permission.payload.input_summary });
  const approveId = rid();
  await call('ccem.workspace.respondPermission', { clientRequestId: approveId, runtimeId, requestId: permission.payload.request_id, approved: true });
  // Mobile networks retry: the same clientRequestId must replay, not re-run.
  const replay = await call('ccem.workspace.respondPermission', { clientRequestId: approveId, runtimeId, requestId: permission.payload.request_id, approved: true });
  step('permission-retry-replayed', { result: replay });
  await waitFor(runtimeId, 'permission_responded', (e) => e.payload.type === 'permission_responded' && e.payload.request_id === permission.payload.request_id);
  await waitFor(runtimeId, 'bash tool completed', (e) => e.payload.type === 'tool_use_completed' && /relay-e2e-ok/.test(`${e.payload.result_summary} ${e.payload.result_content ?? ''}`));
  await waitFor(runtimeId, 'first turn done', (e) => e.payload.type === 'lifecycle' && /turn_completed|idle|result/i.test(e.payload.stage));

  const inputId = rid();
  const input = { clientRequestId: inputId, runtimeId, text: 'Reply with exactly: second-turn-ok' };
  await call('ccem.workspace.sendInput', input);
  await call('ccem.workspace.sendInput', input);
  const prompt = await waitFor(runtimeId, 'user_prompt from phone', (e) => e.payload.type === 'user_prompt' && e.payload.text.includes('second-turn-ok'));
  step('prompt-origin', { origin: prompt.payload.origin ?? null, clientMessageId: prompt.payload.client_message_id });
  await waitFor(runtimeId, 'assistant reply', (e) => e.seq > prompt.seq && e.payload.type === 'assistant_chunk' && /second-turn-ok/.test(e.payload.text));
  await sleep(1500);
  await pullEvents(runtimeId);
  const promptCount = events.filter((e) => e.payload.type === 'user_prompt' && e.payload.text.includes('second-turn-ok')).length;
  step('send-input-deduplicated', { userPromptCount: promptCount });

  // Stop must interrupt a turn that is actually running.
  const beforeLong = cursor;
  await call('ccem.workspace.sendInput', { clientRequestId: rid(), runtimeId, text: 'Use the Bash tool to run exactly: sleep 45 && echo done-sleeping' });
  // Claude may treat sleep as safe (no prompt); approve only if it asks.
  const running = await waitFor(runtimeId, 'sleep running or permission', (e) => e.seq > beforeLong
    && ((e.payload.type === 'tool_use_started' && e.payload.raw_name === 'Bash') || e.payload.type === 'permission_required'));
  if (running.payload.type === 'permission_required') {
    await call('ccem.workspace.respondPermission', { clientRequestId: rid(), runtimeId, requestId: running.payload.request_id, approved: true });
  }
  const longPermission = running;
  await sleep(2000);
  const stopAt = Date.now();
  await call('ccem.workspace.stopSession', { clientRequestId: rid(), runtimeId });
  const interrupted = await waitFor(runtimeId, 'turn interrupted', (e) => e.seq > longPermission.seq && (
    (e.payload.type === 'lifecycle' && /interrupt|cancel|abort|stopped/i.test(e.payload.stage) && !/ignored|written|requested/.test(e.payload.stage))
    || e.payload.type === 'session_completed'
    || (e.payload.type === 'tool_use_completed' && !e.payload.success)
  ), 30_000);
  const finishedSleep = events.some((e) => e.payload.type === 'tool_use_completed' && /done-sleeping/.test(`${e.payload.result_summary} ${e.payload.result_content ?? ''}`));
  step('stop-interrupted-running-turn', { stage: interrupted.payload.stage ?? interrupted.payload.type, msAfterStop: Date.now() - stopAt, sleepFinished: finishedSleep });
  await sleep(2000);
  const after = await call('ccem.workspace.getSession', { runtimeId });
  step('session-after-stop', { status: after.status, isActive: after.isActive });

  save({ ok: true, runtimeId, deviceId: credentials?.deviceId, devicePublicKey: toBase64Url(deviceKey.publicKey), eventTypes: [...new Set(events.map((e) => e.payload.type))] });
  console.log('[phone] E2E OK');
} catch (error) {
  step('failed', { message: error.message, code: error.code });
  save({ ok: false });
  process.exitCode = 1;
} finally {
  client.close();
}
