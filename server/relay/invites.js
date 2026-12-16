// One-time pairing invites, memory only. After a relay restart the desktop
// simply shows a fresh QR code.
import { randomToken } from '@ccem/relay-protocol';

export const createInviteBook = ({ ttlMs, maxAttempts, now = () => Date.now() }) => {
  const invites = new Map();

  const sweep = () => {
    const current = now();
    for (const [token, invite] of invites) if (invite.expiresAt <= current) invites.delete(token);
  };

  return {
    create(hostId) {
      sweep();
      const token = randomToken(24);
      const invite = { hostId, expiresAt: now() + ttlMs, attempts: 0 };
      invites.set(token, invite);
      return { token, expiresAt: invite.expiresAt };
    },
    /** Counts an attempt; returns the invite if still usable for hostId. */
    consumeAttempt(hostId, token) {
      sweep();
      const invite = typeof token === 'string' ? invites.get(token) : undefined;
      if (!invite || invite.hostId !== hostId) return null;
      invite.attempts += 1;
      if (invite.attempts > maxAttempts) {
        invites.delete(token);
        return null;
      }
      return invite;
    },
    remove(token) {
      invites.delete(token);
    },
    removeForHost(hostId) {
      for (const [token, invite] of invites) if (invite.hostId === hostId) invites.delete(token);
    },
    size: () => invites.size,
  };
};
