// In-memory routing between one live socket per host and its device sockets.
// The relay never interprets `data.d`; it only checks which host a device
// connection belongs to.
import { CLOSE_CODES, encodeFrame } from '@ccem/relay-protocol';

export const createPeer = (ws, { maxSendBufferBytes, onSendFailure }) => {
  const peer = {
    ws,
    lastSeenAt: Date.now(),
    send(frame) {
      if (ws.readyState !== ws.OPEN) return false;
      if (ws.bufferedAmount > maxSendBufferBytes) {
        onSendFailure?.();
        peer.close(CLOSE_CODES.RATE_LIMITED, 'send_buffer_full');
        return false;
      }
      ws.send(encodeFrame(frame));
      return true;
    },
    close(code, reason = '') {
      if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close(code, reason);
    },
  };
  return peer;
};

export const createRouter = ({ logger }) => {
  /** hostId → { peer, hostId, label } */
  const hosts = new Map();
  /** connId → { peer, connId, hostId, deviceId, kind, pending, inviteToken, attached } */
  const conns = new Map();

  const connsForHost = (hostId) => [...conns.values()].filter((conn) => conn.hostId === hostId);

  const attach = (conn) => {
    const host = hosts.get(conn.hostId);
    if (!host || conn.attached) return false;
    conn.attached = true;
    host.peer.send({ t: 'open', connId: conn.connId, deviceId: conn.deviceId, kind: conn.kind });
    return true;
  };

  return {
    hosts,
    conns,
    connsForHost,
    isHostOnline: (hostId) => hosts.has(hostId),

    registerHost(entry) {
      const previous = hosts.get(entry.hostId);
      hosts.set(entry.hostId, entry);
      if (previous) {
        logger('INFO', '-', `relay host superseded | hostId=${entry.hostId}`);
        previous.superseded = true;
        previous.peer.close(CLOSE_CODES.SUPERSEDED, 'superseded');
      }
      for (const conn of connsForHost(entry.hostId)) {
        // Old host-side E2EE state is gone; make every device start over.
        if (conn.attached) conn.peer.close(CLOSE_CODES.PEER_GONE, 'host_reconnected');
        else if (!conn.pending) {
          conn.peer.send({ t: 'presence', hostOnline: true });
          attach(conn);
        }
      }
    },

    unregisterHost(entry) {
      if (hosts.get(entry.hostId) !== entry) return;
      hosts.delete(entry.hostId);
      for (const conn of connsForHost(entry.hostId)) {
        conn.peer.close(CLOSE_CODES.HOST_OFFLINE, 'host_offline');
      }
    },

    addConn(conn) {
      conns.set(conn.connId, conn);
      if (hosts.has(conn.hostId)) attach(conn);
    },

    removeConn(conn, code) {
      if (conns.get(conn.connId) !== conn) return;
      conns.delete(conn.connId);
      const host = hosts.get(conn.hostId);
      if (host && conn.attached) host.peer.send({ t: 'closed', connId: conn.connId, code });
    },

    toHost(conn, d) {
      const host = hosts.get(conn.hostId);
      if (!host || !conn.attached) return false;
      return host.peer.send({ t: 'data', connId: conn.connId, d });
    },

    /** Returns the conn only when it belongs to hostId. */
    connOf(hostId, connId) {
      const conn = typeof connId === 'string' ? conns.get(connId) : undefined;
      return conn && conn.hostId === hostId ? conn : null;
    },
  };
};
