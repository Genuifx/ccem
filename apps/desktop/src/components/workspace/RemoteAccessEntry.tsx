import { useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { toast } from 'sonner';
import { Copy, MonitorSmartphone, QrCode, Trash2, Plug } from '@/lib/lucide-react';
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

// Same row treatment as the composer "+" menu, so the two popovers read alike.
const ROW_CLASS = cn(
  'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[12.5px] outline-none',
  'transition-colors glass-dropdown-item disabled:pointer-events-none disabled:opacity-50',
);

function relayHost(url?: string | null) {
  if (!url) return '';
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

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
  const [routing, setRouting] = useState(false);
  const [proxyUrl, setProxyUrl] = useState('');
  const [targetIp, setTargetIp] = useState('');
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (!status) return;
    if (editing) return;
    setRelayUrl(status.relayUrl ?? '');
    setProxyUrl(status.route?.proxyUrl ?? '');
    setTargetIp(status.route?.targetIp ?? '');
    setRouting(Boolean(status.route?.proxyUrl || status.route?.targetIp));
    setLabel(status.hostLabel);
  }, [editing, status?.relayUrl, status?.hostLabel, status?.route?.proxyUrl, status?.route?.targetIp]);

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
  const formOpen = showForm || editing;
  const live = state === 'online' || state === 'connecting' || state === 'reconnecting' || state === 'superseded';

  const connect = async () => {
    const route = routing ? { proxyUrl, targetIp } : { proxyUrl: '', targetIp: '' };
    const ok = await run('relay_configure', { relayUrl, ownerToken, label: null, route });
    if (ok) {
      setOwnerToken('');
      setEditing(false);
    }
  };

  const copyLink = async () => {
    if (!status.pairing) return;
    await navigator.clipboard.writeText(status.pairing.link);
    toast.success(t('remoteAccess.linkCopied'));
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) { setEditing(false); setOwnerToken(''); }
      }}
    >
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
      <PopoverContent
        side="bottom"
        align="end"
        sideOffset={6}
        className="w-[288px] rounded-xl border border-border/40 bg-popover p-1.5 shadow-md"
        data-testid="remote-access-popover"
      >
        <div className="px-2.5 pb-1.5 pt-1">
          <div className="flex items-center gap-2">
            <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', DOT_CLASS[state])} />
            <span className="text-[13px] font-medium">{t(`remoteAccess.state_${state}`)}</span>
          </div>
          {configured && !formOpen ? (
            <div className="mt-0.5 flex items-center gap-2 pl-3.5 text-[11.5px] text-muted-foreground">
              <span className="min-w-0 flex-1 truncate" title={status.relayUrl ?? ''} data-testid="remote-access-server">
                {relayHost(status.relayUrl)}
              </span>
              <button
                type="button"
                className="shrink-0 rounded px-1 transition-colors hover:text-foreground"
                onClick={() => {
                  setRelayUrl(status.relayUrl ?? '');
                  setEditing(true);
                }}
                data-testid="remote-access-change-server"
              >
                {t('remoteAccess.changeServer')}
              </button>
            </div>
          ) : null}
          {state === 'unavailable' ? (
            <p className="mt-1 text-[11.5px] leading-4 text-muted-foreground">{t('remoteAccess.unavailableHint')}</p>
          ) : null}
          {status.error && state !== 'online' ? (
            <p className="mt-1 text-[11.5px] leading-4 text-destructive" data-testid="remote-access-error">{errorText(t, status.error)}</p>
          ) : null}
        </div>

        {formOpen ? (
          <form
            className="space-y-1.5 px-1 pb-1 pt-0.5"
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
              autoFocus={editing}
              className="h-8 text-[12.5px]"
            />
            <Input
              type="password"
              value={ownerToken}
              onChange={(event) => setOwnerToken(event.target.value)}
              placeholder={configured ? t('remoteAccess.tokenKeep') : t('remoteAccess.token')}
              aria-label={t('remoteAccess.token')}
              autoComplete="off"
              className="h-8 text-[12.5px]"
            />
            <label className="flex items-center justify-between px-1 py-1 text-xs">
              {t('remoteAccess.routing')}
              <Switch checked={routing} onCheckedChange={setRouting} data-testid="relay-routing" />
            </label>
            {routing && (
              <>
                <label className="block space-y-1 text-xs">
                  <span>{t('remoteAccess.proxyUrl')}</span>
                  <Input value={proxyUrl} onChange={(e) => setProxyUrl(e.target.value)}
                    data-testid="relay-proxy" placeholder="http://127.0.0.1:7897" autoComplete="off" className="h-8 text-[12.5px]" />
                </label>
                <label className="block space-y-1 text-xs">
                  <span>{t('remoteAccess.targetIp')}</span>
                  <Input value={targetIp} onChange={(e) => setTargetIp(e.target.value)}
                    data-testid="relay-target" placeholder="100.64.0.1" autoComplete="off" className="h-8 text-[12.5px]" />
                </label>
              </>
            )}
            <div className="flex gap-1.5 pt-0.5">
              {editing ? (
                <Button type="button" size="sm" variant="ghost" className="h-8 flex-1" onClick={() => { setEditing(false); setOwnerToken(''); }}>
                  {t('common.cancel')}
                </Button>
              ) : null}
              <Button
                type="submit"
                size="sm"
                className="h-8 flex-1"
                disabled={busy || (routing && !proxyUrl.trim() && !targetIp.trim()) || !relayUrl.trim() || (!configured && !ownerToken.trim())}
              >
                {t('remoteAccess.connect')}
              </Button>
            </div>
          </form>
        ) : null}

        {state === 'online' && !formOpen ? (
          <>
            <div className="mx-2 my-1 h-px border-t border-border/50" />
            {status.pairing ? (
              <div className="space-y-2 px-1 py-1" data-testid="remote-access-pairing">
                <div className="flex justify-center rounded-lg bg-white p-2.5">
                  <QRCodeSVG value={status.pairing.link} size={168} level="M" />
                </div>
                <div className="flex items-center justify-between px-1 text-[11.5px] text-muted-foreground">
                  <span>{t('remoteAccess.scanHint')}</span>
                  <span className="tabular-nums">{countdown}</span>
                </div>
                <div className="flex gap-1.5">
                  <Button size="sm" variant="outline" className="h-8 flex-1" onClick={() => void copyLink()}>
                    <Copy className="mr-1 h-3.5 w-3.5" />
                    {t('remoteAccess.copyLink')}
                  </Button>
                  <Button size="sm" variant="ghost" className="h-8" onClick={() => void run('relay_cancel_pairing')}>
                    {t('common.cancel')}
                  </Button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className={ROW_CLASS}
                disabled={busy}
                onClick={() => void run('relay_create_pairing')}
                data-testid="remote-access-add-device"
              >
                <QrCode className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="flex-1 text-left">{t('remoteAccess.addDevice')}</span>
              </button>
            )}
          </>
        ) : null}

        {configured && status.devices.length > 0 && !formOpen ? (
          <>
            <div className="mx-2 my-1 h-px border-t border-border/50" />
            <div className="px-2.5 pb-0.5 pt-1 text-[11px] text-muted-foreground">{t('remoteAccess.devices')}</div>
            {status.devices.map((device) => (
              <div key={device.deviceId} className={cn(ROW_CLASS, 'group py-1.5')} data-testid="remote-access-device">
                <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', device.online ? 'bg-success' : 'bg-muted-foreground/40')} />
                <span className="min-w-0 flex-1 truncate">{device.label}</span>
                <button
                  type="button"
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100"
                  aria-label={t('remoteAccess.removeDevice')}
                  title={t('remoteAccess.removeDevice')}
                  onClick={() => void run('relay_revoke_device', { deviceId: device.deviceId })}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </>
        ) : null}

        {live && !formOpen ? (
          <>
            <div className="mx-2 my-1 h-px border-t border-border/50" />
            <div className={cn(ROW_CLASS, 'py-1')}>
              <span className="flex-1">{t('remoteAccess.hostLabel')}</span>
              <Input
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                onBlur={() => {
                  if (label.trim() && label !== status.hostLabel) void run('relay_update_preferences', { label, allowYolo: null });
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                }}
                aria-label={t('remoteAccess.hostLabel')}
                className="h-7 w-36 border-transparent bg-transparent px-1.5 text-right text-[12.5px] shadow-none hover:border-border/50 focus-visible:border-border"
              />
            </div>
            <label className={cn(ROW_CLASS, 'cursor-pointer')}>
              <span className="flex-1">{t('remoteAccess.allowYolo')}</span>
              <Switch
                checked={status.allowYolo}
                onCheckedChange={(checked) => void run('relay_update_preferences', { label: null, allowYolo: checked })}
                className="data-[state=checked]:bg-foreground data-[state=unchecked]:bg-muted/85"
              />
            </label>
            <button
              type="button"
              className={cn(ROW_CLASS, 'text-muted-foreground hover:text-destructive')}
              disabled={busy}
              onClick={() => void run('relay_disconnect')}
              data-testid="remote-access-disconnect"
            >
              <Plug className="h-4 w-4 shrink-0" />
              <span className="flex-1 text-left">{t('remoteAccess.disconnect')}</span>
            </button>
          </>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
