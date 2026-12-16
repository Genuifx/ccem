import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  computeHostProof,
  createDeviceHello,
  deviceCompleteHandshake,
  fromBase64Url,
  generateKeyPair,
  hostAcceptHello,
  randomNonce,
  toBase64Url,
  verifyHostProof,
} from '../src/index.js';
import { buildVectors } from './generate-vectors.mjs';

const vectors = JSON.parse(fs.readFileSync(new URL('../test-vectors/e2ee-v1.json', import.meta.url), 'utf8'));

const handshake = () => {
  const hostStatic = generateKeyPair();
  const deviceStatic = generateKeyPair();
  const { hello, pending } = createDeviceHello({ deviceStatic });
  const host = hostAcceptHello({ hostStatic, hello });
  const device = deviceCompleteHandshake({ pending, ready: host.ready, hostStaticPublic: hostStatic.publicKey });
  return { hostStatic, deviceStatic, host: host.channel, device };
};

test('checked-in vectors match the implementation', () => {
  assert.deepEqual(buildVectors(), vectors);
});

test('base64url round-trips every length', () => {
  for (let len = 0; len < 70; len += 1) {
    const bytes = Uint8Array.from({ length: len }, (_, i) => (i * 37 + len) & 0xff);
    assert.deepEqual(fromBase64Url(toBase64Url(bytes)), bytes);
    assert.equal(toBase64Url(bytes), Buffer.from(bytes).toString('base64url'));
  }
  assert.throws(() => fromBase64Url('a+b'));
});

test('device and host derive matching keys and exchange messages both ways', () => {
  const { host, device } = handshake();
  for (let i = 0; i < 5; i += 1) {
    assert.deepEqual(host.open(device.seal({ i, from: 'device' })), { i, from: 'device' });
    assert.deepEqual(device.open(host.seal({ i, from: 'host', text: '中文' })), { i, from: 'host', text: '中文' });
  }
});

test('tampered ciphertext is rejected and poisons the channel', () => {
  const { host, device } = handshake();
  const sealed = fromBase64Url(device.seal({ ok: true }));
  sealed[3] ^= 1;
  assert.throws(() => host.open(toBase64Url(sealed)), /E2EE_DECRYPT_FAILED/);
  assert.throws(() => host.open(device.seal({ ok: true })), /E2EE_CHANNEL_FAILED/);
});

test('replayed frame is rejected', () => {
  const { host, device } = handshake();
  const first = device.seal({ n: 1 });
  host.open(first);
  assert.throws(() => host.open(first), /E2EE_DECRYPT_FAILED/);
});

test('skipped counter is rejected', () => {
  const { host, device } = handshake();
  device.seal({ n: 1 });
  assert.throws(() => host.open(device.seal({ n: 2 })), /E2EE_DECRYPT_FAILED/);
});

test('a relay impersonating the host (wrong static key) cannot complete the channel', () => {
  const realHost = generateKeyPair();
  const fakeHost = generateKeyPair();
  const { hello, pending } = createDeviceHello({ deviceStatic: generateKeyPair() });
  const fake = hostAcceptHello({ hostStatic: fakeHost, hello });
  const device = deviceCompleteHandshake({ pending, ready: fake.ready, hostStaticPublic: realHost.publicKey });
  assert.throws(() => device.open(fake.channel.seal({ type: 'auth-ok' })), /E2EE_DECRYPT_FAILED/);
});

test('host proof verifies only for the right key, nonce and origin', () => {
  const hostStatic = generateKeyPair();
  const relayEph = generateKeyPair();
  const nonce = randomNonce();
  const relayOrigin = 'https://relay.example.com';
  const proof = computeHostProof({ hostSecretKey: hostStatic.secretKey, relayEphemeralPublic: relayEph.publicKey, nonce, relayOrigin });
  const verify = (overrides) => verifyHostProof({ relayEphemeralSecret: relayEph.secretKey, hostPublicKey: hostStatic.publicKey, nonce, relayOrigin, proof, ...overrides });
  assert.equal(verify({}), true);
  assert.equal(verify({ hostPublicKey: generateKeyPair().publicKey }), false);
  assert.equal(verify({ nonce: randomNonce() }), false);
  assert.equal(verify({ relayOrigin: 'https://evil.example.com' }), false);
  assert.equal(verify({ proof: 'not-base64!' }), false);
});
