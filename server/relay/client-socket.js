// Device socket lifecycle: first-frame auth (invite or resume), then opaque
// forwarding of `data.d` to the owning host connection.
import crypto from 'node:crypto';
import {
  CLIENT_TO_RELAY,
  CLOSE_CODES,
  PROTOCOL_VERSION,
  parseFrame,
  randomToken,
} from '@ccem/relay-protocol';
import { validateSubscription } from './push.js';
import { hashSecret } from './registry-store.js';
import { createPeer } from './router.js';

const safeEqualHex = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length
  && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export const handleClientSocket = (relay, ws, { ip }) => {
  const { router, registry, invites, limits, logger } = relay;
  const peer = createPeer(ws, { maxSendBufferBytes: limits.maxSendBufferBytes });
  let conn = null;

  const authTimer = setTimeout(() => peer.close(CLOSE_CODES.BAD_CREDENTIALS, 'auth_timeout'), limits.unauthenticatedTimeoutMs);
  const reject = (code, reason) => {
    logger('FAIL', ip, `relay client rejected | reason=${reason}`);
    peer.close(code, reason);
  };

  const onAuth = (frame) => {
    clearTimeout(authTimer);
    if (frame.t !== 'auth' || frame.v !== PROTOCOL_VERSION || typeof frame.hostId !== 'string') {
      return reject(CLOSE_CODES.PROTOCOL_ERROR, 'expected_auth');
    }
    const hostId = frame.hostId;
    if (router.connsForHost(hostId).length >= limits.maxDeviceConnectionsPerHost) {
      return reject(CLOSE_CODES.RATE_LIMITED, 'too_many_connections');
    }
    const connId = randomToken(12);

    if (frame.mode === 'invite') {
      const invite = invites.consumeAttempt(hostId, frame.inviteToken);
      if (!invite) return reject(CLOSE_CODES.BAD_CREDENTIALS, 'bad_invite');
      if (!router.isHostOnline(hostId)) return reject(CLOSE_CODES.HOST_OFFLINE, 'host_offline');
      const deviceId = `d_${randomToken(12)}`;
      const deviceSecret = randomToken(32);
      conn = { peer, connId, hostId, deviceId, kind: 'invite', pending: true, inviteToken: frame.inviteToken, secretHash: hashSecret(deviceSecret), attached: false };
      peer.send({ t: 'auth-ok', deviceId, deviceSecret, hostOnline: true });
    } else if (frame.mode === 'resume') {
      const device = registry.getDevice(frame.deviceId);
      if (!device || device.hostId !== hostId) return reject(CLOSE_CODES.BAD_CREDENTIALS, 'unknown_device');
      if (device.revokedAt) return reject(CLOSE_CODES.DEVICE_REVOKED, 'revoked');
      if (!safeEqualHex(device.secretHash, hashSecret(frame.deviceSecret))) return reject(CLOSE_CODES.BAD_CREDENTIALS, 'bad_secret');
      registry.touchDevice(frame.deviceId);
      conn = { peer, connId, hostId, deviceId: frame.deviceId, kind: 'resume', pending: false, attached: false };
      peer.send({ t: 'auth-ok', hostOnline: router.isHostOnline(hostId), pushKey: relay.pushService?.publicKey ?? null });
    } else {
      return reject(CLOSE_CODES.PROTOCOL_ERROR, 'bad_mode');
    }
    relay.heartbeat.track(peer);
    router.addConn(conn);
  };

  ws.on('message', (raw, isBinary) => {
    peer.lastSeenAt = Date.now();
    const parsed = parseFrame(isBinary ? null : raw, CLIENT_TO_RELAY);
    if (!parsed.ok) return peer.close(parsed.code, parsed.reason);
    const frame = parsed.frame;
    if (!conn) return onAuth(frame);
    if (frame.t === 'data') return void router.toHost(conn, frame.d);
    if (frame.t === 'ping') return void peer.send({ t: 'pong' });
    if (frame.t === 'push-subscribe') {
      const result = validateSubscription(frame.subscription);
      if (conn.pending || !result.ok) return void peer.send({ t: 'push-subscribed', ok: false });
      registry.setPushSubscription(conn.deviceId, result.subscription);
      logger('OK', ip, `relay push ${result.subscription ? 'subscribed' : 'unsubscribed'} | deviceId=${conn.deviceId}`);
      return void peer.send({ t: 'push-subscribed', ok: true });
    }
  });

  ws.on('close', (code) => {
    clearTimeout(authTimer);
    relay.heartbeat.untrack(peer);
    if (conn) router.removeConn(conn, code);
  });
  ws.on('error', () => {});
};
