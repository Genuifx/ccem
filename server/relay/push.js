// Web Push for paired devices. The relay owns the VAPID keys (generated once,
// 0600) and the push subscriptions; the desktop only asks for "notify these
// devices about <category> on <hostLabel>" — never session content.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { generateVAPIDKeys, sendNotification } from 'web-push';

export const PUSH_CATEGORIES = Object.freeze(['attention', 'completed', 'failed']);
const VAPID_FILE = 'vapid.json';
const MAX_SUBSCRIPTION_BYTES = 4096;

export const loadOrCreateVapidKeys = (dataDir) => {
  const file = path.join(dataDir, VAPID_FILE);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const keys = generateVAPIDKeys();
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(keys)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
  return keys;
};

/** Accept only a well-formed https push subscription. */
export const validateSubscription = (value) => {
  if (value === null) return { ok: true, subscription: null };
  if (!value || typeof value !== 'object') return { ok: false };
  if (JSON.stringify(value).length > MAX_SUBSCRIPTION_BYTES) return { ok: false };
  let endpoint;
  try {
    endpoint = new URL(value.endpoint);
  } catch {
    return { ok: false };
  }
  if (endpoint.protocol !== 'https:') return { ok: false };
  const { p256dh, auth } = value.keys ?? {};
  if (typeof p256dh !== 'string' || typeof auth !== 'string') return { ok: false };
  return { ok: true, subscription: { endpoint: endpoint.toString(), keys: { p256dh, auth } } };
};

export const createPushService = ({ dataDir, publicOrigin, registry, logger, send = sendNotification }) => {
  const keys = loadOrCreateVapidKeys(dataDir);
  const vapidDetails = { subject: publicOrigin.startsWith('https:') ? publicOrigin : 'mailto:relay@localhost', publicKey: keys.publicKey, privateKey: keys.privateKey };

  return {
    publicKey: keys.publicKey,
    /** Called for a host `push` frame. Resolves with delivery counts. */
    async push(hostId, frame) {
      const category = PUSH_CATEGORIES.includes(frame.category) ? frame.category : null;
      if (!category) throw new Error('BAD_CATEGORY');
      const hostLabel = String(frame.hostLabel ?? '').slice(0, 80);
      const deviceIds = Array.isArray(frame.deviceIds) ? frame.deviceIds.slice(0, 32) : [];
      const payload = JSON.stringify({ category, hostLabel });
      let sent = 0;
      let dropped = 0;
      for (const deviceId of deviceIds) {
        const device = registry.getDevice(deviceId);
        if (!device || device.hostId !== hostId || device.revokedAt || !device.pushSubscription) continue;
        try {
          await send(device.pushSubscription, payload, { vapidDetails, TTL: 600, urgency: category === 'attention' ? 'high' : 'normal' });
          sent += 1;
        } catch (error) {
          // Gone / not found: the browser dropped the subscription.
          if (error?.statusCode === 404 || error?.statusCode === 410) {
            registry.setPushSubscription(deviceId, null);
            dropped += 1;
          }
          logger('WARN', '-', `relay push failed | deviceId=${deviceId} | status=${error?.statusCode ?? 'n/a'}`);
        }
      }
      logger('OK', '-', `relay push | hostId=${hostId} | category=${category} | sent=${sent} | dropped=${dropped}`);
      return { sent, dropped };
    },
  };
};
