import { useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { toast } from 'sonner';
import { Copy, MonitorSmartphone, QrCode, Trash2 } from '@/lib/lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import { useLocale } from '@/locales';
import { useRelayHost } from '@/hooks/useRelayHost';
import type { RelayConnectionState } from '@/lib/tauri-ipc';
import { cn } from '@/lib/utils';

const DOT_CLASS: Record<RelayConnectionState, string> = {
  unavailable: 'bg-muted-foreground/40',
  unconfigured: 'bg-muted-foreground/40',
  disconnected: 'bg-muted-foreground/40',
  connecting: 'bg-warning',
  reconnecting: 'bg-warning',
  online: 'bg-success',
  superseded: 'bg-destructive',
  error: 'bg-destructive',
};

function errorText(t: (key: string) => string, code?: string | null) {
  if (!code) return '';
  const key = `remoteAccess.error_${code}`;
  const text = t(key);
  return text === key ? code : text;
}

function useCountdown(expiresAt?: number | null) {
  // The tick only forces a re-render; the clock is read at render time so a
  // freshly shown QR never starts from a stale mount-time timestamp.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!expiresAt) return undefined;
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);
  if (!expiresAt) return null;
  const seconds = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function RemoteAccessEntry() {
  const { t } = useLocale();
  const { status, call } = useRelayHost();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [relayUrl, setRelayUrl] = useState('');
  const [ownerToken, setOwnerToken] = useState('');
  const [label, setLabel] = useState('');

  useEffect(() => {
    if (!status) return;
    setRelayUrl((current) => current || status.relayUrl || '');
    setLabel(status.hostLabel);
  }, [status?.relayUrl, status?.hostLabel]);

  const run = useCallback(async (...request: Parameters<typeof call>) => {
    setBusy(true);
    try {
      await call(...request);
      return true;
    } catch (error) {
      toast.error(errorText(t, String(error)));
      return false;
    } finally {
      setBusy(false);
    }
  }, [call, t]);

  const countdown = useCountdown(status?.pairing?.expiresAt);
  if (!status) return null;

  const state = status.state;
  const onlineCount = status.devices.filter((device) => device.online).length;
  const configured = Boolean(status.relayUrl);
  const showForm = state === 'unconfigured' || state === 'disconnected' || (state === 'error' && !status.pairing);
  const live = state === 'online' || state === 'connecting' || state === 'reconnecting' || state === 'superseded';

  const connect = async () => {
    const ok = await run('relay_configure', { relayUrl, ownerToken, label: null });
    if (ok) setOwnerToken('');
  };

  const copyLink = async () => {
    if (!status.pairing) return;
    await navigator.clipboard.writeText(status.pairing.link);
    toast.success(t('remoteAccess.linkCopied'));
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {/* Top-bar capsule: icon + state dot; widens to show the count of connected phones. */}
        <button
          type="button"
          data-testid="remote-access-entry"
          title={t('remoteAccess.title')}
          aria-label={t('remoteAccess.title')}
          className={cn(
            'group relative inline-flex h-8 min-h-[2rem] shrink-0 items-center justify-center gap-1.5 rounded-full',
            onlineCount > 0 ? 'px-3' : 'w-8 min-w-[2rem] px-0',
            'status-chip-glass cursor-pointer hover:scale-[1.02] active:scale-[0.98]',
            open && 'ring-1 ring-inset ring-primary/40',
          )}
        >
          <span className="relative flex h-3.5 w-3.5 items-center justify-center">
            <MonitorSmartphone
              className={cn(
                'h-3.5 w-3.5 transition-transform duration-200 group-hover:scale-110',
                state === 'online' ? 'text-foreground' : 'text-muted-foreground',
              )}
            />
            <span
              data-testid="remote-access-status-dot"
              data-state={state}
              className={cn('absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full ring-1 ring-background', DOT_CLASS[state])}
            />
          </span>
          {onlineCount > 0 && <span className="text-[12px] tabular-nums">{onlineCount}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" className="w-80 space-y-3 p-3" data-testid="remote-access-popover">
        <div className="flex items-center gap-2">
          <span className={cn('h-2 w-2 rounded-full', DOT_CLASS[state])} />
          <span className="text-sm font-medium">{t(`remoteAccess.state_${state}`)}</span>
        </div>

        {state === 'unavailable' && (
          <p className="text-xs text-muted-foreground">{t('remoteAccess.unavailableHint')}</p>
        )}

        {status.error && state !== 'online' && (
          <p className="text-xs text-destructive" data-testid="remote-access-error">{errorText(t, status.error)}</p>
        )}

        {showForm && (
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              void connect();
            }}
          >
            <Input
              value={relayUrl}
              onChange={(event) => setRelayUrl(event.target.value)}
              placeholder="https://relay.example.com"
              aria-label={t('remoteAccess.relayUrl')}
              autoComplete="off"
            />
            <Input
              type="password"
              value={ownerToken}
              onChange={(event) => setOwnerToken(event.target.value)}
              placeholder={configured ? t('remoteAccess.tokenKeep') : t('remoteAccess.token')}
              aria-label={t('remoteAccess.token')}
              autoComplete="off"
            />
            <Button type="submit" size="sm" className="w-full" disabled={busy || !relayUrl.trim() || (!configured && !ownerToken.trim())}>
              {t('remoteAccess.connect')}
            </Button>
          </form>
        )}

        {state === 'online' && (
          <>
            <Input
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              onBlur={() => {
                if (label.trim() && label !== status.hostLabel) void run('relay_update_preferences', { label, allowYolo: null });
              }}
              aria-label={t('remoteAccess.hostLabel')}
            />

            {status.pairing ? (
              <div className="space-y-2 rounded-md border border-border/60 p-3" data-testid="remote-access-pairing">
                <div className="flex justify-center rounded bg-white p-2">
                  <QRCodeSVG value={status.pairing.link} size={180} level="M" />
                </div>
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>{t('remoteAccess.scanHint')}</span>
                  <span className="tabular-nums">{countdown}</span>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" className="flex-1" onClick={() => void copyLink()}>
                    <Copy className="mr-1 h-3.5 w-3.5" />
                    {t('remoteAccess.copyLink')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void run('relay_cancel_pairing')}>
                    {t('common.cancel')}
                  </Button>
                </div>
              </div>
            ) : (
              <Button size="sm" className="w-full" disabled={busy} onClick={() => void run('relay_create_pairing')} data-testid="remote-access-add-device">
                <QrCode className="mr-1 h-3.5 w-3.5" />
                {t('remoteAccess.addDevice')}
              </Button>
            )}
          </>
        )}

        {configured && status.devices.length > 0 && (
          <div className="space-y-1">
            <div className="text-xs text-muted-foreground">{t('remoteAccess.devices')}</div>
            {status.devices.map((device) => (
              <div key={device.deviceId} className="flex items-center gap-2 text-sm" data-testid="remote-access-device">
                <span className={cn('h-1.5 w-1.5 rounded-full', device.online ? 'bg-success' : 'bg-muted-foreground/40')} />
                <span className="min-w-0 flex-1 truncate">{device.label}</span>
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-6 w-6"
                  aria-label={t('remoteAccess.removeDevice')}
                  onClick={() => void run('relay_revoke_device', { deviceId: device.deviceId })}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}

        {live && (
          <>
            <label className="flex items-center justify-between gap-3 text-xs">
              <span>{t('remoteAccess.allowYolo')}</span>
              <Switch
                checked={status.allowYolo}
                onCheckedChange={(checked) => void run('relay_update_preferences', { label: null, allowYolo: checked })}
              />
            </label>
            <Button size="sm" variant="outline" className="w-full" disabled={busy} onClick={() => void run('relay_disconnect')}>
              {t('remoteAccess.disconnect')}
            </Button>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
