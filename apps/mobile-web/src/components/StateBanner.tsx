import { WifiDisconnected01Icon } from '@hugeicons/core-free-icons';
import type { HostState } from '../lib/connection';
import { t } from '../lib/i18n';
import { Icon } from './Icon';

export function StateBanner({ state }: { state: HostState }) {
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
      {text}
    </div>
  );
}
