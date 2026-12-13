// A minimal desktop-host stand-in for relay tests: proves HS, creates
// invites, runs the E2EE handshake and answers sealed JSON-RPC.
import { once } from 'node:events';
import WebSocket from 'ws';
import {
  HOST_PATH,
  computeHostProof,
  constantTimeEqual,
  fromBase64Url,
  generateKeyPair,
  hostAcceptHello,
  hostIdFromPublicKey,
  randomToken,
  relayWebSocketUrl,
  toBase64Url,
} from '@ccem/relay-protocol';

export const connectFakeHost = async ({
  relayOrigin,
  ownerToken,
  hostKey = generateKeyPair(),
  label = 'Fake Host',
  proofOrigin = relayOrigin,
  onRpc = (method) => ({ echo: method }),
}) => {
  const ws = new WebSocket(relayWebSocketUrl(relayOrigin, HOST_PATH), {
    headers: {
      Authorization: `Bearer ${ownerToken}`,
      'X-CCEM-Host-Key': toBase64Url(hostKey.publicKey),
      'X-CCEM-Host-Label': encodeURIComponent(label),
      'X-CCEM-Relay-Protocol': '1',
    },
  });
  const host = {
    ws,
    hostKey,
    hostId: hostIdFromPublicKey(hostKey.publicKey),
    hostPublicKey: toBase64Url(hostKey.publicKey),
    label,
    conns: new Map(),
    devices: new Map(),
    pairingCodes: new Map(),
    pending: new Map(),
    frames: [],
    nextReq: 1,
  };
  const send = (frame) => ws.send(JSON.stringify(frame));
  const request = (frame) => new Promise((resolve) => {
    const reqId = `r${host.nextReq++}`;
    host.pending.set(reqId, resolve);
    send({ ...frame, reqId });
  });
  host.createInvite = async () => {
    const created = await request({ t: 'invite-create' });
    const pairingCode = randomToken(16);
    host.pairingCodes.set(created.token, pairingCode);
    host.lastPairingCode = pairingCode;
    return { inviteToken: created.token, pairingCode, expiresAt: created.expiresAt };
  };
  host.revoke = async (deviceId) => {
    host.devices.delete(deviceId);
    return request({ t: 'device-revoke', deviceId });
  };
  host.close = () => ws.close();
  host.sendRaw = send;

  const sealed = (conn, message) => send({ t: 'data', connId: conn.connId, d: conn.channel.seal(message) });

  const onData = async (frame) => {
    const conn = host.conns.get(frame.connId);
    if (!conn) return;
    if (!conn.channel) {
      const accepted = hostAcceptHello({ hostStatic: hostKey, hello: frame.d });
      conn.channel = accepted.channel;
      conn.devicePublicKey = accepted.devicePublicKey;
      send({ t: 'data', connId: conn.connId, d: accepted.ready });
      return;
    }
    let message;
    try {
      message = conn.channel.open(frame.d);
    } catch {
      return send({ t: 'close', connId: conn.connId, code: 4400 });
    }
    if (!conn.authed) {
      if (message.type !== 'auth') return send({ t: 'close', connId: conn.connId, code: 4400 });
      if (message.mode === 'pair' && conn.kind === 'invite') {
        const expected = [...host.pairingCodes.values()].find((code) => constantTimeEqual(code, String(message.pairingCode ?? '')));
        if (!expected) {
          sealed(conn, { type: 'auth-error', code: 'BAD_PAIRING_CODE' });
          return;
        }
        const commit = await request({ t: 'pair-commit', connId: conn.connId, deviceId: conn.deviceId });
        if (!commit.ok) return sealed(conn, { type: 'auth-error', code: commit.code });
        host.devices.set(conn.deviceId, { publicKey: conn.devicePublicKey, label: message.label });
      } else if (message.mode === 'resume') {
        const device = host.devices.get(conn.deviceId);
        if (!device || device.publicKey !== conn.devicePublicKey) {
          sealed(conn, { type: 'auth-error', code: 'UNKNOWN_DEVICE' });
          return send({ t: 'close', connId: conn.connId, code: 4401 });
        }
      } else {
        return sealed(conn, { type: 'auth-error', code: 'BAD_MODE' });
      }
      conn.authed = true;
      return sealed(conn, { type: 'auth-ok', hostLabel: label, hostVersion: 'test', capabilities: [] });
    }
    if (message.id !== undefined) {
      try {
        sealed(conn, { jsonrpc: '2.0', id: message.id, result: await onRpc(message.method, message.params, conn) });
      } catch (error) {
        sealed(conn, { jsonrpc: '2.0', id: message.id, error: { code: -32000, message: error.message } });
      }
    }
  };

  ws.on('message', (raw) => {
    const frame = JSON.parse(raw.toString());
    host.frames.push(frame);
    switch (frame.t) {
      case 'challenge':
        send({
          t: 'proof',
          proof: computeHostProof({
            hostSecretKey: hostKey.secretKey,
            relayEphemeralPublic: fromBase64Url(frame.relayEph),
            nonce: fromBase64Url(frame.nonce),
            relayOrigin: proofOrigin,
          }),
        });
        break;
      case 'hello-ack':
        host.acked = true;
        ws.emit('acked');
        break;
      case 'open':
        host.conns.set(frame.connId, { connId: frame.connId, deviceId: frame.deviceId, kind: frame.kind });
        break;
      case 'closed':
        host.conns.delete(frame.connId);
        break;
      case 'data':
        onData(frame);
        break;
      case 'invite-created':
      case 'result': {
        const resolve = host.pending.get(frame.reqId);
        host.pending.delete(frame.reqId);
        resolve?.(frame);
        break;
      }
      case 'ping':
        send({ t: 'pong' });
        break;
      default:
        break;
    }
  });
  host.closed = once(ws, 'close').then(([code, reason]) => ({ code, reason: reason.toString() }));
  await Promise.race([
    once(ws, 'acked'),
    host.closed.then(({ code, reason }) => {
      throw Object.assign(new Error(`host closed ${code} ${reason}`), { code });
    }),
    once(ws, 'unexpected-response').then(([, res]) => {
      throw Object.assign(new Error(`host upgrade rejected ${res.statusCode}`), { status: res.statusCode });
    }),
  ]);
  return host;
};
