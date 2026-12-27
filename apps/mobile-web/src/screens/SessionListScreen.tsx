import { useCallback, useEffect, useState } from 'react';
import Add01Icon from '@hugeicons/core-free-icons/Add01Icon';
import Settings02Icon from '@hugeicons/core-free-icons/Settings02Icon';
import { Header } from '../components/Header';
import { Icon } from '../components/Icon';
import { StateBanner } from '../components/StateBanner';
import { PullToRefresh } from '../components/PullToRefresh';
import { attentionLabel, t } from '../lib/i18n';
import { updateSnapshot, type HostRecord } from '../lib/storage';
import { useHost } from '../lib/useHost';
import { basename, cn, relativeTime } from '../lib/utils';

export interface RemoteSession {
  runtimeId: string;
  provider: string;
  title?: string | null;
  projectDir: string;
  status: string;
  isActive: boolean;
  updatedAt: string;
  attentionKind?: string | null;
  permMode: string;
  envName: string;
  runtimePermMode?: string | null;
  effort?: string | null;
  model?: string | null;
}

const POLL_MS = 3000;
const BUSY = new Set(['processing', 'running', 'initializing', 'starting', 'stopping']);

export const isProcessing = (session: Pick<RemoteSession, 'status' | 'isActive'>) => session.isActive && BUSY.has(session.status);

export function groupSessions(sessions: RemoteSession[]) {
  const attention = sessions.filter((s) => s.attentionKind);
  const running = sessions.filter((s) => !s.attentionKind && isProcessing(s));
  const recent = sessions.filter((s) => !s.attentionKind && !isProcessing(s));
  return { attention, running, recent };
}

export function SessionListScreen({ host, onOpen, onNew, onSettings, onBack }: {
  host: HostRecord;
  onOpen: (runtimeId: string) => void;
  onNew: () => void;
  onSettings: () => void;
  onBack?: () => void;
}) {
  const connection = useHost(host);
  const [sessions, setSessions] = useState<RemoteSession[]>(() => (host.snapshot?.sessions as RemoteSession[]) ?? []);
  const [fromSnapshot, setFromSnapshot] = useState(true);

  const load = useCallback(async () => {
    try {
      const result = await connection.call<{ sessions: RemoteSession[] }>('ccem.workspace.listSessions', { limit: 60 });
      setSessions(result.sessions);
      setFromSnapshot(false);
      void updateSnapshot(host.hostId, result.sessions);
    } catch {
      // keep the last list; the banner shows the connection state
    }
  }, [connection, host.hostId]);

  const refresh = useCallback(async () => {
    if (connection.state !== 'ready' || document.visibilityState !== 'visible') return;
    await load();
  }, [connection, load]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [refresh, connection.state]);

  const groups = groupSessions(sessions);
  const label = String(connection.hostInfo?.hostLabel ?? host.hostLabel);

  return (
    <div className="flex min-h-full flex-col" data-testid="session-list">
      <Header
        title={label}
        subtitle={<span className="inline-flex items-center gap-1.5"><span className={cn('h-1.5 w-1.5 rounded-full', connection.state === 'ready' ? 'bg-success' : 'bg-warning')} />{t('sessions')}</span>}
        onBack={onBack}
        actions={(
          <>
            <button type="button" aria-label={t('settings')} onClick={onSettings} className="flex h-10 w-10 items-center justify-center rounded-md hover:bg-muted"><Icon icon={Settings02Icon} /></button>
            <button type="button" aria-label={t('newSession')} onClick={onNew} disabled={connection.state !== 'ready'} className="flex h-10 w-10 items-center justify-center rounded-md text-primary hover:bg-muted disabled:opacity-40" data-testid="new-session"><Icon icon={Add01Icon} /></button>
          </>
        )}
      />
      <StateBanner state={connection.state} onRetry={() => void connection.revive()} />
      {fromSnapshot && connection.state !== 'ready' && sessions.length ? <div className="px-4 pt-2 text-xs text-muted-foreground">{t('offlineSnapshot')}</div> : null}
      <PullToRefresh onRefresh={async () => { await connection.revive(); if (connection.state === 'ready') await load(); }}>
      <div className="flex-1 pb-[var(--safe-bottom,env(safe-area-inset-bottom))]">
        {(['attention', 'running', 'recent'] as const).map((key) => groups[key].length ? (
          <section key={key} className="pt-3">
            <h2 className="px-4 pb-1 text-xs font-medium text-muted-foreground">{t(key === 'attention' ? 'groupAttention' : key === 'running' ? 'groupRunning' : 'groupRecent')}</h2>
            <ul>
              {groups[key].map((session) => (
                <li key={session.runtimeId}>
                  <button type="button" onClick={() => onOpen(session.runtimeId)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left active:bg-muted" data-testid="session-row">
                    <span className={cn('h-2 w-2 shrink-0 rounded-full', session.attentionKind ? 'bg-warning' : isProcessing(session) ? 'bg-primary' : 'bg-muted-foreground/40')} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px]">{session.title || basename(session.projectDir)}</span>
                      <span className="block truncate text-xs text-muted-foreground">{session.provider} · {basename(session.projectDir)}</span>
                    </span>
                    {session.attentionKind ? <span className="shrink-0 rounded-full bg-warning/20 px-2 py-0.5 text-[11px]">{attentionLabel(session.attentionKind)}</span> : null}
                    <span className="shrink-0 text-xs text-muted-foreground">{relativeTime(session.updatedAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null)}
        {!sessions.length ? <p className="px-4 py-10 text-center text-sm text-muted-foreground">{t('emptySessions')}</p> : null}
      </div>
      </PullToRefresh>
    </div>
  );
}
