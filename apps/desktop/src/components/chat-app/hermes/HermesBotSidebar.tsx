import { useMemo, useState, type ReactNode } from 'react';
import { Activity, MessageCircle, Plus, RefreshCw, Settings2 } from '@/lib/lucide-react';
import { ModelIcon } from '@/components/history/ModelIcon';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/locales';
import { cn, formatRelativeTime } from '@/lib/utils';
import type { HermesBotSession, HermesConnection, HermesPlatform, HermesRoute } from '@/lib/hermes-ipc';
import { connectionDisplayName, hermesSessionKey, hermesSessionTitle, platformDisplayName } from './hermes-presentation';
import { HermesBotAvatar, workspaceName } from './HermesVisuals';

const SESSIONS_PER_BOT = 8;

export function HermesBotSidebar({ children, sessions, selectedKey, overviewAttention, addDisabled, addButtonRef, onSelect, onAdd, onRefresh }: {
  children: (sessionsFor: (accountRef: string) => ReactNode) => ReactNode;
  sessions: HermesBotSession[] | null;
  selectedKey: string | null;
  overviewAttention: boolean;
  addDisabled: boolean;
  addButtonRef: React.RefObject<HTMLButtonElement>;
  onSelect: (key: string | null) => void;
  onAdd: () => void;
  onRefresh: () => void;
}) {
  const { t } = useLocale();
  return <aside className="hermes-panel hermes-sidebar" data-hermes-sidebar>
    <div className="hermes-sidebar-top">
      <Button ref={addButtonRef} variant="ghost" size="sm" data-hermes-add disabled={addDisabled} onClick={onAdd}><Plus aria-hidden="true" />{t('hermes.addChannel')}</Button>
      <Button size="icon" variant="ghost" className="ml-auto h-8 w-8" aria-label={t('hermes.refresh')} title={t('hermes.refresh')} onClick={onRefresh}><RefreshCw aria-hidden="true" /></Button>
    </div>
    <div className="hermes-sidebar-list">
      {children((accountRef) => <BotSessions sessions={sessions?.filter((session) => session.accountRef === accountRef) ?? null} selectedKey={selectedKey} onSelect={onSelect} />)}
    </div>
    <button type="button" className={cn('hermes-session-row hermes-overview-row', selectedKey === null && 'is-selected')} data-hermes-overview aria-current={selectedKey === null ? 'true' : undefined} onClick={() => onSelect(null)}>
      <Activity aria-hidden="true" /><span className="hermes-session-title">{t('hermes.overview')}</span>
      {overviewAttention && <span className="hermes-status-dot" aria-label={t('hermes.needsAttention')} />}
    </button>
  </aside>;
}

function BotSessions({ sessions, selectedKey, onSelect }: { sessions: HermesBotSession[] | null; selectedKey: string | null; onSelect: (key: string) => void }) {
  const { t } = useLocale();
  const [expanded, setExpanded] = useState(false);
  const visible = useMemo(() => {
    if (!sessions || expanded) return sessions ?? [];
    // The open session never drops out of sight behind "show more".
    return sessions.filter((session, index) => index < SESSIONS_PER_BOT || hermesSessionKey(session) === selectedKey);
  }, [sessions, expanded, selectedKey]);
  if (!sessions) return null;
  if (sessions.length === 0) return <p className="hermes-session-empty">{t('hermes.noSessions')}</p>;
  return <div className="hermes-session-list">
    {visible.map((session) => {
      const key = hermesSessionKey(session);
      const title = hermesSessionTitle(session, t);
      const project = session.kind === 'task' && session.projectDir ? workspaceName(session.projectDir) : null;
      const detail = session.kind === 'chat' ? session.preview : [session.bound && t('hermes.sessionHandedOff'), project !== title && project].filter(Boolean).join(' · ');
      return <button key={key} type="button" className={cn('hermes-session-row', key === selectedKey && 'is-selected')} data-hermes-session={key}
        aria-current={key === selectedKey ? 'true' : undefined} onClick={() => onSelect(key)}>
        <span className="hermes-session-icon" aria-hidden="true">{session.kind === 'chat' ? <MessageCircle /> : <ModelIcon model={session.provider ?? undefined} size={14} />}</span>
        <span className="hermes-session-copy">
          <span className="hermes-session-line"><span className="hermes-session-title">{title}</span>
            {session.kind === 'task' && session.status === 'processing' ? <span className="hermes-status-dot is-running" aria-label={t('hermes.state_started')} />
              : <time>{formatRelativeTime(new Date(session.updatedAt).toISOString(), t)}</time>}</span>
          {detail && <span className="hermes-session-preview">{detail}</span>}
        </span>
      </button>;
    })}
    {visible.length < sessions.length && <button type="button" className="hermes-session-more" onClick={() => setExpanded(true)}>{t('hermes.showMoreSessions', { count: sessions.length - visible.length })}</button>}
  </div>;
}

export function HermesConnectionCard({ connection, platform, routes, stateLabel, onOpen, highlighted, requestError, setupError, children }: {
  connection: HermesConnection; platform?: HermesPlatform; routes: HermesRoute[]; stateLabel: (value: string) => string;
  onOpen: () => void; highlighted: boolean; requestError?: string | null; setupError?: string | null; children?: ReactNode;
}) {
  const { t } = useLocale();
  const platformLabel = platformDisplayName(connection.platform, platform?.label, t);
  const label = connectionDisplayName(connection, platform?.label, t);
  const botName = connection.botProfile?.name?.trim();
  const attention = Boolean(connection.error || requestError || setupError);
  const running = connection.state === 'running' && !attention;
  const paired = routes.some((route) => route.enabled);
  const status = attention ? t('hermes.needsAttention') : running && !paired && !connection.pending.length ? t('hermes.needsPairing') : stateLabel(connection.state);
  return <article className={cn('hermes-connection', highlighted && 'is-highlighted')} data-hermes-connection={connection.accountRef}>
    <header className="hermes-connection-header">
      <HermesBotAvatar platform={connection.platform} avatarDataUrl={connection.botProfile?.avatarDataUrl} name={label} />
      <div className="hermes-connection-title"><h4 title={label}>{label}</h4>
        <p><span className="hermes-connection-state" role="status"><span className={cn('hermes-status-dot', running && 'is-running')} aria-hidden="true" />{status}</span>{label === platformLabel
          // Unnamed bots on one platform look alike; the account tail tells them apart.
          ? <span className="truncate font-mono" title={connection.accountRef}>{connection.accountRef.slice(-8)}</span>
          : <span className="truncate">{[platformLabel, botName !== label && botName].filter(Boolean).join(' · ')}</span>}</p>
      </div>
      <Button size="sm" variant="ghost" className={connection.pending.length ? 'hermes-connection-pending' : 'hermes-connection-settings'} aria-haspopup="dialog" title={t('hermes.connectionDetails')} data-hermes-open={connection.accountRef}
        onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); onOpen(); }}>
        {connection.pending.length ? t('hermes.pendingPairings') : <><Settings2 aria-hidden="true" /><span className="sr-only">{t('hermes.connectionDetails')}</span></>}
      </Button>
    </header>
    {children}
  </article>;
}
