import { fromBase64Url } from '@ccem/relay-protocol';
import type { HostConnection } from './connection';

export type PushSupport = 'supported' | 'needs-home-screen' | 'unsupported';

const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** iOS only delivers Web Push to Home Screen PWAs (16.4+). */
export const pushSupport = (): PushSupport => {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return isIos() && !isStandalone() ? 'needs-home-screen' : 'unsupported';
  }
  if (isIos() && !isStandalone()) return 'needs-home-screen';
  return 'supported';
};

export const registerServiceWorker = () => {
  if (!('serviceWorker' in navigator)) return;
  void navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(() => {});
};

export const currentPushEnabled = async () => {
  if (pushSupport() !== 'supported' || Notification.permission !== 'granted') return false;
  const registration = await navigator.serviceWorker.getRegistration('/app/');
  return Boolean(await registration?.pushManager.getSubscription());
};

export async function enablePush(connection: HostConnection) {
  const key = connection.pushKey;
  if (!key) throw new Error('PUSH_DISABLED_ON_RELAY');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('PUSH_PERMISSION_DENIED');
  const registration = await navigator.serviceWorker.ready;
  const existing = await registration.pushManager.getSubscription();
  const subscription = existing ?? await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: new Uint8Array(fromBase64Url(key)),
  });
  const ok = await connection.setPushSubscription(subscription.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } });
  if (!ok) throw new Error('PUSH_REGISTER_FAILED');
}

export async function disablePush(connection: HostConnection) {
  const registration = await navigator.serviceWorker.getRegistration('/app/');
  await (await registration?.pushManager.getSubscription())?.unsubscribe();
  await connection.setPushSubscription(null);
}
