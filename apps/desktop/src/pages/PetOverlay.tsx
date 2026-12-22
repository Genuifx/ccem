import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { PetBubble } from '@/components/pet-overlay/PetBubble';
import { PetOverlayCat } from '@/components/pet-overlay/PetOverlayCat';
import { usePetTheme } from '@/components/pet-overlay/usePetTheme';
import {
  applyPetEnabledTransition,
  collectVisibleInteractiveRect,
  createGenerationDedupedTrigger,
  createMountedRafScheduler,
  createSingleFlightRefreshRunner,
  hydrateNativeSessionDisplayWithGuard,
  type PetDisplayCacheEntry,
  type PetRect,
} from '@/lib/petInteraction';
import {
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

export function PetOverlay() {
  usePetTheme();
  const [petEnabled, setPetEnabled] = useState(false);
  const [listenersReady, setListenersReady] = useState(false);
  const [isHoveringCat, setIsHoveringCat] = useState(false);
  const [sessions, setSessions] = useState<PetNotificationSourceSession[]>([]);
  const [readIds, setReadIds] = useState<Set<string>>(() => new Set());
  const refreshTimerRef = useRef<number | null>(null);
  const petOverlayContentRef = useRef<HTMLDivElement | null>(null);
  const lastPetWindowSizeRef = useRef<{ width: number; height: number } | null>(null);
  const lastHitRegionsSignatureRef = useRef<string | null>(null);
  const petWindowMovedRef = useRef(false);
  const displayCacheRef = useRef<Map<string, PetDisplayCacheEntry>>(new Map());
  const refreshGenerationRef = useRef(0);
  const petEnabledRef = useRef(false);
  const listenersReadyRef = useRef(false);
  const mountedRef = useRef(true);

  const syncHitRegions = useCallback((force = false) => {
    if (!mountedRef.current || !petEnabledRef.current || document.hidden) {
      return;
    }
    const catHitArea = document.querySelector<HTMLElement>('[data-pet-cat-hit-area]');
    const bubbleEls = document.querySelectorAll<HTMLElement>('[data-pet-interactive="bubble"]');
    const dismissEls = document.querySelectorAll<HTMLElement>(
      '[data-pet-interactive="bubble-dismiss"]',
    );

    const catRect = catHitArea ? collectVisibleInteractiveRect(catHitArea) : null;
    const bubbleRects: PetRect[] = [];
    for (const el of bubbleEls) {
      const rect = collectVisibleInteractiveRect(el);
      if (rect) {
        bubbleRects.push(rect);
      }
    }
    const dismissRects: PetRect[] = [];
    for (const el of dismissEls) {
      const rect = collectVisibleInteractiveRect(el);
      if (rect) {
        dismissRects.push(rect);
      }
    }

    const regions = { catRect, bubbleRects, dismissRects };
    const signature = JSON.stringify(regions);
    if (!force && lastHitRegionsSignatureRef.current === signature) {
      return;
    }
    lastHitRegionsSignatureRef.current = signature;
    void invoke('set_pet_window_hit_regions', { regions }).catch((error) => {
      console.debug('Desktop pet hit-regions sync skipped:', error);
    });
  }, []);

  const hitSyncSchedulerRef = useRef<ReturnType<typeof createMountedRafScheduler> | null>(null);
  if (!hitSyncSchedulerRef.current) {
    hitSyncSchedulerRef.current = createMountedRafScheduler({
      isMounted: () => mountedRef.current,
      canRun: () => petEnabledRef.current && !document.hidden,
      run: (force) => {
        syncHitRegions(force);
      },
    });
  }

  const scheduleHitRegionsSync = useCallback((force = true) => {
    hitSyncSchedulerRef.current?.schedule(force);
  }, []);

  const syncPetWindowSize = useCallback((force = false) => {
    if (!mountedRef.current || !petEnabledRef.current) {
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

    if (!force && lastSize && lastSize.width === width && lastSize.height === height) {
      syncHitRegions();
      return;
    }

    lastPetWindowSizeRef.current = { width, height };
    void invoke('resize_pet_window', {
      width,
      height,
      preservePosition: petWindowMovedRef.current,
    })
      .then(() => {
        if (!mountedRef.current) {
          return;
        }
        // Re-sync hit rects after the native window & webview finish resizing.
        scheduleHitRegionsSync(true);
      })
      .catch((error) => {
        console.debug('Desktop pet resize skipped:', error);
      });
  }, [scheduleHitRegionsSync, syncHitRegions]);

  const sizeSyncSchedulerRef = useRef<ReturnType<typeof createMountedRafScheduler> | null>(null);
  if (!sizeSyncSchedulerRef.current) {
    sizeSyncSchedulerRef.current = createMountedRafScheduler({
      isMounted: () => mountedRef.current,
      canRun: () => petEnabledRef.current,
      run: (force) => {
        syncPetWindowSize(force);
      },
    });
  }

  const schedulePetWindowSizeSync = useCallback((force = true) => {
    sizeSyncSchedulerRef.current?.schedule(force);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      hitSyncSchedulerRef.current?.cancel();
      sizeSyncSchedulerRef.current?.cancel();
    };
  }, []);

  const refreshRunnerRef = useRef<ReturnType<typeof createSingleFlightRefreshRunner> | null>(null);
  if (!refreshRunnerRef.current) {
    refreshRunnerRef.current = createSingleFlightRefreshRunner({
      isEnabled: () => petEnabledRef.current,
      getGeneration: () => refreshGenerationRef.current,
      runIteration: async (shouldContinue) => {
        try {
          const [nativeSessions, interactiveSessions, readState] = await Promise.all([
            invoke<NativeSessionSummary[]>('list_native_sessions', {
              includeInitialPrompts: false,
            }),
            invoke<PetNotificationSourceSession[]>('list_interactive_sessions'),
            invoke<PetNotificationReadState>('get_pet_notification_read_state'),
          ]);
          if (!shouldContinue()) {
            return;
          }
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
              hydrateNativeSessionDisplayWithGuard({
                session,
                displayCache: displayCacheRef.current,
                shouldContinue,
                fetchPreview: (runtimeId) =>
                  invoke<ReplayBatch>('get_native_session_events', {
                    runtimeId,
                    sinceSeq: null,
                    limit: PET_EVENT_PREVIEW_LIMIT,
                    preview: true,
                  }),
                fetchSummary: (runtimeId) =>
                  invoke<NativeSessionSummary | null>('get_native_session_summary', {
                    runtimeId,
                  }),
              }),
            ),
          );
          if (!shouldContinue()) {
            return;
          }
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
      },
    });
  }

  const refresh = useCallback(() => {
    return refreshRunnerRef.current?.trigger() ?? Promise.resolve();
  }, []);

  const generationRefreshTriggerRef = useRef<ReturnType<typeof createGenerationDedupedTrigger> | null>(
    null,
  );
  if (!generationRefreshTriggerRef.current) {
    generationRefreshTriggerRef.current = createGenerationDedupedTrigger({
      getGeneration: () => refreshGenerationRef.current,
      trigger: () => {
        void refreshRunnerRef.current?.trigger();
      },
    });
  }

  const triggerInitialRefreshForGeneration = useCallback(() => {
    generationRefreshTriggerRef.current?.triggerOnceForCurrentGeneration();
  }, []);

  // Register event listeners FIRST before reading authoritative enabled state
  // and triggering initial refresh so startup events cannot be missed.
  useEffect(() => {
    const unlisteners: Array<() => void> = [];
    let cancelled = false;
    let enabledEventReceived = false;

    const setup = async () => {
      const enabledUnlisten = await listen<boolean>('pet-window-enabled-changed', (event) => {
        enabledEventReceived = true;
        applyPetEnabledTransition({
          nextEnabled: Boolean(event.payload),
          listenersReady: listenersReadyRef.current,
          onEnabledRefChange: (enabled) => {
            petEnabledRef.current = enabled;
          },
          onBumpGeneration: () => {
            refreshGenerationRef.current += 1;
          },
          onDisableCleanup: () => {
            refreshRunnerRef.current?.clearQueue();
            lastPetWindowSizeRef.current = null;
            lastHitRegionsSignatureRef.current = null;
            sizeSyncSchedulerRef.current?.cancel();
            hitSyncSchedulerRef.current?.cancel();
            setSessions([]);
            setIsHoveringCat(false);
          },
          onTriggerRefresh: () => {
            triggerInitialRefreshForGeneration();
          },
          onReenableSyncSize: () => {
            schedulePetWindowSizeSync(true);
          },
          onScheduleReactState: setPetEnabled,
        });
      });
      if (cancelled) {
        enabledUnlisten();
        return;
      }
      unlisteners.push(enabledUnlisten);

      const catHoverUnlisten = await listen<boolean>('pet-cat-hover-changed', (event) => {
        const nextHover = Boolean(event.payload) && petEnabledRef.current && !document.hidden;
        setIsHoveringCat((current) => (current === nextHover ? current : nextHover));
      });
      if (cancelled) {
        catHoverUnlisten();
        return;
      }
      unlisteners.push(catHoverUnlisten);

      const userMovedUnlisten = await listen<boolean>('pet-window-user-moved', (event) => {
        petWindowMovedRef.current = Boolean(event.payload);
        scheduleHitRegionsSync(true);
      });
      if (cancelled) {
        userMovedUnlisten();
        return;
      }
      unlisteners.push(userMovedUnlisten);

      const layoutChangedUnlisten = await listen('pet-window-layout-changed', () => {
        scheduleHitRegionsSync(true);
      });
      if (cancelled) {
        layoutChangedUnlisten();
        return;
      }
      unlisteners.push(layoutChangedUnlisten);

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
          return;
        }
        unlisteners.push(unlisten);
      }

      void invoke('notify_pet_window_ready').catch((error) => {
        console.debug('Desktop pet ready signal skipped:', error);
      });

      void invoke('set_pet_window_document_hidden', { hidden: document.hidden }).catch((error) => {
        console.debug('Desktop pet hidden sync skipped:', error);
      });

      try {
        const authoritativeEnabled = await invoke<boolean>('get_pet_window_enabled');
        if (!cancelled && !enabledEventReceived) {
          petEnabledRef.current = authoritativeEnabled;
          setPetEnabled(authoritativeEnabled);
        }
      } catch (error) {
        console.debug('Desktop pet enabled query skipped:', error);
      }

      if (!cancelled) {
        listenersReadyRef.current = true;
        setListenersReady(true);
      }
    };

    void setup();

    return () => {
      cancelled = true;
      listenersReadyRef.current = false;
      refreshGenerationRef.current += 1;
      hitSyncSchedulerRef.current?.cancel();
      sizeSyncSchedulerRef.current?.cancel();
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [refresh, scheduleHitRegionsSync, schedulePetWindowSizeSync, triggerInitialRefreshForGeneration]);

  useEffect(() => {
    petEnabledRef.current = petEnabled;
    if (!petEnabled || !listenersReady) {
      if (!petEnabled) {
        refreshGenerationRef.current += 1;
        refreshRunnerRef.current?.clearQueue();
        lastPetWindowSizeRef.current = null;
        lastHitRegionsSignatureRef.current = null;
        setSessions([]);
        setIsHoveringCat(false);
      }
      if (refreshTimerRef.current !== null) {
        window.clearInterval(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      return;
    }

    triggerInitialRefreshForGeneration();
    refreshTimerRef.current = window.setInterval(() => {
      void refresh();
    }, REFRESH_INTERVAL_MS);

    return () => {
      if (refreshTimerRef.current !== null) {
        window.clearInterval(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    };
  }, [listenersReady, petEnabled, refresh, triggerInitialRefreshForGeneration]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      const hidden = document.hidden;
      void invoke('set_pet_window_document_hidden', { hidden }).catch((error) => {
        console.debug('Desktop pet hidden sync skipped:', error);
      });
      if (hidden) {
        setIsHoveringCat(false);
      } else if (petEnabledRef.current) {
        schedulePetWindowSizeSync(true);
        scheduleHitRegionsSync(true);
      }
    };
    const handleWindowResize = () => {
      scheduleHitRegionsSync(true);
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('resize', handleWindowResize);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('resize', handleWindowResize);
    };
  }, [scheduleHitRegionsSync, schedulePetWindowSizeSync]);

  const notifications = useMemo(
    () => buildPetNotifications(sessions, readIds),
    [readIds, sessions],
  );
  const hasNotifications = notifications.length > 0;

  useEffect(() => {
    if (!listenersReady) {
      return;
    }
    if (!petEnabled) {
      lastPetWindowSizeRef.current = null;
    }
    void invoke('set_pet_window_content_visible', { visible: petEnabled }).catch((error) => {
      console.debug('Desktop pet visibility skipped:', error);
    });
  }, [listenersReady, petEnabled]);

  useEffect(() => {
    if (!petEnabled) {
      return;
    }
    const content = petOverlayContentRef.current;
    if (!content) {
      return;
    }

    syncPetWindowSize();
    syncHitRegions(true);
    const observer = new ResizeObserver(() => {
      syncPetWindowSize();
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [hasNotifications, notifications.length, petEnabled, syncHitRegions, syncPetWindowSize]);

  const handlePetDragStart = useCallback(() => {
    void invoke('set_pet_window_dragging', { dragging: true }).catch((error) => {
      console.debug('Desktop pet drag start skipped:', error);
    });
  }, []);

  const handlePetDragEnd = useCallback(() => {
    void invoke('set_pet_window_dragging', { dragging: false })
      .then(() => {
        if (!mountedRef.current) {
          return;
        }
        syncHitRegions(true);
      })
      .catch((error) => {
        console.debug('Desktop pet drag end skipped:', error);
      });
  }, [syncHitRegions]);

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
            <div className="relative z-10 flex min-h-[136px] flex-col gap-1.5 pb-5">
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
            isHoveringCat={isHoveringCat}
            notification={notifications[0] ?? null}
            onDragStart={handlePetDragStart}
            onDragEnd={handlePetDragEnd}
          />
        </div>
      ) : null}
    </main>
  );
}
