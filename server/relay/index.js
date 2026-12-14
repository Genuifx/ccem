// Relay entry: owner-token resolution, upgrade routing, heartbeat.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { CLIENT_PATH, CLOSE_CODES, HOST_PATH, hostIdFromPublicKey, normalizeRelayOrigin } from '@ccem/relay-protocol';
import { handleClientSocket } from './client-socket.js';
import { checkHostUpgrade, handleHostSocket } from './host-socket.js';
import { createInviteBook } from './invites.js';
import { createPushService } from './push.js';
import { DEFAULT_LIMITS, createWindowLimiter } from './limits.js';
import { createRegistryStore } from './registry-store.js';
import { createRouter } from './router.js';

export const OWNER_TOKEN_FILE = 'owner-token';
export const STATE_FILE = 'relay-state.json';

/**
 * Resolve the owner token. Returns null when the relay should stay unmounted
 * (no env token, no stored token, and CCEM_RELAY not requested), so existing
 * /api/env-only deployments are unchanged.
 */
export const resolveOwnerToken = ({ env = process.env, dataDir, print = console.log }) => {
  const fromEnv = env.CCEM_RELAY_OWNER_TOKEN?.trim();
  if (fromEnv) return { token: fromEnv, source: 'env' };
  const file = path.join(dataDir, OWNER_TOKEN_FILE);
  if (fs.existsSync(file)) return { token: fs.readFileSync(file, 'utf8').trim(), source: 'file' };
  if (env.CCEM_RELAY !== '1') return null;
  const token = `rt_${crypto.randomBytes(32).toString('base64url')}`;
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${token}\n`, { mode: 0o600 });
  print('================================');
  print('Relay owner token generated (shown once; also stored in data/owner-token):');
  print(token);
  print('================================');
  return { token, source: 'generated' };
};

const clientIp = (req, trustProxy) => {
  const direct = req.socket.remoteAddress || 'unknown';
  if (!trustProxy) return direct;
  const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!forwarded.length) return direct;
  const hops = trustProxy === true ? forwarded.length : Number(trustProxy);
  return forwarded[Math.max(0, forwarded.length - hops)] ?? direct;
};

const rejectUpgrade = (socket, status, reason) => {
  const text = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 426: 'Upgrade Required', 429: 'Too Many Requests' }[status] ?? 'Error';
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${reason.length}\r\n\r\n${reason}`);
  socket.destroy();
};

export const createRelay = ({
  ownerToken,
  publicOrigin,
  dataDir,
  logger = () => {},
  trustProxy = false,
  limits: limitOverrides = {},
  push = null,
  pushSend = undefined,
}) => {
  const limits = { ...DEFAULT_LIMITS, ...limitOverrides };
  const origin = normalizeRelayOrigin(publicOrigin);
  const tracked = new Set();
  const heartbeat = {
    track: (peer) => tracked.add(peer),
    untrack: (peer) => tracked.delete(peer),
  };
  const relay = {
    ownerToken,
    publicOrigin: origin,
    logger,
    limits,
    heartbeat,
    push,
    router: createRouter({ logger }),
    registry: createRegistryStore({ filePath: path.join(dataDir, STATE_FILE) }),
    invites: createInviteBook({ ttlMs: limits.inviteTtlMs, maxAttempts: limits.inviteMaxAttempts }),
  };
  if (push === null) {
    relay.pushService = createPushService({ dataDir, publicOrigin: origin, registry: relay.registry, logger, send: pushSend });
    relay.push = (hostId, frame) => relay.pushService.push(hostId, frame);
  }
  const allowHandshake = createWindowLimiter({ max: limits.handshakesPerMinutePerIp, windowMs: 60_000 });
  const wss = new WebSocketServer({ noServer: true, maxPayload: limits.maxFrameBytes + 1024 });

  const pinger = setInterval(() => {
    const now = Date.now();
    for (const peer of tracked) {
      if (now - peer.lastSeenAt > limits.deadPeerTimeoutMs) {
        tracked.delete(peer);
        peer.ws.terminate();
      } else {
        peer.send({ t: 'ping' });
      }
    }
  }, limits.pingIntervalMs);
  pinger.unref?.();

  /** Returns true when the request was a relay path (handled or rejected). */
  relay.handleUpgrade = (req, socket, head) => {
    const pathname = new URL(req.url, 'http://relay.invalid').pathname;
    if (pathname !== HOST_PATH && pathname !== CLIENT_PATH) return false;
    const ip = clientIp(req, trustProxy);
    if (!allowHandshake(ip)) {
      logger('BLOCKED', ip, 'relay handshake rate limited');
      rejectUpgrade(socket, 429, 'rate_limited');
      return true;
    }
    if (pathname === HOST_PATH) {
      const check = checkHostUpgrade(relay, req);
      if (!check.ok) {
        logger('FAIL', ip, `relay host upgrade rejected | reason=${check.reason}`);
        rejectUpgrade(socket, check.status, check.reason);
        return true;
      }
      const hostId = hostIdFromPublicKey(check.publicKeyBytes);
      wss.handleUpgrade(req, socket, head, (ws) => handleHostSocket(relay, ws, { ...check, hostId, ip }));
      return true;
    }
    const requestOrigin = req.headers.origin;
    if (requestOrigin !== undefined && requestOrigin !== origin) {
      logger('FAIL', ip, 'relay client origin rejected');
      rejectUpgrade(socket, 403, 'bad_origin');
      return true;
    }
    wss.handleUpgrade(req, socket, head, (ws) => handleClientSocket(relay, ws, { ip }));
    return true;
  };

  relay.close = () => {
    clearInterval(pinger);
    for (const client of wss.clients) client.close(CLOSE_CODES.NORMAL, 'shutdown');
    wss.close();
  };

  return relay;
};
