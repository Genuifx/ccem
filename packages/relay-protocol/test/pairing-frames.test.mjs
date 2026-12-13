import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CLOSE_CODES,
  CLIENT_TO_RELAY,
  MAX_FRAME_BYTES,
  buildPairingLink,
  generateKeyPair,
  hostIdFromPublicKey,
  normalizeRelayOrigin,
  parseFrame,
  parsePairingLink,
  relayWebSocketUrl,
  toBase64Url,
} from '../src/index.js';

const offer = () => {
  const host = generateKeyPair();
  const hostPublicKey = toBase64Url(host.publicKey);
  return {
    relayOrigin: 'https://relay.example.com/some/path',
    hostId: hostIdFromPublicKey(hostPublicKey),
    hostLabel: 'MacBook',
    hostPublicKey,
    inviteToken: 'invite-token',
    pairingCode: 'pairing-code',
    expiresAt: Date.now() + 60_000,
  };
};

test('pairing link round-trips and keeps secrets in the fragment', () => {
  const input = offer();
  const link = buildPairingLink(input);
  const url = new URL(link);
  assert.equal(url.origin + url.pathname, 'https://relay.example.com/app/');
  assert.equal(url.search, '');
  assert.ok(!url.pathname.includes('pairing-code'));
  const parsed = parsePairingLink(link);
  assert.equal(parsed.relayOrigin, 'https://relay.example.com');
  assert.equal(parsed.pairingCode, 'pairing-code');
  assert.equal(parsed.hostId, input.hostId);
});

test('pairing link rejects host id that does not match the pinned key', () => {
  const input = offer();
  const link = buildPairingLink({ ...input, hostId: hostIdFromPublicKey(generateKeyPair().publicKey) });
  assert.throws(() => parsePairingLink(link), /PAIR_HOST_MISMATCH/);
});

test('pairing link rejects expired and malformed input', () => {
  assert.throws(() => parsePairingLink(buildPairingLink({ ...offer(), expiresAt: Date.now() - 1 })), /PAIR_EXPIRED/);
  assert.throws(() => parsePairingLink('https://relay.example.com/app/#pair=%%%'), /PAIR_MALFORMED/);
  assert.throws(() => parsePairingLink('https://relay.example.com/app/'), /PAIR_MALFORMED/);
});

test('frames parse with type allowlist and size cap', () => {
  assert.equal(parseFrame('{"t":"auth"}', CLIENT_TO_RELAY).ok, true);
  assert.equal(parseFrame('{"t":"open"}', CLIENT_TO_RELAY).reason, 'unexpected_open');
  assert.equal(parseFrame('[1]').ok, false);
  assert.equal(parseFrame('nope').reason, 'bad_json');
  const huge = JSON.stringify({ t: 'data', d: 'x'.repeat(MAX_FRAME_BYTES) });
  assert.equal(parseFrame(huge).code, CLOSE_CODES.FRAME_TOO_LARGE);
});

test('relay URLs normalize to origins and websocket URLs', () => {
  assert.equal(normalizeRelayOrigin('https://r.example.com/x?y=1'), 'https://r.example.com');
  assert.equal(relayWebSocketUrl('https://r.example.com', '/v1/host'), 'wss://r.example.com/v1/host');
  assert.equal(relayWebSocketUrl('http://127.0.0.1:8080', '/v1/client'), 'ws://127.0.0.1:8080/v1/client');
  assert.throws(() => normalizeRelayOrigin('ftp://x'));
});
