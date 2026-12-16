import { RelayDeviceClient, generateKeyPair, parsePairingLink, toBase64Url } from '@ccem/relay-protocol';
import type { PairingOffer } from '@ccem/relay-protocol';
import { requestPersistence, saveHost, type HostRecord } from './storage';

/** Read `#pair=…` once and scrub it from the address bar and history. */
export const takePairingOffer = (): { offer: PairingOffer | null; error: string | null } => {
  if (!location.hash.includes('pair=')) return { offer: null, error: null };
  const href = location.href;
  history.replaceState(null, '', location.pathname + location.search);
  try {
    return { offer: parsePairingLink(href), error: null };
  } catch (error) {
    return { offer: null, error: (error as Error).message };
  }
};

export const defaultDeviceLabel = () => {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Macintosh/.test(ua)) return 'Mac 浏览器';
  if (/Windows/.test(ua)) return 'Windows 浏览器';
  return '浏览器';
};

const PAIR_TIMEOUT_MS = 20_000;

export const pairWithOffer = (offer: PairingOffer, label: string) => new Promise<HostRecord>((resolve, reject) => {
  const deviceKey = generateKeyPair();
  // A blocked or unreachable socket may never report "closed": don't spin forever.
  const timer = setTimeout(() => {
    client.close();
    reject(new Error('TIMEOUT'));
  }, PAIR_TIMEOUT_MS);
  const client = new RelayDeviceClient({
    relayOrigin: offer.relayOrigin,
    hostId: offer.hostId,
    hostPublicKey: offer.hostPublicKey,
    deviceKey,
    invite: { inviteToken: offer.inviteToken, pairingCode: offer.pairingCode, label },
    onPaired: async (credentials, info) => {
      const record: HostRecord = {
        hostId: offer.hostId,
        hostLabel: String(info.hostLabel || offer.hostLabel || ''),
        relayOrigin: offer.relayOrigin,
        hostPublicKey: offer.hostPublicKey,
        deviceId: credentials.deviceId,
        deviceSecret: credentials.deviceSecret,
        deviceSecretKey: toBase64Url(deviceKey.secretKey),
        deviceLabel: label,
        pairedAt: Date.now(),
      };
      clearTimeout(timer);
      await saveHost(record);
      await requestPersistence();
      client.close();
      resolve(record);
    },
    onStatus: (status, detail) => {
      if (status === 'closed') {
        clearTimeout(timer);
        const info = detail as { code?: number; authError?: string };
        reject(new Error(info?.authError || `CLOSED_${info?.code ?? ''}`));
      }
    },
  }).connect();
});
