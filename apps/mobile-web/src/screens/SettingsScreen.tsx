import { useEffect, useState } from 'react';
import { Header } from '../components/Header';
import { Button } from '../components/ui/button';
import { dropConnection } from '../lib/connection';
import { t } from '../lib/i18n';
import { currentPushEnabled, disablePush, enablePush, pushSupport } from '../lib/push';
import { deleteHost, type HostRecord } from '../lib/storage';
import { useHost } from '../lib/useHost';

export function SettingsScreen({ host, onBack, onForgotten }: { host: HostRecord; onBack: () => void; onForgotten: () => void }) {
  const connection = useHost(host);
  const support = pushSupport();
  const [pushOn, setPushOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void currentPushEnabled().then(setPushOn);
  }, []);

  const togglePush = async () => {
    setBusy(true);
    setError(null);
    try {
      if (pushOn) await disablePush(connection);
      else await enablePush(connection);
      setPushOn(!pushOn);
    } catch (pushError) {
      setError((pushError as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const forget = async () => {
    if (!window.confirm(t('forgetConfirm'))) return;
    dropConnection(host.hostId);
    await deleteHost(host.hostId);
    onForgotten();
  };
  const row = 'flex justify-between gap-4 border-b border-border py-3 text-sm';
  return (
    <div className="flex min-h-full flex-col" data-testid="settings-screen">
      <Header title={t('settings')} onBack={onBack} />
      <div className="px-4">
        <div className={row}><span className="text-muted-foreground">{t('deviceName')}</span><span>{host.deviceLabel}</span></div>
        <div className={row}><span className="text-muted-foreground">{t('relay')}</span><span className="truncate">{host.relayOrigin}</span></div>
        <div className={row}><span className="text-muted-foreground">Host ID</span><span className="font-mono text-xs">{host.hostId}</span></div>

        <section className="space-y-2 border-b border-border py-4">
          <div className="text-sm font-medium">{t('notifications')}</div>
          {support === 'supported' ? (
            <>
              {pushOn ? <p className="text-xs text-muted-foreground" data-testid="push-on">{t('pushOn')}</p> : null}
              <Button variant={pushOn ? 'outline' : 'default'} className="w-full" disabled={busy || connection.state !== 'ready'} onClick={() => void togglePush()} data-testid="push-toggle">
                {pushOn ? t('disablePush') : t('enablePush')}
              </Button>
            </>
          ) : (
            <p className="text-xs text-muted-foreground" data-testid="push-unsupported">{support === 'needs-home-screen' ? t('pushNeedsHome') : t('pushUnsupported')}</p>
          )}
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
        </section>

        <p className="py-4 text-xs text-muted-foreground">{t('installHint')}</p>
        <Button variant="destructive" className="w-full" onClick={() => void forget()}>{t('forgetHost')}</Button>
      </div>
    </div>
  );
}
