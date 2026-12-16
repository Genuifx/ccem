// Relay-visible outer frames (plan §6.1). Everything inside `d` after the
// handshake is ciphertext the relay cannot read.
import { MAX_FRAME_BYTES } from './limits.js';

export const CLOSE_CODES = Object.freeze({
  NORMAL: 1000,
  BAD_CREDENTIALS: 4401,
  DEVICE_REVOKED: 4403,
  HOST_OFFLINE: 4404,
  PEER_GONE: 4408,
  SUPERSEDED: 4409,
  FRAME_TOO_LARGE: 4413,
  RATE_LIMITED: 4429,
  PROTOCOL_ERROR: 4400,
});

export const HOST_PATH = '/v1/host';
export const CLIENT_PATH = '/v1/client';
export const APP_PATH = '/app/';

export const HOST_HEADERS = Object.freeze({
  hostKey: 'x-ccem-host-key',
  hostLabel: 'x-ccem-host-label',
  protocol: 'x-ccem-relay-protocol',
});

/** relay → host */
export const RELAY_TO_HOST = Object.freeze([
  'challenge', 'hello-ack', 'open', 'data', 'closed', 'invite-created', 'result', 'ping', 'pong',
]);
/** host → relay */
export const HOST_TO_RELAY = Object.freeze([
  'proof', 'data', 'close', 'invite-create', 'pair-commit', 'device-revoke', 'push', 'ping', 'pong',
]);
/** client → relay */
export const CLIENT_TO_RELAY = Object.freeze(['auth', 'data', 'push-subscribe', 'ping', 'pong']);
/** relay → client */
export const RELAY_TO_CLIENT = Object.freeze(['auth-ok', 'data', 'presence', 'push-subscribed', 'ping', 'pong']);

const byteLength = (text) => (typeof Buffer !== 'undefined' ? Buffer.byteLength(text, 'utf8') : new TextEncoder().encode(text).length);

export const encodeFrame = (frame) => {
  const text = JSON.stringify(frame);
  if (byteLength(text) > MAX_FRAME_BYTES) throw new Error('FRAME_TOO_LARGE');
  return text;
};

/**
 * Parse a text frame and check its `t` against the allowed set.
 * Returns `{ ok: true, frame }` or `{ ok: false, code, reason }`.
 */
export const parseFrame = (raw, allowedTypes) => {
  const text = typeof raw === 'string' ? raw : raw?.toString?.('utf8');
  if (typeof text !== 'string') return { ok: false, code: CLOSE_CODES.PROTOCOL_ERROR, reason: 'not_text' };
  if (byteLength(text) > MAX_FRAME_BYTES) return { ok: false, code: CLOSE_CODES.FRAME_TOO_LARGE, reason: 'too_large' };
  let frame;
  try {
    frame = JSON.parse(text);
  } catch {
    return { ok: false, code: CLOSE_CODES.PROTOCOL_ERROR, reason: 'bad_json' };
  }
  if (!frame || typeof frame !== 'object' || Array.isArray(frame) || typeof frame.t !== 'string') {
    return { ok: false, code: CLOSE_CODES.PROTOCOL_ERROR, reason: 'bad_shape' };
  }
  if (allowedTypes && !allowedTypes.includes(frame.t)) {
    return { ok: false, code: CLOSE_CODES.PROTOCOL_ERROR, reason: `unexpected_${frame.t}` };
  }
  return { ok: true, frame };
};

/** Accept http(s) relay URLs only and reduce them to an origin. */
export const normalizeRelayOrigin = (value) => {
  const url = new URL(String(value).trim());
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('relay URL must be http(s)');
  return url.origin;
};

export const relayWebSocketUrl = (relayOrigin, path) => {
  const url = new URL(path, normalizeRelayOrigin(relayOrigin));
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
};
