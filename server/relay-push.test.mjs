import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { once } from 'node:events';
import { connectFakeHost } from './test-support/fake-host.mjs';
import { OWNER_TOKEN, pairDevice, startRelay } from './test-support/relay-harness.mjs';

// The fake push service below uses a throwaway self-signed certificate.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const selfSignedCert = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccem-push-cert-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
    '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
  return { key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) };
};

const browserSubscription = (endpoint) => {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    endpoint,
    keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') },
  };
};

const startPushEndpoint = async (status = 201) => {
  const requests = [];
  const server = https.createServer(selfSignedCert(), (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      requests.push({ headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(status).end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { url: `https://127.0.0.1:${server.address().port}/push/abc`, requests, close: () => server.close() };
};

const pushFrame = (host, deviceIds, category = 'attention') => new Promise((resolve) => {
  const reqId = `p${Math.random()}`;
  const onMessage = (raw) => {
    const frame = JSON.parse(raw.toString());
    if (frame.t === 'result' && frame.reqId === reqId) {
      host.ws.off('message', onMessage);
      resolve(frame);
    }
  };
  host.ws.on('message', onMessage);
  host.sendRaw({ t: 'push', reqId, deviceIds, category, hostLabel: 'Studio' });
});

test('devices register a push subscription and the relay sends an encrypted, content-free push', async () => {
  const env = await startRelay();
  const endpoint = await startPushEndpoint();
  try {
    const host = await connectFakeHost({ relayOrigin: env.origin, ownerToken: OWNER_TOKEN });
    const phone = await pairDevice({ relayEnv: env, host });
    phone.close();
    // pushKey is advertised on resume.
    const { deviceClient } = await import('./test-support/relay-harness.mjs');
    const again = deviceClient({ relayOrigin: env.origin, hostId: host.hostId, hostPublicKey: host.hostPublicKey, credentials: phone.credentials, deviceKey: phone.deviceKey }).connect();
    await again.ready();
    assert.match(again.pushKey, /^[A-Za-z0-9_-]{80,}$/);
    assert.equal(await again.setPushSubscription({ endpoint: 'ftp://nope', keys: { p256dh: 'x', auth: 'y' } }), false);
    assert.equal(await again.setPushSubscription(browserSubscription(endpoint.url)), true);

    const result = await pushFrame(host, [phone.credentials.deviceId, 'd_unknown']);
    assert.equal(result.ok, true);
    assert.equal(result.sent, 1);
    assert.equal(endpoint.requests.length, 1);
    const [request] = endpoint.requests;
    assert.equal(request.headers['content-encoding'], 'aes128gcm');
    assert.match(request.headers.authorization, /^vapid t=/);
    assert.ok(!request.body.includes(Buffer.from('Studio')), 'push body is encrypted');

    // VAPID keys persist with private permissions.
    const vapidFile = path.join(env.dataDir, 'vapid.json');
    // Windows has no POSIX mode bits; the user profile's ACL covers it there.
    if (process.platform !== 'win32') assert.equal(fs.statSync(vapidFile).mode & 0o777, 0o600);
    else assert.ok(fs.existsSync(vapidFile));
    again.close();
    host.close();
  } finally {
    endpoint.close();
    await env.stop();
  }
});

test('push payload carries only category and host label; gone subscriptions are dropped', async () => {
  const sent = [];
  const env = await startRelay({ pushSend: async (subscription, payload) => {
    sent.push(JSON.parse(payload));
    if (subscription.endpoint.includes('gone')) throw Object.assign(new Error('gone'), { statusCode: 410 });
  } });
  try {
    const host = await connectFakeHost({ relayOrigin: env.origin, ownerToken: OWNER_TOKEN });
    const phone = await pairDevice({ relayEnv: env, host });
    await phone.setPushSubscription(browserSubscription('https://push.example.com/gone'));
    const bad = await pushFrame(host, [phone.credentials.deviceId], 'secret-category');
    assert.equal(bad.ok, false);
    const result = await pushFrame(host, [phone.credentials.deviceId], 'completed');
    assert.deepEqual(sent, [{ category: 'completed', hostLabel: 'Studio' }]);
    assert.equal(result.dropped, 1);
    assert.equal(env.relay.registry.getDevice(phone.credentials.deviceId).pushSubscription, null);
    // Another host cannot push to this device.
    const other = await connectFakeHost({ relayOrigin: env.origin, ownerToken: OWNER_TOKEN, label: 'other' });
    await phone.setPushSubscription(browserSubscription('https://push.example.com/ok'));
    const cross = await pushFrame(other, [phone.credentials.deviceId], 'attention');
    assert.equal(cross.sent, 0);
    phone.close();
    host.close();
    other.close();
  } finally {
    await env.stop();
  }
});
