import WifiDisconnected01Icon from '@hugeicons/core-free-icons/WifiDisconnected01Icon';
import type { HostState } from '../lib/connection';
import { t } from '../lib/i18n';
import { Icon } from './Icon';

/** `onRetry` lets a stuck connection be redialed by hand (tap 重连). */
export function StateBanner({ state, onRetry }: { state: HostState; onRetry?: () => void }) {
  if (state === 'ready') return null;
  const text = {
    connecting: t('stateConnecting'),
    'waiting-host': t('stateWaitingHost'),
    offline: t('stateOffline'),
    revoked: t('stateRevoked'),
  }[state];
  return (
    <div data-testid="state-banner" data-state={state} className={`flex items-center gap-2 px-4 py-2 text-xs ${state === 'revoked' ? 'bg-destructive/10 text-destructive' : 'bg-warning/15 text-foreground'}`}>
      <Icon icon={WifiDisconnected01Icon} size={14} />
      <span className="min-w-0 flex-1">{text}</span>
      {onRetry && state !== 'revoked' ? (
        <button type="button" className="shrink-0 rounded-full px-2 py-0.5 font-medium text-primary active:bg-primary/10" onClick={onRetry} data-testid="state-retry">
          {t('reconnect')}
        </button>
      ) : null}
    </div>
  );
}
