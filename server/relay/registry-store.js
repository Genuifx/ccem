// Durable relay registry: hosts and devices in one JSON file, written
// atomically (tmp + rename, 0600). Device secrets are stored only as sha256.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const EMPTY = () => ({ version: 1, hosts: {}, devices: {} });

export const hashSecret = (secret) => crypto.createHash('sha256').update(String(secret)).digest('hex');

export const createRegistryStore = ({ filePath, now = () => Date.now() }) => {
  let state = EMPTY();
  if (fs.existsSync(filePath)) {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    state = { ...EMPTY(), ...parsed };
  }

  const save = () => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  };

  return {
    upsertHost(hostId, { publicKey, label }) {
      const existing = state.hosts[hostId];
      state.hosts[hostId] = {
        publicKey,
        label,
        createdAt: existing?.createdAt ?? now(),
        lastSeenAt: now(),
      };
      save();
    },
    getHost: (hostId) => state.hosts[hostId] ?? null,
    getDevice: (deviceId) => state.devices[deviceId] ?? null,
    addDevice(deviceId, { hostId, secretHash }) {
      state.devices[deviceId] = { hostId, secretHash, createdAt: now(), lastSeenAt: now(), revokedAt: null };
      save();
    },
    touchDevice(deviceId) {
      const device = state.devices[deviceId];
      if (!device) return;
      device.lastSeenAt = now();
      save();
    },
    setPushSubscription(deviceId, subscription) {
      const device = state.devices[deviceId];
      if (!device) return false;
      device.pushSubscription = subscription;
      save();
      return true;
    },
    /** Returns true when the device belonged to hostId and is now revoked. */
    revokeDevice(hostId, deviceId) {
      const device = state.devices[deviceId];
      if (!device || device.hostId !== hostId) return false;
      if (!device.revokedAt) {
        device.revokedAt = now();
        device.secretHash = null;
        device.pushSubscription = null;
        save();
      }
      return true;
    },
    snapshot: () => structuredClone(state),
  };
};
