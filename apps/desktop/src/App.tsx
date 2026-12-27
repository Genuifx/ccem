import { Suspense, lazy, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { DeleteEnvConfirmDialog } from '@/components/DeleteEnvConfirmDialog';
import { createDeleteGuard } from '@/lib/asyncGuard';
import { ENV_PRESETS, resolvePermissionModeName } from '@ccem/core/browser';
import type { PermissionModeName } from '@ccem/core/browser';
import { AppLayout } from '@/components/layout';
import type { WorkspaceSessionLinkRequest } from '@/components/workspace/WorkspaceSessionLinkContext';
import { Workspace } from '@/pages/Workspace';
// Primary pages render in the urgent navigation commit. Keep code splitting
// inside expensive detail panels instead of suspending the whole destination.
import { Analytics as AnalyticsPage, primeAnalyticsPage } from '@/pages/Analytics';
import { Environments as EnvironmentsPage } from '@/pages/Environments';
import { Skills as SkillsPage } from '@/pages/Skills';
import { History as HistoryPage, primeHistoryPage } from '@/pages/History';
import { Sessions as SessionsPage } from '@/pages/Sessions';
import { CronTasks as CronTasksPage } from '@/pages/CronTasks';
import { ProxyDebug as ProxyDebugPage } from '@/pages/ProxyDebug';
import { ChatApp as ChatAppPage } from '@/pages/ChatApp';
import { Settings as SettingsPage } from '@/pages/Settings';
import { useAppStore, type Environment, type LaunchClient } from '@/store';
import { useTauriCommands } from '@/hooks/useTauriCommands';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useLeadAttention } from '@/hooks/useLeadAttention';
import { useZoom } from '@/hooks/useZoom';
import { useWebcontentLifecycle } from '@/hooks/useWebcontentLifecycle';
import { hasRecoveredWebcontent } from '@/lib/webcontentRecovery';
import { recoveryDraftDiagnostics } from '@/lib/recoveryDrafts';
import { Toaster, toast } from 'sonner';
import { LocaleProvider, useLocale } from '@/locales';
import { shallow } from 'zustand/shallow';
import { TooltipProvider } from '@/components/ui/tooltip';
import { scheduleAfterFirstPaint } from '@/lib/idle';
import { StartupSplash } from '@/components/layout/StartupSplash';
import { Onboarding } from '@/components/onboarding/Onboarding';
import { useOnboarding } from '@/components/onboarding/useOnboarding';
import { useStartup } from '@/hooks/useStartup';
import type { PetOpenSessionRequest } from '@/types/pet';
import { AppUpdateProvider } from '@/components/app-update/AppUpdateProvider';
import { runExclusiveLaunch } from '@/components/sessions/sessionLaunchAction';
import {
  NativeBackgroundTaskAppGuardProvider,
  useNativeBackgroundTaskAppGuard,
} from '@/components/NativeBackgroundTaskAppGuard';
import {
  formatInteractiveSessionLaunchError,
  isInteractiveSessionTerminalOpenError,
} from '@/lib/interactiveSessionLaunch';
import {
  createComposeNavEntry,
  createTabNavEntry,
  type NavEntry,
  type NavigationDirection,
  type NavigationHistoryState,
  type NonWorkspaceTab,
  type WorkspaceComposeTarget,
  type WorkspaceSessionTarget,
} from '@/lib/navigationHistory';
import {
  createNavigationCoordinator,
  type NavigationCoordinator,
  type OptimisticWorkspaceReplayResult,
  type WorkspaceSessionReplayOutcome,
} from '@/lib/navigationCoordinator';
import {
  createMouseSideButtonTracker,
  isEventInsideBrowserPanel,
  isMacOSPlatform,
  resolveNavigationKeyDirection,
} from '@/lib/navigationInput';

export interface WorkspaceNavigationBridge {
  getCurrentEntry: () => NavEntry;
  activateCompose: (target: WorkspaceComposeTarget, token: number) => void;
  replaySessionSync?: (
    target: WorkspaceSessionTarget,
    token: number,
    preTraversalState: NavigationHistoryState,
  ) => OptimisticWorkspaceReplayResult | null;
  replaySession: (
    target: WorkspaceSessionTarget,
    token: number,
  ) => Promise<WorkspaceSessionReplayOutcome>;
}

const NON_WORKSPACE_TABS: ReadonlySet<string> = new Set([
  'sessions',
  'environments',
  'skills',
  'history',
  'cron',
  'chat-app',
  'analytics',
  'proxy-debug',
  'settings',
]);

function isNonWorkspaceTab(tab: string): tab is NonWorkspaceTab {
  return NON_WORKSPACE_TABS.has(tab);
}

interface CcemControlRequest {
  kind?: string;
  link?: string;
}

interface TrayOpenTabRequest {
  tab?: string;
}

const EnvironmentDialogComponent = lazy(async () =>
  import('@/components/EnvironmentDialog').then((m) => ({ default: m.EnvironmentDialog }))
);

// Keep hidden Workspace from re-rendering when switching among non-Workspace tabs.
const MemoizedWorkspace = memo(Workspace);

function normalizeAppPermissionMode(value: unknown): PermissionModeName | null {
  return typeof value === 'string' ? resolvePermissionModeName(value) : null;
}

function AppContent() {
  const { t } = useLocale();
  const { requestQuit } = useNativeBackgroundTaskAppGuard();
  const FOCUS_SYNC_INTERVAL_MS = 5000;
  const FOCUS_SYNC_DELAY_MS = 180;
  const perfAutopilotEnabled = import.meta.env.DEV && import.meta.env.VITE_PERF_AUTOPILOT === '1';
  const [activeTab, setActiveTab] = useState('workspace');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogMode, setDialogMode] = useState<'add' | 'edit'>('add');
  const [editingEnvName, setEditingEnvName] = useState<string | undefined>();
  const [onboardingPreset, setOnboardingPreset] = useState<string | null>(null);
  const [pendingDeleteEnv, setPendingDeleteEnv] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // Synchronous re-entry guard: React state can't block a second confirm within
  // the same tick, so a fast double-submit would hit the backend twice.
  const deleteEnvGuardRef = useRef(createDeleteGuard());
  const [startupSplashVisible, setStartupSplashVisible] = useState(true);
  const [petOpenRequest, setPetOpenRequest] = useState<(PetOpenSessionRequest & { navToken?: number }) | null>(null);
  const [workspaceSessionLinkRequest, setWorkspaceSessionLinkRequest] = useState<{ id: number; link: string; navToken?: number } | null>(null);
  const [workspaceComposeSeed, setWorkspaceComposeSeed] = useState<{ id: number; value: string; navToken?: number } | null>(null);
  const [workspaceRuntimeSessionRequest, setWorkspaceRuntimeSessionRequest] = useState<({ id: number; navToken: number } & WorkspaceSessionLinkRequest) | null>(null);
  const lastFocusSyncAtRef = useRef(0);
  const launchInFlightRef = useRef<Set<string>>(new Set());
  const workspaceNavBridgeRef = useRef<WorkspaceNavigationBridge | null>(null);
  const navigationCoordinatorRef = useRef<NavigationCoordinator | null>(null);
  if (!navigationCoordinatorRef.current) {
    const storeState = useAppStore.getState();
    navigationCoordinatorRef.current = createNavigationCoordinator(
      createComposeNavEntry(storeState.selectedWorkingDir || storeState.defaultWorkingDir || null),
    );
  }
  const navigationCoordinator = navigationCoordinatorRef.current;

  const handlePetOpenHandled = useCallback(() => {
    setPetOpenRequest(null);
  }, []);

  const handleSessionLinkHandled = useCallback(() => {
    setWorkspaceSessionLinkRequest(null);
  }, []);

  const { setEnvironments, setCurrentEnv, setPermissionMode, setDefaultMode, setContinuousUsageDays, setCompanion, environments, launchClient, error, setError } = useAppStore(
    (state) => ({
      setEnvironments: state.setEnvironments,
      setCurrentEnv: state.setCurrentEnv,
      setPermissionMode: state.setPermissionMode,
      setDefaultMode: state.setDefaultMode,
      setContinuousUsageDays: state.setContinuousUsageDays,
      setCompanion: state.setCompanion,
      environments: state.environments,
      launchClient: state.launchClient,
      error: state.error,
      setError: state.setError,
    }),
    shallow
  );

  const {
    loadEnvironments,
    loadCurrentEnv,
    loadSessions,
    loadAppConfig,
    launchClaudeCode,
    openInteractiveSessionInTerminal,
    addEnvironment,
    switchEnvironment,
    updateEnvironment,
    deleteEnvironment,
    loadFromRemote,
  } = useTauriCommands();

  const refreshCriticalData = useCallback(async () => {
    const settingsPromise = invoke<{
      defaultMode: string | null;
      enabledEnvironments?: string[] | null;
    }>('get_settings')
      .then((settings) => {
        const defaultMode = normalizeAppPermissionMode(settings.defaultMode);
        if (defaultMode) {
          setDefaultMode(defaultMode);
          setPermissionMode(defaultMode);
        }
        // Prefer full settings payload; keep explicit null as legacy all-enabled.
        useAppStore.getState().setEnabledEnvironments(settings.enabledEnvironments ?? null);
      })
      .catch(() => {
        const saved = localStorage.getItem('ccem-settings');
        if (!saved) {
          return;
        }
        try {
          const settings = JSON.parse(saved) as {
            defaultMode?: unknown;
            enabledEnvironments?: string[] | null;
          };
          const defaultMode = normalizeAppPermissionMode(settings.defaultMode);
          if (defaultMode) {
            setDefaultMode(defaultMode);
            setPermissionMode(defaultMode);
          }
          if ('enabledEnvironments' in settings) {
            useAppStore.getState().setEnabledEnvironments(settings.enabledEnvironments ?? null);
          }
        } catch {
          // Ignore corrupt local fallback settings.
        }
      });
    const envPromise = loadEnvironments().catch(() => {
      // Fallback to presets if Tauri is not available (dev mode)
      const envList: Environment[] = Object.entries(ENV_PRESETS).map(([name, config]) => ({
        name,
        baseUrl: config.ANTHROPIC_BASE_URL || '',
        defaultOpusModel: config.ANTHROPIC_DEFAULT_OPUS_MODEL || '',
        defaultSonnetModel: config.ANTHROPIC_DEFAULT_SONNET_MODEL,
        defaultHaikuModel: config.ANTHROPIC_DEFAULT_HAIKU_MODEL,
        runtimeModel: config.ANTHROPIC_MODEL || 'opus',
        bypassProxy: Boolean(config.CCEM_BYPASS_PROXY),
        limitWriteTools: Boolean(config.CCEM_LIMIT_WRITE_TOOLS),
      }));
      envList.unshift({
        name: 'official',
        baseUrl: 'https://api.anthropic.com',
        defaultOpusModel: '',
        defaultHaikuModel: 'claude-3-5-haiku-20241022',
        runtimeModel: 'opus',
        bypassProxy: false,
        limitWriteTools: false,
      });
      setEnvironments(envList);
    });
    const currentEnvPromise = loadCurrentEnv().catch(() => {
      setCurrentEnv('official');
    });

    await Promise.allSettled([
      settingsPromise,
      envPromise,
      currentEnvPromise,
    ]);
  }, [
    loadEnvironments,
    loadCurrentEnv,
    setEnvironments,
    setCurrentEnv,
    setDefaultMode,
    setPermissionMode,
  ]);

  const { ready: startupReady, phase: startupPhase } = useStartup(refreshCriticalData);
  useLeadAttention(startupReady);
  const onboarding = useOnboarding(startupReady, environments);
  // A committed startup screen proves renderer liveness even while native
  // recovery is pending. useStartup still gates access to the workspace.
  useWebcontentLifecycle(true);
  const recoveryNoticeShownRef = useRef(false);
  useEffect(() => {
    if (!startupReady || startupSplashVisible || recoveryNoticeShownRef.current
      || !hasRecoveredWebcontent()) return;
    recoveryNoticeShownRef.current = true;
    toast.info(t(recoveryDraftDiagnostics().uncertain > 0
      ? 'common.webcontentRecoveredUncertain'
      : 'common.webcontentRecovered'));
  }, [startupReady, startupSplashVisible, t]);

  const surfaceBackgroundTerminalPartial = useCallback((error: unknown) => {
    if (!isInteractiveSessionTerminalOpenError(error)) {
      return;
    }

    toast.error(
      t('workspace.terminalSessionCreatedOpenFailed').replace(
        '{error}',
        formatInteractiveSessionLaunchError(error.terminalError),
      ),
      {
        action: {
          label: t('common.retry'),
          onClick: () => {
            void openInteractiveSessionInTerminal(
              error.sessionId,
              undefined,
              { notifyOnError: false },
            )
              .then(() => toast.success(t('workspace.nativeHandoffDone')))
              .catch(() => {
                toast.error(t('workspace.nativeHandoffFailed'));
              });
          },
        },
      },
    );
  }, [openInteractiveSessionInTerminal, t]);

  // Only the expensive content within these pages still needs prefetching.
  const prefetchTab = useCallback((tab: string) => {
    switch (tab) {
      case 'analytics':
        primeAnalyticsPage();
        return;
      case 'history':
        primeHistoryPage();
        return;
      default:
        return;
    }
  }, []);

  const revealWorkspaceTab = useCallback(() => {
    prefetchTab('workspace');
    setActiveTab('workspace');
  }, [prefetchTab]);

  // Tab switches must stay urgent. Wrapping setActiveTab in startTransition
  // let the 140ms active-session poll (urgent setEvents batches) interrupt the
  // transition render faster than it could finish, so long transcripts starved
  // the switch and every entry point (sidebar / menu / ⌘N / tray) went dead.
  // An urgent tab update alone cannot guarantee a lazy page's later Suspense
  // retry will commit. Import primary pages up front so the same urgent commit
  // includes their content, even when deferred transcript work is delayed.
  const navigateToTab = useCallback((tab: string) => {
    if (isNonWorkspaceTab(tab)) {
      navigationCoordinator.recordNavigation(createTabNavEntry(tab));
    } else if (tab === 'workspace') {
      const storeState = useAppStore.getState();
      const entry = workspaceNavBridgeRef.current?.getCurrentEntry()
        ?? createComposeNavEntry(storeState.selectedWorkingDir || storeState.defaultWorkingDir || null);
      navigationCoordinator.recordNavigation(entry);
    }
    prefetchTab(tab);
    setActiveTab(tab);
  }, [navigationCoordinator, prefetchTab]);

  const traverseNavigationHistory = useCallback((direction: NavigationDirection) => {
    void navigationCoordinator.traverse(direction, {
      activateTab: (tab) => {
        prefetchTab(tab);
        setActiveTab(tab);
      },
      activateWorkspaceCompose: (target, token) => {
        prefetchTab('workspace');
        setActiveTab('workspace');
        workspaceNavBridgeRef.current?.activateCompose(target, token);
      },
      replayWorkspaceSessionSync: (target, token, preTraversalState) =>
        workspaceNavBridgeRef.current?.replaySessionSync?.(target, token, preTraversalState) ?? null,
      replayWorkspaceSession: async (target, token) => {
        const bridge = workspaceNavBridgeRef.current;
        if (!bridge) {
          return { status: 'not_found' };
        }
        return bridge.replaySession(target, token);
      },
      onSkippedMissing: () => {
        toast.info(t('navigation.entryMissingSkipped'));
      },
      onReplayError: () => {
        toast.error(t('navigation.replayLoadFailed'));
      },
    });
  }, [navigationCoordinator, prefetchTab, t]);

  const handleGoBack = useCallback(() => {
    traverseNavigationHistory('back');
  }, [traverseNavigationHistory]);

  const handleGoForward = useCallback(() => {
    traverseNavigationHistory('forward');
  }, [traverseNavigationHistory]);

  // Keyboard shortcuts (⌘[/⌘] on macOS, Alt+←/Alt+→ elsewhere) and mouse side
  // buttons (button 3/4) for back/forward navigation. Both ignore events inside
  // the embedded BrowserPanel so webpage navigation is never hijacked.
  useEffect(() => {
    const isMac = isMacOSPlatform();
    const mouseTracker = createMouseSideButtonTracker();

    const handleKeyDown = (event: KeyboardEvent) => {
      const direction = resolveNavigationKeyDirection(event, {
        isMac,
        activeElement: document.activeElement,
      });
      if (!direction) return;
      event.preventDefault();
      traverseNavigationHistory(direction);
    };

    const handleMouseDown = (event: MouseEvent) => {
      const insideBrowser = isEventInsideBrowserPanel(event.target, document.activeElement);
      if (mouseTracker.handleMouseDown(event.button, insideBrowser)) {
        event.preventDefault();
      }
    };

    const handleMouseUp = (event: MouseEvent) => {
      const insideBrowser = isEventInsideBrowserPanel(event.target, document.activeElement);
      const direction = mouseTracker.handleMouseUp(event.button, insideBrowser);
      if (!direction) return;
      event.preventDefault();
      traverseNavigationHistory(direction);
    };

    const handleAuxClick = (event: MouseEvent) => {
      const insideBrowser = isEventInsideBrowserPanel(event.target, document.activeElement);
      const direction = mouseTracker.handleAuxClick(event.button, insideBrowser);
      if (!direction) return;
      event.preventDefault();
      traverseNavigationHistory(direction);
    };

    const handleBlur = () => {
      mouseTracker.reset();
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('auxclick', handleAuxClick);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('auxclick', handleAuxClick);
      window.removeEventListener('blur', handleBlur);
    };
  }, [traverseNavigationHistory]);

  const handleStartupSplashExitComplete = useCallback(() => {
    setStartupSplashVisible(false);
  }, []);

  useEffect(() => {
    if (!startupReady) {
      setStartupSplashVisible(true);
    }
  }, [startupReady]);

  const openWorkspaceCronCreate = useCallback(() => {
    const navToken = navigationCoordinator.beginNavigation();
    setWorkspaceComposeSeed({ id: Date.now(), value: '/ccem-cron ', navToken });
    revealWorkspaceTab();
  }, [navigationCoordinator, revealWorkspaceTab]);

  const openCronRunSessionLink = useCallback((link: string) => {
    const navToken = navigationCoordinator.beginNavigation();
    // Stay on Cron until Workspace confirms the link resolves (including >240
    // older sessions); on failure, Cron remains visible and cursor stays intact.
    setWorkspaceSessionLinkRequest({ id: Date.now(), link, navToken });
  }, [navigationCoordinator]);

  const openWorkspaceRuntimeSession = useCallback((target: WorkspaceSessionLinkRequest) => {
    const navToken = navigationCoordinator.beginNavigation();
    setWorkspaceRuntimeSessionRequest({ id: Date.now(), ...target, navToken });
  }, [navigationCoordinator]);

  useEffect(() => {
    if (!perfAutopilotEnabled) {
      return;
    }

    const sequence = [
      { delayMs: 1200, tab: 'workspace' },
      { delayMs: 4200, tab: 'sessions' },
      { delayMs: 7600, tab: 'history' },
      { delayMs: 11000, tab: 'analytics' },
      { delayMs: 14500, tab: 'workspace' },
    ] as const;

    const timers = sequence.map(({ delayMs, tab }) => (
      window.setTimeout(() => {
        navigateToTab(tab);
      }, delayMs)
    ));

    return () => {
      timers.forEach((timerId) => window.clearTimeout(timerId));
    };
  }, [navigateToTab, perfAutopilotEnabled]);

  // Show global errors as toast notifications
  useEffect(() => {
    if (error) {
      toast.error(error);
      // Clear error after showing toast to prevent re-triggering
      setError(null);
    }
  }, [error, setError]);

  // Listen for tray menu events
  useEffect(() => {
    const unlisteners: (() => void)[] = [];
    let cancelled = false;

    const setupListeners = async () => {
      try {
        const listener1 = await listen('tray-launch-claude', () => {
          void handleLaunch().catch((error) => {
            surfaceBackgroundTerminalPartial(error);
          });
        });
        if (cancelled) {
          listener1();
          return;
        }
        unlisteners.push(listener1);

        const listener2 = await listen('navigate-to-settings', () => {
          navigateToTab('settings');
        });
        if (cancelled) {
          listener2();
          return;
        }
        unlisteners.push(listener2);

        const listener3 = await listen<{ env: string }>('env-changed', (event) => {
          setCurrentEnv(event.payload.env);
        });
        if (cancelled) {
          listener3();
          return;
        }
        unlisteners.push(listener3);

        const listener4 = await listen<{ perm: string }>('perm-changed', (event) => {
          setPermissionMode(event.payload.perm as PermissionModeName);
        });
        if (cancelled) {
          listener4();
          return;
        }
        unlisteners.push(listener4);

        const listener5 = await listen<PetOpenSessionRequest>('pet-open-session', (event) => {
          const navToken = navigationCoordinator.beginNavigation();
          setPetOpenRequest({ ...event.payload, navToken });
        });
        if (cancelled) {
          listener5();
          return;
        }
        unlisteners.push(listener5);

        const listener6 = await listen<CcemControlRequest>('ccem-control-request', (event) => {
          if (event.payload?.kind !== 'openSession' || typeof event.payload.link !== 'string') {
            return;
          }
          const navToken = navigationCoordinator.beginNavigation();
          setWorkspaceSessionLinkRequest({ id: Date.now(), link: event.payload.link, navToken });
        });
        if (cancelled) {
          listener6();
          return;
        }
        unlisteners.push(listener6);

        const listener7 = await listen<TrayOpenTabRequest>('tray-open-tab', (event) => {
          if (typeof event.payload?.tab === 'string') {
            navigateToTab(event.payload.tab);
          }
        });
        if (cancelled) {
          listener7();
          return;
        }
        unlisteners.push(listener7);
      } catch (err) {
        console.error('Failed to setup tray event listeners:', err);
      }
    };

    setupListeners();

    return () => {
      cancelled = true;
      unlisteners.forEach(fn => fn());
    };
  }, [
    navigateToTab,
    navigationCoordinator,
    revealWorkspaceTab,
    setCurrentEnv,
    setPermissionMode,
    surfaceBackgroundTerminalPartial,
  ]);

  const refreshDeferredData = useCallback(async () => {
    const appConfigPromise = loadAppConfig().catch((err) => {
      console.error('Failed to load app config:', err);
    });
    const sessionsPromise = loadSessions().catch((err) => {
      console.error('Failed to load sessions:', err);
    });
    const statsPromise = invoke<number | null>('get_cached_usage_streak')
      .then((days) => {
        // A late disk read must never replace a newly opened analytics view.
        if (days != null && useAppStore.getState().usageStats === null) {
          setContinuousUsageDays(days);
        }
      })
      .catch(() => {
        console.debug('Usage stats not available during deferred dashboard refresh');
      });
    const companionPromise = invoke<import('@/store').Companion | null>('get_companion')
      .then((c) => setCompanion(c))
      .catch(() => {});

    await Promise.allSettled([
      appConfigPromise,
      sessionsPromise,
      statsPromise,
      companionPromise,
    ]);
  }, [
    loadAppConfig,
    loadSessions,
    setContinuousUsageDays,
    setCompanion,
  ]);


  useEffect(() => {
    if (!startupReady) {
      return;
    }

    let cancelled = false;

    const cancelDeferredRefresh = scheduleAfterFirstPaint(() => {
      if (!cancelled) {
        void refreshDeferredData();
      }
    }, { delayMs: 220, timeoutMs: 1200 });

    return () => {
      cancelled = true;
      cancelDeferredRefresh();
    };
  }, [startupReady, refreshDeferredData]);

  // Re-sync with CLI config when window regains focus
  // This ensures desktop stays in sync when user modifies env via `ccem add/del/use` in terminal
  // Skip environment reload when a dialog is open to avoid resetting in-progress edits
  useEffect(() => {
    let timeoutId: number | null = null;
    let idleId: number | null = null;
    const requestIdle = window.requestIdleCallback?.bind(window);
    const cancelIdle = window.cancelIdleCallback?.bind(window);
    lastFocusSyncAtRef.current = Date.now();

    const runFocusSync = () => {
      if (document.visibilityState !== 'visible') {
        return;
      }

      loadCurrentEnv().catch(() => {});

      if (!dialogOpen) {
        loadEnvironments({ silent: true }).catch(() => {});
      }

      if (activeTab === 'workspace' || activeTab === 'sessions') {
        loadSessions().catch(() => {});
      }
    };

    const scheduleFocusSync = () => {
      if (idleId !== null && cancelIdle) {
        cancelIdle(idleId);
        idleId = null;
      }
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }

      timeoutId = window.setTimeout(() => {
        timeoutId = null;
        if (requestIdle) {
          idleId = requestIdle(() => {
            idleId = null;
            runFocusSync();
          }, { timeout: 800 });
          return;
        }

        runFocusSync();
      }, FOCUS_SYNC_DELAY_MS);
    };

    const handleFocus = () => {
      const now = Date.now();
      if (now - lastFocusSyncAtRef.current < FOCUS_SYNC_INTERVAL_MS) {
        return;
      }
      lastFocusSyncAtRef.current = now;
      scheduleFocusSync();
    };

    window.addEventListener('focus', handleFocus);
    return () => {
      window.removeEventListener('focus', handleFocus);
      if (idleId !== null && cancelIdle) {
        cancelIdle(idleId);
      }
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
    };
  }, [activeTab, loadEnvironments, loadCurrentEnv, loadSessions, dialogOpen]);

  const runLaunchOnce = useCallback(async (key: string, launch: () => Promise<void>) => {
    try {
      await runExclusiveLaunch(launchInFlightRef.current, key, launch);
    } catch (err) {
      console.error('Launch failed:', err);
      throw err;
    }
  }, []);

  // Handle launch
  const handleLaunch = useCallback(async (client?: LaunchClient) => {
    const effectiveClient = client ?? launchClient;
    await runLaunchOnce(`default:${effectiveClient}`, async () => {
      await launchClaudeCode(undefined, undefined, effectiveClient);
    });
  }, [launchClaudeCode, launchClient, runLaunchOnce]);

  // Global keyboard shortcuts (Cmd+1..9 for tabs, Cmd+Enter/N for launch, Cmd+, for settings)
  const globalShortcuts = useMemo(() => {
    const shortcuts: Record<string, () => void | Promise<unknown>> = {
      'meta+1': () => navigateToTab('workspace'),
      'meta+2': () => navigateToTab('sessions'),
      'meta+3': () => navigateToTab('environments'),
      'meta+4': () => navigateToTab('skills'),
      'meta+5': () => navigateToTab('history'),
      'meta+6': () => navigateToTab('cron'),
      'meta+7': () => navigateToTab('chat-app'),
      'meta+8': () => navigateToTab('analytics'),
      'meta+9': () => navigateToTab('proxy-debug'),
      'meta+n': () => handleLaunch().catch(surfaceBackgroundTerminalPartial),
      'meta+,': () => navigateToTab('settings'),
      'meta+q': () => { void requestQuit(); },
    };
    // Workspace owns submit, including its recovery journal and rich payload.
    if (activeTab !== 'workspace') {
      shortcuts['meta+enter'] = () => handleLaunch().catch(surfaceBackgroundTerminalPartial);
    }
    return shortcuts;
  }, [activeTab, handleLaunch, navigateToTab, requestQuit, surfaceBackgroundTerminalPartial]);

  useKeyboardShortcuts(globalShortcuts);

  // Mac-native zoom shortcuts: Cmd+= / Cmd+- / Cmd+0.
  useZoom();

  // Handle launch with specific directory
  const handleLaunchWithDir = useCallback(async (workingDir: string, client?: LaunchClient) => {
    const effectiveClient = client ?? launchClient;
    await runLaunchOnce(`dir:${effectiveClient}:${workingDir}`, async () => {
      await launchClaudeCode(workingDir, undefined, effectiveClient);
    });
  }, [launchClaudeCode, launchClient, runLaunchOnce]);

  const { close: closeOnboarding } = onboarding;
  const handleOnboardingComplete = useCallback((preset: string | null) => {
    closeOnboarding();
    if (!preset) return;
    setOnboardingPreset(preset);
    setDialogMode('add');
    setEditingEnvName(undefined);
    setDialogOpen(true);
  }, [closeOnboarding]);

  const handleEnvDialogOpenChange = (open: boolean) => {
    setDialogOpen(open);
    if (!open) setOnboardingPreset(null);
  };

  // Environment CRUD handlers
  const handleAddEnv = () => {
    setDialogMode('add');
    setEditingEnvName(undefined);
    setDialogOpen(true);
  };

  const handleEditEnv = (name: string) => {
    setDialogMode('edit');
    setEditingEnvName(name);
    setDialogOpen(true);
  };

  const handleCopyEnv = (name: string) => {
    setDialogMode('add');
    setEditingEnvName(name);
    setDialogOpen(true);
  };

  const handleDeleteEnv = (name: string) => {
    setPendingDeleteEnv(name);
  };

  const confirmDeleteEnv = async () => {
    if (!pendingDeleteEnv) return;
    // Atomic re-entry guard: a second confirm in the same tick (fast double
    // submit) is dropped synchronously before any backend call.
    if (!deleteEnvGuardRef.current.begin()) return;
    setConfirmingDelete(true);
    try {
      await deleteEnvironment(pendingDeleteEnv);
      // Success → close the confirm dialog.
      setPendingDeleteEnv(null);
    } catch (err) {
      // deleteEnvironment already routed the failure through the global error
      // state (surfaced as a toast by the global error effect) and rethrew. Do
      // NOT toast again here (would double-notify). Keep the dialog open so the
      // user can resolve references (or a TOCTOU new reference) and retry.
      console.error('Delete failed:', err);
    } finally {
      deleteEnvGuardRef.current.end();
      setConfirmingDelete(false);
    }
  };

  const handleSaveEnv = async (env: Environment) => {
    try {
      if (dialogMode === 'add') {
        await addEnvironment(env);
        // Connecting a provider in the introduction means "use this one".
        // addEnvironment reports its own failures, so check that it landed.
        if (onboardingPreset && useAppStore.getState().environments.some((item) => item.name === env.name)) {
          await switchEnvironment(env.name);
        }
      } else {
        await updateEnvironment(env, editingEnvName);
      }
      setDialogOpen(false);
    } catch (err) {
      console.error('Save failed:', err);
    }
  };

  // Get seed environment for edit / copy dialogs
  const getEditingEnv = (): Environment | undefined => {
    if (!editingEnvName) return undefined;
    const env = environments.find(e => e.name === editingEnvName);
    return env;
  };

  // Stable while the list is: the dialog reseeds its form when this changes, which
  // would wipe a half-typed key.
  const existingEnvNames = useMemo(() => environments.map((env) => env.name), [environments]);

  // Render current non-workspace page. Workspace stays mounted so its local UI state
  // survives tab switches instead of remounting on every return.
  const renderActivePage = () => {
    switch (activeTab) {
      case 'workspace':
        return null;
      case 'sessions':
        return <SessionsPage onLaunch={handleLaunch} onLaunchWithDir={handleLaunchWithDir} />;
      case 'environments':
        return (
          <EnvironmentsPage
            onAddEnv={handleAddEnv}
            onEditEnv={handleEditEnv}
            onCopyEnv={handleCopyEnv}
            onDeleteEnv={handleDeleteEnv}
          />
        );
      case 'analytics':
        return <AnalyticsPage />;
      case 'skills':
        return <SkillsPage />;
      case 'history':
        return <HistoryPage onOpenWorkspaceSession={openWorkspaceRuntimeSession} />;
      case 'cron':
        return <CronTasksPage onAiCreate={openWorkspaceCronCreate} onOpenSessionLink={openCronRunSessionLink} />;
      case 'chat-app':
        return <ChatAppPage onOpenSessionLink={openCronRunSessionLink} />;
      case 'proxy-debug':
        return <ProxyDebugPage />;
      case 'settings':
        return <SettingsPage />;
      default:
        return null;
    }
  };

  const isFullBleedTab = activeTab === 'history' || activeTab === 'workspace' || activeTab === 'settings' || activeTab === 'chat-app';

  return (
    <AppUpdateProvider>
        <TooltipProvider>
          {startupReady ? (
            <AppLayout
              activeTab={activeTab}
              onTabChange={navigateToTab}
              onTabPrefetch={prefetchTab}
              navigationCoordinator={navigationCoordinator}
              onGoBack={handleGoBack}
              onGoForward={handleGoForward}
              fullBleed={isFullBleedTab}
            >
              <div
                data-motion-page={activeTab}
                className={isFullBleedTab ? 'h-full w-full' : 'w-full min-w-0'}
              >
                <div
                  className={activeTab === 'workspace' ? 'h-full w-full' : 'hidden'}
                  hidden={activeTab !== 'workspace'}
                  aria-hidden={activeTab !== 'workspace'}
                >
                  <MemoizedWorkspace
                    isActive={activeTab === 'workspace'}
                    onNavigate={navigateToTab}
                    onLaunchWithDir={handleLaunchWithDir}
                    composeSeed={workspaceComposeSeed}
                    petOpenRequest={petOpenRequest}
                    onPetOpenHandled={handlePetOpenHandled}
                    sessionLinkRequest={workspaceSessionLinkRequest}
                    onSessionLinkHandled={handleSessionLinkHandled}
                    navigationCoordinator={navigationCoordinator}
                    navigationBridgeRef={workspaceNavBridgeRef}
                    onRevealWorkspace={revealWorkspaceTab}
                    runtimeSessionRequest={workspaceRuntimeSessionRequest}
                    onRuntimeSessionHandled={() => setWorkspaceRuntimeSessionRequest(null)}
                  />
                </div>

                {renderActivePage()}
              </div>
            </AppLayout>
          ) : null}

          {startupSplashVisible ? (
            <StartupSplash
              exiting={startupReady}
              handoff={onboarding.open}
              phase={startupPhase}
              onExitComplete={handleStartupSplashExitComplete}
            />
          ) : null}

          {onboarding.open ? <Onboarding onComplete={handleOnboardingComplete} /> : null}

          {/* Environment Dialog */}
          {dialogOpen ? (
            <Suspense fallback={null}>
              <EnvironmentDialogComponent
                open={dialogOpen}
                onOpenChange={handleEnvDialogOpenChange}
                mode={dialogMode}
                environment={getEditingEnv()}
                initialPreset={onboardingPreset ?? undefined}
                existingNames={existingEnvNames}
                onSave={handleSaveEnv}
                onServerSync={loadFromRemote}
              />
            </Suspense>
          ) : null}

          {/* Delete Environment Confirmation Dialog */}
          {pendingDeleteEnv && (
            <DeleteEnvConfirmDialog
              envName={pendingDeleteEnv}
              confirming={confirmingDelete}
              onConfirm={confirmDeleteEnv}
              onCancel={() => setPendingDeleteEnv(null)}
            />
          )}

          {/* Toast notifications */}
          <Toaster position="top-center" richColors />
        </TooltipProvider>
    </AppUpdateProvider>
  );
}

function App() {
  return (
    <LocaleProvider>
      <NativeBackgroundTaskAppGuardProvider>
        <AppContent />
      </NativeBackgroundTaskAppGuardProvider>
    </LocaleProvider>
  );
}

export default App;
