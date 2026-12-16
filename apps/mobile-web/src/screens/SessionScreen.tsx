import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NativeEventReplayPage } from '@/lib/tauri-ipc';
import { buildMessagesFromEvents } from '@/components/workspace/workspaceEventTranscript';
import { extractAttentionState } from '@/components/workspace/workspaceNativeAttention';
import { ActionCard, type ActionReply } from '../components/ActionCard';
import { Composer } from '../components/Composer';
import { Header } from '../components/Header';
import { StateBanner } from '../components/StateBanner';
import { Transcript } from '../components/Transcript';
import { Button } from '../components/ui/button';
import { applyPage, earlierRange, emptyWindow, initialAfterSeq, type EventWindow } from '../lib/events';
import { t } from '../lib/i18n';
import type { HostRecord } from '../lib/storage';
import { useHost } from '../lib/useHost';
import { setRemoteInvoke } from '../lib/tauri-stub';
import { basename } from '../lib/utils';
import { isProcessing, type RemoteSession } from './SessionListScreen';
import type { ComposerImagePayload } from '@/components/workspace/composerAttachments';
import { WorkspaceTranscriptSelection } from '@/components/workspace/WorkspaceAnnotations';
import { useWorkspaceAnnotations } from '@/components/workspace/useWorkspaceAnnotations';
import { WorkspaceFileLinkContext, type WorkspaceFileLinkTarget } from '@/components/workspace/WorkspaceFileLinkContext';
import type { SessionPromptAnnotation } from '@/lib/tauri-ipc';
import { toast } from 'sonner';
import { LiveSessionControls, useEnvironmentCatalog } from '../components/SessionControls';
import { ImageViewer } from '../components/ImageViewer';
import { isImagePath } from '../lib/tauri-stub';

const PAGE_LIMIT = 200;
const POLL_FALLBACK_MS = 1000;
const SUMMARY_MS = 3000;

export function SessionScreen({ host, runtimeId, onBack }: { host: HostRecord; runtimeId: string; onBack: () => void }) {
  const connection = useHost(host);
  const [summary, setSummary] = useState<RemoteSession | null>(null);
  const [window, setWindow] = useState<EventWindow>(emptyWindow);
  const windowRef = useRef(window);
  windowRef.current = window;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const annotations = useWorkspaceAnnotations(`live:${runtimeId}`);
  const catalog = useEnvironmentCatalog(connection);
  const [viewing, setViewing] = useState<string | null>(null);

  const ready = connection.state === 'ready';

  // Lets desktop transcript components load stored images through the relay.
  useEffect(() => {
    if (!ready) return undefined;
    setRemoteInvoke({
      call: (method, params) => connection.call(method, params),
      mutate: (method, params) => connection.mutate(method, params),
      runtimeId,
    });
    return () => setRemoteInvoke(null);
  }, [connection, ready, runtimeId]);

  const fetchForward = useCallback(async () => {
    for (let guard = 0; guard < 20; guard += 1) {
      const page = await connection.call<NativeEventReplayPage>('ccem.workspace.getEventPage', {
        runtimeId,
        afterSeq: windowRef.current.cursor,
        limit: PAGE_LIMIT,
      });
      const next = applyPage(windowRef.current, page);
      windowRef.current = next;
      setWindow(next);
      if (!page.has_more) return;
    }
  }, [connection, runtimeId]);

  // Open at the tail, then stay live (push if the host supports it, else poll).
  useEffect(() => {
    if (!ready) return undefined;
    let cancelled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    const offNotification = connection.onNotification((method, params) => {
      const payload = params as { runtimeId?: string; page?: NativeEventReplayPage };
      if (method !== 'ccem.events' || payload.runtimeId !== runtimeId || !payload.page) return;
      const next = applyPage(windowRef.current, payload.page);
      windowRef.current = next;
      setWindow(next);
    });
    (async () => {
      try {
        if (windowRef.current.cursor === 0) {
          const session = await connection.call<{ lastEventSeq?: number | null }>('ccem.workspace.getSession', { runtimeId });
          const start = initialAfterSeq(session.lastEventSeq);
          windowRef.current = { ...emptyWindow(), cursor: start };
          setWindow(windowRef.current);
        }
        await fetchForward();
        if (cancelled) return;
        const capabilities = (connection.hostInfo?.capabilities as string[] | undefined) ?? [];
        if (capabilities.includes('events.subscribe')) {
          await connection.call('ccem.events.subscribe', { runtimeId, afterSeq: windowRef.current.cursor });
        } else {
          pollTimer = setInterval(() => void fetchForward().catch(() => {}), POLL_FALLBACK_MS);
        }
      } catch (loadError) {
        if (!cancelled) setError((loadError as Error).message);
      }
    })();
    return () => {
      cancelled = true;
      offNotification();
      if (pollTimer) clearInterval(pollTimer);
      if (connection.state === 'ready') void connection.call('ccem.events.unsubscribe', { runtimeId }).catch(() => {});
    };
  }, [connection, fetchForward, ready, runtimeId]);

  const loadSummary = useCallback(
    () => connection.call<RemoteSession>('ccem.workspace.getSession', { runtimeId }).then(setSummary).catch(() => {}),
    [connection, runtimeId],
  );
  useEffect(() => {
    if (!ready) return undefined;
    void loadSummary();
    const timer = setInterval(() => void loadSummary(), SUMMARY_MS);
    return () => clearInterval(timer);
  }, [loadSummary, ready]);

  // Local file links in replies: images open here, other files live on the Mac.
  const projectDir = summary?.projectDir;
  const fileLinks = useMemo<WorkspaceFileLinkTarget | null>(() => (projectDir ? {
    workingDir: projectDir,
    openFile: (path) => {
      if (isImagePath(path)) setViewing(path);
      else toast(t('fileOnDesktop'), { description: path });
    },
  } : null), [projectDir]);

  const messages = useMemo(() => buildMessagesFromEvents([], [], window.events), [window.events]);
  const attention = useMemo(() => extractAttentionState(window.events), [window.events]);
  const processing = summary ? isProcessing(summary) : false;

  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, window.cursor]);

  const loadEarlier = async () => {
    const range = earlierRange(window.firstSeq);
    if (!range) return;
    const el = scrollRef.current;
    const before = el?.scrollHeight ?? 0;
    const page = await connection.call<NativeEventReplayPage>('ccem.workspace.getEventPage', { runtimeId, ...range, limit: PAGE_LIMIT });
    const next = { ...applyPage(windowRef.current, page), cursor: windowRef.current.cursor };
    windowRef.current = next;
    stickToBottom.current = false;
    setWindow(next);
    requestAnimationFrame(() => {
      if (el) el.scrollTop += el.scrollHeight - before;
    });
  };

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (actionError) {
      setError((actionError as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Errors propagate so the composer keeps the draft; the banner shows them.
  const send = useCallback(async (value: string, images: ComposerImagePayload[], displayText?: string, notes?: SessionPromptAnnotation[]) => {
    setError(null);
    try {
      await connection.mutate('ccem.workspace.sendInput', {
        runtimeId,
        text: value,
        ...(displayText ? { displayText } : {}),
        ...(images.length > 0 ? { images } : {}),
        ...(notes?.length ? { annotations: notes } : {}),
      });
      stickToBottom.current = true;
    } catch (sendError) {
      setError((sendError as Error).message);
      throw sendError;
    }
  }, [connection, runtimeId]);

  const reply = (action: ActionReply) => run(async () => {
    if (action.kind === 'permission') {
      await connection.mutate('ccem.workspace.respondPermission', { runtimeId, requestId: action.requestId, approved: action.approved });
    } else {
      const { kind: _kind, ...params } = action;
      await connection.mutate('ccem.workspace.respondPrompt', { runtimeId, ...params });
    }
  });

  const stop = () => run(() => connection.mutate('ccem.workspace.stopSession', { runtimeId }));
  const stopFromComposer = useCallback(() => stop(), [connection, runtimeId]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="flex h-full flex-col" data-testid="session-screen">
      <Header
        title={summary?.title || (summary ? basename(summary.projectDir) : '…')}
        subtitle={summary ? `${summary.provider} · ${basename(summary.projectDir)} · ${summary.status}` : undefined}
        onBack={onBack}
      />
      <StateBanner state={connection.state} onRetry={() => void connection.revive()} />
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto overscroll-contain"
        onScroll={(event) => {
          const el = event.currentTarget;
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {earlierRange(window.firstSeq) ? (
          <div className="flex justify-center pt-3">
            <Button variant="ghost" size="sm" onClick={() => void loadEarlier()} disabled={!ready}>{t('loadEarlier')}</Button>
          </div>
        ) : null}
        <WorkspaceFileLinkContext.Provider value={fileLinks}>
          <div ref={contentRef} className="relative px-5 py-3" data-workspace-transcript-column="true">
            <WorkspaceTranscriptSelection
              rootRef={scrollRef}
              contentRef={contentRef}
              scopeKey={`live:${runtimeId}`}
              canCreate={ready}
              canAdd={annotations.canAddAnnotation}
              annotations={annotations.annotations}
              onAdd={annotations.addAnnotation}
              onUpdate={annotations.updateAnnotation}
              onRemove={annotations.removeAnnotation}
            />
            <Transcript messages={messages} processing={processing && !attention.permissions.length && !attention.prompts.length} />
          </div>
        </WorkspaceFileLinkContext.Provider>
      </div>
      {error ? <div className="px-4 pb-1 text-xs text-destructive" data-testid="session-error">{error}</div> : null}
      <ActionCard attention={attention} busy={busy || !ready} onReply={(action) => void reply(action)} />
      <Composer
        disabled={!ready}
        processing={processing}
        provider={summary?.provider ?? 'claude'}
        permMode={summary?.permMode ?? ''}
        onSend={send}
        onStop={stopFromComposer}
        workingDir={summary?.projectDir}
        controls={summary ? (
          <LiveSessionControls
            connection={connection}
            runtimeId={runtimeId}
            settings={summary}
            catalog={catalog}
            onChanged={() => void loadSummary()}
          />
        ) : undefined}
        annotations={{
          pending: annotations.pendingAnnotations,
          update: annotations.updateAnnotation,
          remove: annotations.removeAnnotation,
          clear: annotations.clearPendingAnnotations,
          markSent: annotations.markAllSent,
          restore: annotations.restoreAnnotations,
        }}
      />
      {viewing ? <ImageViewer path={viewing} onClose={() => setViewing(null)} /> : null}
    </div>
  );
}
