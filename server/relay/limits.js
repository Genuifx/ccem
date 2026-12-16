// Relay limits: protocol defaults plus a tiny per-IP handshake limiter.
import * as protocol from '@ccem/relay-protocol';

export const DEFAULT_LIMITS = Object.freeze({
  maxFrameBytes: protocol.MAX_FRAME_BYTES,
  maxDeviceConnectionsPerHost: protocol.MAX_DEVICE_CONNECTIONS_PER_HOST,
  inviteTtlMs: protocol.INVITE_TTL_MS,
  inviteMaxAttempts: protocol.INVITE_MAX_ATTEMPTS,
  unauthenticatedTimeoutMs: protocol.UNAUTHENTICATED_TIMEOUT_MS,
  pingIntervalMs: protocol.PING_INTERVAL_MS,
  deadPeerTimeoutMs: protocol.DEAD_PEER_TIMEOUT_MS,
  maxSendBufferBytes: protocol.MAX_SEND_BUFFER_BYTES,
  handshakesPerMinutePerIp: 60,
});

/** Fixed-window counter per key; good enough for a single-owner relay. */
export const createWindowLimiter = ({ max, windowMs, now = () => Date.now() }) => {
  const buckets = new Map();
  return (key) => {
    const current = now();
    let bucket = buckets.get(key);
    if (!bucket || current - bucket.start >= windowMs) {
      bucket = { start: current, count: 0 };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (buckets.size > 10_000) {
      for (const [k, b] of buckets) if (current - b.start >= windowMs) buckets.delete(k);
    }
    return bucket.count <= max;
  };
};
