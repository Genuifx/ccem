import { Header } from '../components/Header';
import { Button } from '../components/ui/button';
import { dropConnection } from '../lib/connection';
import { t } from '../lib/i18n';
import { deleteHost, type HostRecord } from '../lib/storage';

export function SettingsScreen({ host, onBack, onForgotten }: { host: HostRecord; onBack: () => void; onForgotten: () => void }) {
  const forget = async () => {
    if (!window.confirm(t('forgetConfirm'))) return;
    dropConnection(host.hostId);
    await deleteHost(host.hostId);
    onForgotten();
  };
  const row = 'flex justify-between gap-4 border-b border-border py-3 text-sm';
  return (
    <div className="flex min-h-full flex-col">
      <Header title={t('settings')} onBack={onBack} />
      <div className="px-4">
        <div className={row}><span className="text-muted-foreground">{t('deviceName')}</span><span>{host.deviceLabel}</span></div>
        <div className={row}><span className="text-muted-foreground">{t('relay')}</span><span className="truncate">{host.relayOrigin}</span></div>
        <div className={row}><span className="text-muted-foreground">Host ID</span><span className="font-mono text-xs">{host.hostId}</span></div>
        <p className="py-4 text-xs text-muted-foreground">{t('installHint')}</p>
        <Button variant="destructive" className="w-full" onClick={() => void forget()}>{t('forgetHost')}</Button>
      </div>
    </div>
  );
}
