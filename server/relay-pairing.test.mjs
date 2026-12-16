import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { CLOSE_CODES, generateKeyPair } from '@ccem/relay-protocol';
import { connectFakeHost } from './test-support/fake-host.mjs';
import { OWNER_TOKEN, deviceClient, pairDevice, rawClient, startRelay, waitForClose } from './test-support/relay-harness.mjs';

const withRelay = (fn, options) => async () => {
  const env = await startRelay(options);
  try {
    await fn(env);
  } finally {
    await env.stop();
  }
};

test('pair, call, then resume with stored credentials', withRelay(async (env) => {
  const host = await connectFakeHost({ relayOrigin: env.origin, ownerToken: OWNER_TOKEN, onRpc: (method, params) => ({ method, params }) });
  let paired;
  const invite = await host.createInvite();
  const phone = deviceClient({
    relayOrigin: env.origin,
    hostId: host.hostId,
    hostPublicKey: host.hostPublicKey,
    invite: { ...invite, label: 'iPhone' },
    onPaired: (credentials) => { paired = credentials; },
  }).connect();
  const info = await phone.ready();
  assert.equal(info.hostLabel, 'Fake Host');
  assert.ok(paired.deviceId.startsWith('d_'));
  assert.deepEqual(await phone.call('ccem.health', { secret: 'session text' }), { method: 'ccem.health', params: { secret: 'session text' } });
  phone.close();

  const again = deviceClient({ relayOrigin: env.origin, hostId: host.hostId, hostPublicKey: host.hostPublicKey, credentials: paired, deviceKey: phone.deviceKey }).connect();
  await again.ready();
  assert.equal((await again.call('x')).method, 'x');
  again.close();

  // The relay saw neither the pairing code nor RPC plaintext.
  const relayText = env.logs.join('\n') + JSON.stringify(env.relay.registry.snapshot());
  assert.ok(!relayText.includes(invite.pairingCode));
  assert.ok(!relayText.includes('session text'));
  host.close();
}));

test('wrong owner token is rejected before upgrade', withRelay(async (env) => {
  await assert.rejects(connectFakeHost({ relayOrigin: env.origin, ownerToken: 'wrong-token' }), (error) => error.status === 401);
}));

test('host that cannot prove its key for this relay origin is closed with 4401', withRelay(async (env) => {
  await assert.rejects(
    connectFakeHost({ relayOrigin: env.origin, ownerToken: OWNER_TOKEN, proofOrigin: 'https://other.example.com' }),
    (error) => error.code === CLOSE_CODES.BAD_CREDENTIALS,
  );
}));

test('expired invite is rejected', withRelay(async (env) => {
  const host = await connectFakeHost({ relayOrigin: env.origin, ownerToken: OWNER_TOKEN });
  const invite = await host.createInvite();
  await new Promise((resolve) => setTimeout(resolve, 80));
  const phone = deviceClient({ relayOrigin: env.origin, hostId: host.hostId, hostPublicKey: host.hostPublicKey, invite: { ...invite, label: 'x' } }).connect();
  assert.equal(await waitForClose(phone), CLOSE_CODES.BAD_CREDENTIALS);
  host.close();
}, { limits: { inviteTtlMs: 50 } }));

test('invite attempts are capped', withRelay(async (env) => {
  const host = await connectFakeHost({ relayOrigin: env.origin, ownerToken: OWNER_TOKEN });
  const invite = await host.createInvite();
  for (let i = 0; i < 2; i += 1) {
    const phone = deviceClient({ relayOrigin: env.origin, hostId: host.hostId, hostPublicKey: host.hostPublicKey, invite: { ...invite, pairingCode: 'wrong', label: 'x' } }).connect();
    assert.equal(await waitForClose(phone), CLOSE_CODES.BAD_CREDENTIALS);
  }
  const third = deviceClient({ relayOrigin: env.origin, hostId: host.hostId, hostPublicKey: host.hostPublicKey, invite: { ...invite, label: 'x' } }).connect();
  assert.equal(await waitForClose(third), CLOSE_CODES.BAD_CREDENTIALS);
  assert.equal(third.authError, undefined, 'relay rejected before reaching the host');
  host.close();
}, { limits: { inviteMaxAttempts: 2 } }));

test('a pending device whose socket closes before pair-commit leaves nothing behind', withRelay(async (env) => {
  const host = await connectFakeHost({ relayOrigin: env.origin, ownerToken: OWNER_TOKEN });
  const invite = await host.createInvite();
  let creds;
  const phone = deviceClient({ relayOrigin: env.origin, hostId: host.hostId, hostPublicKey: host.hostPublicKey, invite: { ...invite, pairingCode: 'wrong', label: 'x' } });
  const original = phone.handleMessage.bind(phone);
  phone.handleMessage = (text) => {
    const frame = JSON.parse(text);
    if (frame.t === 'auth-ok') creds = { deviceId: frame.deviceId, deviceSecret: frame.deviceSecret };
    original(text);
  };
  phone.connect();
  await waitForClose(phone);
  assert.ok(creds);
  assert.equal(env.relay.registry.getDevice(creds.deviceId), null);
  const resume = deviceClient({ relayOrigin: env.origin, hostId: host.hostId, hostPublicKey: host.hostPublicKey, credentials: creds }).connect();
  assert.equal(await waitForClose(resume), CLOSE_CODES.BAD_CREDENTIALS);
  host.close();
}));

test('revoking a device disconnects it immediately and blocks resume', withRelay(async (env) => {
  const host = await connectFakeHost({ relayOrigin: env.origin, ownerToken: OWNER_TOKEN });
  const phone = await pairDevice({ relayEnv: env, host });
  const closed = waitForClose(phone);
  const result = await host.revoke(phone.credentials.deviceId);
  assert.equal(result.ok, true);
  assert.equal(await closed, CLOSE_CODES.DEVICE_REVOKED);
  const resume = deviceClient({ relayOrigin: env.origin, hostId: host.hostId, hostPublicKey: host.hostPublicKey, credentials: phone.credentials, deviceKey: phone.deviceKey }).connect();
  assert.equal(await waitForClose(resume), CLOSE_CODES.DEVICE_REVOKED);
  host.close();
}));

test('a device of host A cannot reach host B', withRelay(async (env) => {
  const hostA = await connectFakeHost({ relayOrigin: env.origin, ownerToken: OWNER_TOKEN, label: 'A' });
  const hostB = await connectFakeHost({ relayOrigin: env.origin, ownerToken: OWNER_TOKEN, label: 'B' });
  const phone = await pairDevice({ relayEnv: env, host: hostA });
  const cross = deviceClient({ relayOrigin: env.origin, hostId: hostB.hostId, hostPublicKey: hostB.hostPublicKey, credentials: phone.credentials }).connect();
  assert.equal(await waitForClose(cross), CLOSE_CODES.BAD_CREDENTIALS);
  // Host B cannot inject into host A's connection either.
  const [connId] = hostA.conns.keys();
  hostB.sendRaw({ t: 'data', connId, d: 'forged' });
  hostB.sendRaw({ t: 'close', connId, code: 4403 });
  assert.equal((await phone.call('still-alive')).echo, 'still-alive');
  phone.close();
  hostA.close();
  hostB.close();
}));

test('oversized frames close the socket with 4413', withRelay(async (env) => {
  const host = await connectFakeHost({ relayOrigin: env.origin, ownerToken: OWNER_TOKEN });
  const phone = await pairDevice({ relayEnv: env, host });
  const closed = waitForClose(phone);
  phone.ws.send(JSON.stringify({ t: 'data', d: 'x'.repeat(1024 * 1024) }));
  assert.equal(await closed, CLOSE_CODES.FRAME_TOO_LARGE);
  host.close();
}));

test('unauthenticated client sockets time out', withRelay(async (env) => {
  const ws = rawClient(env.origin);
  const [code] = await once(ws, 'close');
  assert.equal(code, CLOSE_CODES.BAD_CREDENTIALS);
}, { limits: { unauthenticatedTimeoutMs: 100 } }));

test('foreign Origin is rejected at upgrade', withRelay(async (env) => {
  const ws = rawClient(env.origin, { Origin: 'https://evil.example.com' });
  const [, res] = await once(ws, 'unexpected-response');
  assert.equal(res.statusCode, 403);
}));

test('paired devices survive a relay restart', async () => {
  const first = await startRelay();
  const hostKey = generateKeyPair();
  const host = await connectFakeHost({ relayOrigin: first.origin, ownerToken: OWNER_TOKEN, hostKey });
  const phone = await pairDevice({ relayEnv: first, host });
  const devices = host.devices;
  phone.close();
  host.close();
  await first.stop();

  const port = Number(new URL(first.origin).port);
  const second = await startRelay({ dataDir: first.dataDir, port });
  try {
    const host2 = await connectFakeHost({ relayOrigin: second.origin, ownerToken: OWNER_TOKEN, hostKey });
    for (const [id, device] of devices) host2.devices.set(id, device);
    const resumed = deviceClient({ relayOrigin: second.origin, hostId: host2.hostId, hostPublicKey: host2.hostPublicKey, credentials: phone.credentials, deviceKey: phone.deviceKey }).connect();
    await resumed.ready();
    resumed.close();
    host2.close();
  } finally {
    await second.stop();
  }
});

test('same identity reconnecting supersedes the old host socket with 4409', withRelay(async (env) => {
  const hostKey = generateKeyPair();
  const first = await connectFakeHost({ relayOrigin: env.origin, ownerToken: OWNER_TOKEN, hostKey });
  const second = await connectFakeHost({ relayOrigin: env.origin, ownerToken: OWNER_TOKEN, hostKey });
  assert.equal((await first.closed).code, CLOSE_CODES.SUPERSEDED);
  assert.equal(env.relay.router.hosts.size, 1);
  second.close();
}));

test('device waits for an offline host and connects when it comes online', withRelay(async (env) => {
  const hostKey = generateKeyPair();
  const host = await connectFakeHost({ relayOrigin: env.origin, ownerToken: OWNER_TOKEN, hostKey });
  const phone = await pairDevice({ relayEnv: env, host });
  const devices = host.devices;
  const dropped = waitForClose(phone);
  host.close();
  assert.equal(await dropped, CLOSE_CODES.HOST_OFFLINE);

  const statuses = [];
  const waiting = deviceClient({ relayOrigin: env.origin, hostId: host.hostId, hostPublicKey: host.hostPublicKey, credentials: phone.credentials, deviceKey: phone.deviceKey, onStatus: (s) => statuses.push(s) }).connect();
  while (!statuses.includes('waiting-host')) await new Promise((resolve) => setTimeout(resolve, 10));
  const back = await connectFakeHost({ relayOrigin: env.origin, ownerToken: OWNER_TOKEN, hostKey });
  for (const [id, device] of devices) back.devices.set(id, device);
  await waiting.ready();
  assert.equal((await waiting.call('hi')).echo, 'hi');
  waiting.close();
  back.close();
}));

test('hello-ack reaches a reconnecting host before any open for waiting devices', withRelay(async (env) => {
  const hostKey = generateKeyPair();
  const host = await connectFakeHost({ relayOrigin: env.origin, ownerToken: OWNER_TOKEN, hostKey });
  const phone = await pairDevice({ relayEnv: env, host });
  const devices = host.devices;
  const dropped = waitForClose(phone);
  host.close();
  await dropped;
  const statuses = [];
  const waiting = deviceClient({ relayOrigin: env.origin, hostId: host.hostId, hostPublicKey: host.hostPublicKey, credentials: phone.credentials, deviceKey: phone.deviceKey, onStatus: (s) => statuses.push(s) }).connect();
  while (!statuses.includes('waiting-host')) await new Promise((resolve) => setTimeout(resolve, 10));
  const back = await connectFakeHost({ relayOrigin: env.origin, ownerToken: OWNER_TOKEN, hostKey });
  for (const [id, device] of devices) back.devices.set(id, device);
  await waiting.ready();
  const order = back.frames.map((f) => f.t).filter((t) => t === 'hello-ack' || t === 'open');
  assert.deepEqual(order.slice(0, 2), ['hello-ack', 'open']);
  waiting.close();
  back.close();
}));
