import { toast } from 'sonner';
import { t } from './i18n';

// A Home Screen web app keeps running in the background, so a redeployed
// relay is only picked up on a cold start. Compare the hashed entry bundle the
// server now ships with the one this page booted from, and offer a reload.
const ENTRY = /\/app\/assets\/index-[\w-]+\.js/;
const CHECK_EVERY_MS = 5 * 60 * 1000;

const currentEntry = () => {
  const script = [...document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]')]
    .find((el) => ENTRY.test(new URL(el.src).pathname));
  return script ? new URL(script.src).pathname : null;
};

export function watchForUpdates() {
  const booted = currentEntry();
  if (!booted) return; // Vite dev server: nothing hashed to compare.
  let notified = false;
  const check = async () => {
    if (notified || document.visibilityState !== 'visible') return;
    try {
      const html = await (await fetch('/app/', { cache: 'no-store' })).text();
      const latest = html.match(ENTRY)?.[0];
      if (!latest || latest === booted) return;
      notified = true;
      toast(t('updateReady'), {
        id: 'app-update',
        duration: Infinity,
        action: { label: t('updateReload'), onClick: () => location.reload() },
      });
    } catch {
      // Offline: try again on the next foreground.
    }
  };
  document.addEventListener('visibilitychange', () => void check());
  setInterval(() => void check(), CHECK_EVERY_MS);
  void check();
}
