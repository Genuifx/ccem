import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SentIcon, StopIcon } from '@hugeicons/core-free-icons';
import type { NativeEventReplayPage } from '@/lib/tauri-ipc';
import { buildMessagesFromEvents } from '@/components/workspace/workspaceEventTranscript';
import { extractAttentionState } from '@/components/workspace/workspaceNativeAttention';
import { ActionCard, type ActionReply } from '../components/ActionCard';
import { Header } from '../components/Header';
import { Icon } from '../components/Icon';
import { StateBanner } from '../components/StateBanner';
import { Transcript } from '../components/Transcript';
import { Button } from '../components/ui/button';
import { Textarea } from '../components/ui/input';
import { applyPage, earlierRange, emptyWindow, initialAfterSeq, type EventWindow } from '../lib/events';
import { t } from '../lib/i18n';
import type { HostRecord } from '../lib/storage';
import { useHost } from '../lib/useHost';
import { basename } from '../lib/utils';
import { isProcessing, type RemoteSession } from './SessionListScreen';

const PAGE_LIMIT = 200;
const POLL_FALLBACK_MS = 1000;
const SUMMARY_MS = 3000;

export function SessionScreen({ host, runtimeId, onBack }: { host: HostRecord; runtimeId: string; onBack: () => void }) {
  const connection = useHost(host);
  const [summary, setSummary] = useState<RemoteSession | null>(null);
  const [window, setWindow] = useState<EventWindow>(emptyWindow);
  const windowRef = useRef(window);
  windowRef.current = window;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  const ready = connection.state === 'ready';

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

  useEffect(() => {
    if (!ready) return undefined;
    const load = () => connection.call<RemoteSession>('ccem.workspace.getSession', { runtimeId }).then(setSummary).catch(() => {});
    void load();
    const timer = setInterval(load, SUMMARY_MS);
    return () => clearInterval(timer);
  }, [connection, ready, runtimeId]);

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

  const send = () => run(async () => {
    const value = text.trim();
    if (!value) return;
    await connection.mutate('ccem.workspace.sendInput', { runtimeId, text: value });
    setText('');
    stickToBottom.current = true;
  });

  const reply = (action: ActionReply) => run(async () => {
    if (action.kind === 'permission') {
      await connection.mutate('ccem.workspace.respondPermission', { runtimeId, requestId: action.requestId, approved: action.approved });
    } else {
      const { kind: _kind, ...params } = action;
      await connection.mutate('ccem.workspace.respondPrompt', { runtimeId, ...params });
    }
  });

  const stop = () => run(() => connection.mutate('ccem.workspace.stopSession', { runtimeId }));

  return (
    <div className="flex h-full flex-col" data-testid="session-screen">
      <Header
        title={summary?.title || (summary ? basename(summary.projectDir) : '…')}
        subtitle={summary ? `${summary.provider} · ${basename(summary.projectDir)} · ${summary.status}` : undefined}
        onBack={onBack}
        actions={processing ? (
          <Button variant="ghost" size="sm" onClick={() => void stop()} disabled={!ready || busy} data-testid="stop-session">
            <Icon icon={StopIcon} size={16} />
            {t('stop')}
          </Button>
        ) : null}
      />
      <StateBanner state={connection.state} />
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
        <Transcript messages={messages} processing={processing && !attention.permissions.length && !attention.prompts.length} />
      </div>
      {error ? <div className="px-4 pb-1 text-xs text-destructive" data-testid="session-error">{error}</div> : null}
      <ActionCard attention={attention} busy={busy || !ready} onReply={(action) => void reply(action)} />
      <form
        className="flex items-end gap-2 border-t border-border bg-background px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <Textarea
          rows={1}
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={t('inputPlaceholder')}
          disabled={!ready}
          className="max-h-40"
          data-testid="composer"
        />
        <Button type="submit" size="icon" disabled={!ready || busy || !text.trim()} aria-label={t('send')} data-testid="send">
          <Icon icon={SentIcon} />
        </Button>
      </form>
    </div>
  );
}
