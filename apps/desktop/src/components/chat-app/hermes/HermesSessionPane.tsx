import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { ArrowRight } from '@/lib/lucide-react';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/locales';
import { buildCcemSessionLink } from '@/components/workspace/sessionLinks';
import { fetchConversationDetail } from '@/features/conversations/historyData';
import type { ConversationMessageData, HistorySessionItem } from '@/features/conversations/types';
import { getHermesChatMessages, type HermesBotSession, type HermesConnection, type HermesPlatform } from '@/lib/hermes-ipc';
import { connectionDisplayName, formatPairedUser, hermesSessionTitle, localizeHermesError, platformDisplayName } from './hermes-presentation';
import { HermesBotAvatar, workspaceName } from './HermesVisuals';
import { OpenBotChatLink } from './HermesConnectionCard';

const ConversationDetail = lazy(() => import('@/components/workspace/WorkspaceConversationDetail')
  .then((module) => ({ default: module.WorkspaceConversationDetail })));

async function loadMessages(session: HermesBotSession): Promise<ConversationMessageData[]> {
  if (session.kind === 'chat') return getHermesChatMessages(session.routeId, session.generation, session.id);
  if (!session.provider || !session.providerSessionId) return [];
  const detail = await fetchConversationDetail({ id: session.providerSessionId, source: session.provider, codexIsolated: session.codexIsolated ?? undefined });
  return detail.messages;
}

/** Mount with a key per session: loading state and scroll position belong to one transcript. */
export function HermesSessionPane({ session, connection, platform, onOpenSessionLink }: {
  session: HermesBotSession; connection: HermesConnection; platform?: HermesPlatform; onOpenSessionLink?: (link: string) => void;
}) {
  const { t } = useLocale();
  const [messages, setMessages] = useState<ConversationMessageData[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const providerSessionId = session.kind === 'task' ? session.providerSessionId : null;

  useEffect(() => {
    let cancelled = false;
    loadMessages(session)
      .then((next) => { if (!cancelled) { setMessages(next); setError(null); } })
      .catch((cause) => { if (!cancelled) { setMessages((current) => current ?? []); setError(localizeHermesError(cause, t)); } });
    return () => { cancelled = true; };
    // The list is polled; only new activity in this session is worth another read.
  }, [session.id, session.updatedAt, providerSessionId]);

  const platformLabel = platformDisplayName(connection.platform, platform?.label, t);
  const botLabel = connectionDisplayName(connection, platform?.label, t);
  const title = hermesSessionTitle(session, t);
  const historySession = useMemo<HistorySessionItem>(() => ({
    id: session.id, source: (session.kind === 'task' && session.provider) || 'claude', display: title, timestamp: session.updatedAt,
    project: (session.kind === 'task' && session.projectDir) || '', projectName: '',
  }), [session, title]);
  const project = session.kind === 'task' && session.projectDir ? workspaceName(session.projectDir) : null;
  // A finished session had messages; none left means its transcript file was cleaned up.
  const emptyKey = session.kind === 'chat' || session.status === 'processing' ? 'hermes.sessionNoMessages'
    : session.available ? 'hermes.sessionRecordMissing' : 'hermes.sessionClosed';
  const meta = session.kind === 'chat'
    ? [botLabel, formatPairedUser(session.userName, session.userId), session.model]
    : [botLabel, project !== title && project, session.envName];
  const link = session.kind === 'task' && session.available && session.provider ? buildCcemSessionLink({
    source: session.provider, id: session.id, idKind: 'runtime', runtimeId: session.id, providerSessionId: session.providerSessionId, cwd: session.projectDir,
  }) : null;

  return <section className="hermes-session-pane" data-hermes-session-pane={session.id} aria-label={title}>
    <header className="hermes-session-header">
      <HermesBotAvatar platform={connection.platform} avatarDataUrl={connection.botProfile?.avatarDataUrl} name={botLabel} />
      <div className="min-w-0 flex-1"><h3 title={title}>{title}</h3><p>{meta.filter(Boolean).join(' · ')}</p></div>
      {session.kind === 'chat' && <OpenBotChatLink platform={connection.platform} platformLabel={platformLabel} openUrl={connection.botProfile?.openUrl} />}
      {link && onOpenSessionLink && <Button size="sm" variant="outline" data-hermes-open-workspace onClick={() => onOpenSessionLink(link)}>{t('hermes.openInWorkspace')}<ArrowRight className="h-3.5 w-3.5" aria-hidden="true" /></Button>}
    </header>
    {error && <p role="alert" className="hermes-alert hermes-session-alert">{error}</p>}
    {messages?.length === 0 && !error
      ? <p className="hermes-session-placeholder">{t(emptyKey)}</p>
      : <Suspense fallback={<div className="min-h-0 flex-1" />}>
        {!(error && !messages?.length) && <ConversationDetail selectedSession={historySession} messages={messages ?? EMPTY} segments={EMPTY_SEGMENTS} activeSegment={null}
          onActiveSegmentChange={noop} isLoadingMessages={messages === null} />}
      </Suspense>}
  </section>;
}

const EMPTY: ConversationMessageData[] = [];
const EMPTY_SEGMENTS: [] = [];
const noop = () => {};
