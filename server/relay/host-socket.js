// Host socket lifecycle: owner-token upgrade (checked before upgrade),
// proof-of-possession of HS, then routing and host-side control requests.
import crypto from 'node:crypto';
import {
  CLOSE_CODES,
  HOST_TO_RELAY,
  fromBase64Url,
  generateKeyPair,
  parseFrame,
  randomNonce,
  toBase64Url,
  verifyHostProof,
} from '@ccem/relay-protocol';
import { createPeer } from './router.js';

export const handleHostSocket = (relay, ws, { hostId, publicKey, publicKeyBytes, label, ip }) => {
  const { router, registry, invites, limits, logger, publicOrigin } = relay;
  const peer = createPeer(ws, { maxSendBufferBytes: limits.maxSendBufferBytes });
  const entry = { peer, hostId, label, proven: false };
  const relayEph = generateKeyPair();
  const nonce = randomNonce();

  const proofTimer = setTimeout(() => peer.close(CLOSE_CODES.BAD_CREDENTIALS, 'proof_timeout'), limits.unauthenticatedTimeoutMs);
  peer.send({ t: 'challenge', relayEph: toBase64Url(relayEph.publicKey), nonce: toBase64Url(nonce) });

  const result = (reqId, ok, extra = {}) => peer.send({ t: 'result', reqId, ok, ...extra });

  const onProof = (frame) => {
    clearTimeout(proofTimer);
    const ok = typeof frame.proof === 'string' && verifyHostProof({
      relayEphemeralSecret: relayEph.secretKey,
      hostPublicKey: publicKeyBytes,
      nonce,
      relayOrigin: publicOrigin,
      proof: frame.proof,
    });
    if (!ok) {
      logger('FAIL', ip, `relay host proof rejected | hostId=${hostId}`);
      return peer.close(CLOSE_CODES.BAD_CREDENTIALS, 'bad_proof');
    }
    entry.proven = true;
    registry.upsertHost(hostId, { publicKey, label });
    // hello-ack must precede any `open` for devices already waiting: hosts
    // ignore everything but the handshake until they see it.
    peer.send({ t: 'hello-ack', hostId });
    router.registerHost(entry);
    relay.heartbeat.track(peer);
    logger('OK', ip, `relay host online | hostId=${hostId}`);
  };

  const onFrame = (frame) => {
    switch (frame.t) {
      case 'data': {
        const conn = router.connOf(hostId, frame.connId);
        if (conn) conn.peer.send({ t: 'data', d: frame.d });
        return;
      }
      case 'close': {
        const conn = router.connOf(hostId, frame.connId);
        const code = Number.isInteger(frame.code) && frame.code >= 4000 && frame.code < 5000 ? frame.code : CLOSE_CODES.NORMAL;
        if (conn) conn.peer.close(code, 'host_closed');
        return;
      }
      case 'invite-create': {
        const invite = invites.create(hostId);
        return peer.send({ t: 'invite-created', reqId: frame.reqId, token: invite.token, expiresAt: invite.expiresAt });
      }
      case 'pair-commit': {
        const conn = router.connOf(hostId, frame.connId);
        if (!conn || !conn.pending || conn.deviceId !== frame.deviceId) return result(frame.reqId, false, { code: 'NOT_PENDING' });
        registry.addDevice(conn.deviceId, { hostId, secretHash: conn.secretHash });
        invites.remove(conn.inviteToken);
        conn.pending = false;
        conn.kind = 'resume';
        logger('OK', ip, `relay device paired | hostId=${hostId} | deviceId=${conn.deviceId}`);
        return result(frame.reqId, true);
      }
      case 'device-revoke': {
        const revoked = registry.revokeDevice(hostId, frame.deviceId);
        for (const conn of router.connsForHost(hostId)) {
          if (conn.deviceId === frame.deviceId) conn.peer.close(CLOSE_CODES.DEVICE_REVOKED, 'revoked');
        }
        logger('OK', ip, `relay device revoked | hostId=${hostId} | deviceId=${frame.deviceId} | known=${revoked}`);
        return result(frame.reqId, true, { known: revoked });
      }
      case 'push':
        return relay.push ? relay.push(hostId, frame).then((r) => result(frame.reqId, true, r), (error) => result(frame.reqId, false, { code: String(error.message || error) })) : result(frame.reqId, false, { code: 'PUSH_DISABLED' });
      case 'ping':
        return peer.send({ t: 'pong' });
      default:
        return;
    }
  };

  ws.on('message', (raw, isBinary) => {
    peer.lastSeenAt = Date.now();
    const parsed = parseFrame(isBinary ? null : raw, HOST_TO_RELAY);
    if (!parsed.ok) return peer.close(parsed.code, parsed.reason);
    if (!entry.proven) {
      if (parsed.frame.t !== 'proof') return peer.close(CLOSE_CODES.PROTOCOL_ERROR, 'expected_proof');
      return onProof(parsed.frame);
    }
    onFrame(parsed.frame);
  });

  ws.on('close', () => {
    clearTimeout(proofTimer);
    relay.heartbeat.untrack(peer);
    if (entry.proven) {
      router.unregisterHost(entry);
      if (!entry.superseded) invites.removeForHost(hostId);
      logger('INFO', ip, `relay host offline | hostId=${hostId}`);
    }
  });
  ws.on('error', () => {});
};

/** Validate the host upgrade request before accepting the WebSocket. */
export const checkHostUpgrade = (relay, req) => {
  const auth = req.headers.authorization;
  const expected = `Bearer ${relay.ownerToken}`;
  const authOk = typeof auth === 'string'
    && auth.length === expected.length
    && crypto.timingSafeEqual(Buffer.from(auth), Buffer.from(expected));
  if (!authOk) return { ok: false, status: 401, reason: 'bad_owner_token' };
  if (req.headers['x-ccem-relay-protocol'] !== '1') return { ok: false, status: 426, reason: 'protocol_version' };
  const publicKey = req.headers['x-ccem-host-key'];
  let publicKeyBytes;
  try {
    publicKeyBytes = fromBase64Url(String(publicKey ?? ''));
  } catch {
    publicKeyBytes = null;
  }
  if (!publicKeyBytes || publicKeyBytes.length !== 32) return { ok: false, status: 400, reason: 'bad_host_key' };
  let label = '';
  try {
    label = decodeURIComponent(String(req.headers['x-ccem-host-label'] ?? '')).slice(0, 80);
  } catch {
    label = '';
  }
  return { ok: true, publicKey, publicKeyBytes, label };
};
