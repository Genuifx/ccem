import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { PetBubble } from '@/components/pet-overlay/PetBubble';
import { PetOverlayCat } from '@/components/pet-overlay/PetOverlayCat';
import {
  buildPetDisplayFromEvents,
  buildPetNotifications,
  type PetNotificationSourceSession,
} from '@/lib/petNotifications';
import type {
  NativeSessionSummary,
  PetNotificationReadState,
  ReplayBatch,
} from '@/lib/tauri-ipc';
import type { PetNotificationItem, PetOpenSessionRequest } from '@/types/pet';

const REFRESH_INTERVAL_MS = 10000;
const PET_EVENT_PREVIEW_LIMIT = 60;
const PET_OVERLAY_WINDOW_PADDING = 10;

interface PetDisplayCacheEntry {
  signature: string;
  title: string | null;
  latestModelOutput: string | null;
}

function readIdsFromState(state: PetNotificationReadState): Set<string> {
  return new Set(state.readNotificationIds || []);
}

function optimisticallyMarkNotificationRead(
  current: ReadonlySet<string>,
  notificationId: string,
): Set<string> {
  const next = new Set(current);
  next.add(notificationId);
  return next;
}

function revertOptimisticNotificationRead(
  current: ReadonlySet<string>,
  notificationId: string,
): Set<string> {
  const next = new Set(current);
  next.delete(notificationId);
  return next;
}

function pruneDisplayCache(
  displayCache: Map<string, PetDisplayCacheEntry>,
  activeKeys: ReadonlySet<string>,
) {
  for (const key of displayCache.keys()) {
    if (!activeKeys.has(key)) {
      displayCache.delete(key);
    }
  }
}

async function hydrateNativeSessionDisplay(
  session: NativeSessionSummary,
  displayCache: Map<string, PetDisplayCacheEntry>,
): Promise<PetNotificationSourceSession> {
  const cacheKey = `native:${session.runtime_id}`;
  const signature = `${session.updated_at || session.created_at}:${session.last_event_seq ?? 'none'}:${session.status}`;
  const cached = displayCache.get(cacheKey);
  if (cached?.signature === signature) {
    return {
      ...session,
      title: cached.title,
      latestModelOutput: cached.latestModelOutput,
    };
  }

  try {
    const batch = await invoke<ReplayBatch>('get_native_session_events', {
      runtimeId: session.runtime_id,
      sinceSeq: null,
      limit: PET_EVENT_PREVIEW_LIMIT,
      preview: true,
    });
    const display = buildPetDisplayFromEvents(batch.events);
    displayCache.set(cacheKey, {
      signature,
      title: display.title,
      latestModelOutput: display.latestModelOutput,
    });
    return {
      ...session,
      title: display.title,
      latestModelOutput: display.latestModelOutput,
    };
  } catch (error) {
    console.debug('Desktop pet event preview skipped:', error);
    return session;
  }
}

export function PetOverlay() {
  const [petEnabled, setPetEnabled] = useState(true);
  const [sessions, setSessions] = useState<PetNotificationSourceSession[]>([]);
  const [readIds, setReadIds] = useState<Set<string>>(() => new Set());
  const refreshTimerRef = useRef<number | null>(null);
  const petOverlayContentRef = useRef<HTMLDivElement | null>(null);
  const lastPetWindowSizeRef = useRef<{ width: number; height: number } | null>(null);
  const petWindowMovedRef = useRef(false);
  const displayCacheRef = useRef<Map<string, PetDisplayCacheEntry>>(new Map());
  const refreshInFlightRef = useRef(false);
  const refreshQueuedRef = useRef(false);
  const petEnabledRef = useRef(true);

  const refresh = useCallback(async () => {
    if (!petEnabledRef.current) {
      return;
    }
    if (refreshInFlightRef.current) {
      refreshQueuedRef.current = true;
      return;
    }

    refreshInFlightRef.current = true;
    try {
      do {
        refreshQueuedRef.current = false;
        if (!petEnabledRef.current) {
          break;
        }
        try {
          const [nativeSessions, interactiveSessions, readState] = await Promise.all([
            invoke<NativeSessionSummary[]>('list_native_sessions'),
            invoke<PetNotificationSourceSession[]>('list_interactive_sessions'),
            invoke<PetNotificationReadState>('get_pet_notification_read_state'),
          ]);
          const nextReadIds = readIdsFromState(readState);
          const candidateNotifications = buildPetNotifications(
            [...nativeSessions, ...interactiveSessions],
            nextReadIds,
          );
          const nativeByRuntimeId = new Map(
            nativeSessions.map((session) => [session.runtime_id, session]),
          );
          const candidateNativeSessions = candidateNotifications
            .map((item) => nativeByRuntimeId.get(item.runtimeId))
            .filter((session): session is NativeSessionSummary => Boolean(session));
          const activeCacheKeys = new Set(
            candidateNativeSessions.map((session) => `native:${session.runtime_id}`),
          );
          pruneDisplayCache(displayCacheRef.current, activeCacheKeys);

          const hydratedNativeSessions = await Promise.all(
            candidateNativeSessions.map((session) =>
              hydrateNativeSessionDisplay(session, displayCacheRef.current),
            ),
          );
          const hydratedByRuntimeId = new Map(
            hydratedNativeSessions.map((session) => [
              'runtime_id' in session ? session.runtime_id : session.id,
              session,
            ]),
          );
          const candidateInteractiveIds = new Set(
            candidateNotifications
              .filter((item) => !nativeByRuntimeId.has(item.runtimeId))
              .map((item) => item.runtimeId),
          );
          const candidateInteractiveSessions = interactiveSessions.filter((session) => {
            const id = 'runtime_id' in session ? session.runtime_id : session.id;
            return candidateInteractiveIds.has(id);
          });
          setSessions([
            ...Array.from(hydratedByRuntimeId.values()),
            ...candidateInteractiveSessions,
          ]);
          setReadIds(nextReadIds);
        } catch (error) {
          console.debug('Desktop pet refresh skipped:', error);
        }
      } while (refreshQueuedRef.current && petEnabledRef.current);
    } finally {
      refreshInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    petEnabledRef.current = petEnabled;
    if (!petEnabled) {
      lastPetWindowSizeRef.current = null;
      if (refreshTimerRef.current !== null) {
        window.clearInterval(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      return;
    }

    void refresh();
    refreshTimerRef.current = window.setInterval(() => {
      void refresh();
    }, REFRESH_INTERVAL_MS);

    return () => {
      if (refreshTimerRef.current !== null) {
        window.clearInterval(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    };
  }, [petEnabled, refresh]);

  useEffect(() => {
    const unlisteners: Array<() => void> = [];
    let cancelled = false;

    const setup = async () => {
      const enabledUnlisten = await listen<boolean>('pet-window-enabled-changed', (event) => {
        const nextEnabled = Boolean(event.payload);
        petEnabledRef.current = nextEnabled;
        setPetEnabled(nextEnabled);
      });
      if (cancelled) {
        enabledUnlisten();
        return;
      }
      unlisteners.push(enabledUnlisten);

      const eventNames = [
        'native-session-updated',
        'session-updated',
        'task-completed',
        'task-error',
        'session-interrupted',
        'pet-notification-read-state-updated',
      ];

      for (const eventName of eventNames) {
        const unlisten = await listen(eventName, () => {
          void refresh();
        });
        if (cancelled) {
          unlisten();
        } else {
          unlisteners.push(unlisten);
        }
      }
    };

    void setup();

    return () => {
      cancelled = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [refresh]);

  const notifications = useMemo(
    () => buildPetNotifications(sessions, readIds),
    [readIds, sessions],
  );
  const hasNotifications = notifications.length > 0;

  useEffect(() => {
    if (!petEnabled) {
      lastPetWindowSizeRef.current = null;
    }
    void invoke('set_pet_window_content_visible', { visible: petEnabled }).catch((error) => {
      console.debug('Desktop pet visibility skipped:', error);
    });
  }, [petEnabled]);

  const syncPetWindowSize = useCallback(() => {
    if (!petEnabled) {
      return;
    }

    const content = petOverlayContentRef.current;
    if (!content) {
      return;
    }

    const rect = content.getBoundingClientRect();
    const width = Math.ceil(rect.width + PET_OVERLAY_WINDOW_PADDING * 2);
    const height = Math.ceil(rect.height + PET_OVERLAY_WINDOW_PADDING * 2);
    const lastSize = lastPetWindowSizeRef.current;

    if (lastSize && lastSize.width === width && lastSize.height === height) {
      return;
    }

    lastPetWindowSizeRef.current = { width, height };
    void invoke('resize_pet_window', {
      width,
      height,
      preservePosition: petWindowMovedRef.current,
    }).catch((error) => {
      console.debug('Desktop pet resize skipped:', error);
    });
  }, [petEnabled]);

  useEffect(() => {
    if (!petEnabled) {
      return;
    }
    const content = petOverlayContentRef.current;
    if (!content) {
      return;
    }

    syncPetWindowSize();
    const observer = new ResizeObserver(() => {
      syncPetWindowSize();
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [hasNotifications, notifications.length, petEnabled, syncPetWindowSize]);

  const markPetWindowMoved = useCallback(() => {
    petWindowMovedRef.current = true;
  }, []);

  const openNotification = useCallback(async (item: PetNotificationItem) => {
    if (item.markReadOnOpen) {
      setReadIds((current) => optimisticallyMarkNotificationRead(current, item.id));
    }

    const request: PetOpenSessionRequest = {
      notificationId: item.id,
      runtimeId: item.runtimeId,
      providerSessionId: item.providerSessionId,
      provider: item.provider,
      status: item.status,
      markRead: item.markReadOnOpen,
    };

    try {
      await invoke('open_pet_notification', { request });
      await refresh();
    } catch (error) {
      if (item.markReadOnOpen) {
        setReadIds((current) => revertOptimisticNotificationRead(current, item.id));
      }
      console.debug('Desktop pet open skipped:', error);
    }
  }, [refresh]);

  const dismissNotification = useCallback(async (item: PetNotificationItem) => {
    try {
      const readState = await invoke<PetNotificationReadState>('mark_pet_notification_read', {
        notificationId: item.id,
      });
      setReadIds(readIdsFromState(readState));
      await refresh();
    } catch (error) {
      console.debug('Desktop pet dismiss skipped:', error);
    }
  }, [refresh]);

  return (
    <main className="pointer-events-none h-screen w-screen bg-transparent">
      {petEnabled ? (
        <div
          ref={petOverlayContentRef}
          data-pet-overlay-content
          className="absolute bottom-2 right-2 flex items-end gap-0"
        >
          {hasNotifications ? (
            <div className="relative z-10 flex h-[136px] flex-col gap-1 pb-5">
              {notifications.map((item) => (
                <PetBubble
                  key={item.id}
                  item={item}
                  onDismiss={dismissNotification}
                  onOpen={openNotification}
                />
              ))}
            </div>
          ) : null}
          <PetOverlayCat
            active={petEnabled}
            className={hasNotifications ? '-ml-[72px]' : 'ml-0'}
            notification={notifications[0] ?? null}
            onDragStart={markPetWindowMoved}
          />
        </div>
      ) : null}
    </main>
  );
}
