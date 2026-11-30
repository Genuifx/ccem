import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import {
  AppWindow,
  ChevronRight,
  Clock,
  Play,
  RefreshCw,
  Workflow,
} from '@/lib/lucide-react';
import { LocaleProvider, useLocale } from '@/locales';
import type { CronTask, TrayNativeSession, TrayRuntimeSnapshot } from '@/lib/tauri-ipc';
import { createTrayRefreshGate } from '@/lib/tray-refresh';
import type { PetOpenSessionRequest } from '@/types/pet';
import type { TokenUsageWithCost, UsageStats } from '@/types/analytics';
import { cn, formatTokens } from '@/lib/utils';

type Translate = (key: string) => string;

/** One row in "In progress": a live workspace session or a legacy terminal session. */
interface TraySessionRow {
  key: string;
  title: string;
  project: string;
  status: string;
  native?: TrayNativeSession;
}

interface TraySnapshot {
  usage: UsageStats;
  sessions: TraySessionRow[];
  cronTasks: Array<{ task: CronTask; nextRun: string | null }>;
}

interface HourBucket {
  value: number;
  label: string;
}

/** Usage older than this is recomputed in the background after the panel opens. */
const USAGE_STALE_MS = 10 * 60_000;
const AUTO_REFRESH_MIN_INTERVAL_MS = 1_000;
const MAX_CRON_TASKS = 3;
const CHART_HEIGHT = 40;

const EMPTY_USAGE: TokenUsageWithCost = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  cost: 0,
  unpricedTokens: 0,
  costIncomplete: false,
};

const INITIAL_SNAPSHOT: TraySnapshot = {
  usage: {
    today: { ...EMPTY_USAGE },
    week: { ...EMPTY_USAGE },
    month: { ...EMPTY_USAGE },
    total: { ...EMPTY_USAGE },
    dailyHistory: {},
    hourlyHistory: {},
    byModel: {},
    byEnvironment: {},
    lastUpdated: '',
  },
  sessions: [],
  cronTasks: [],
};

function usageTokenTotal(usage: TokenUsageWithCost): number {
  return usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheCreationTokens;
}

function formatCost(cost: number, incomplete = false): string {
  const value = Number.isFinite(cost) ? cost : 0;
  return `${incomplete ? '≥' : ''}$${value.toFixed(value >= 10 ? 1 : 2)}`;
}

function projectName(path: string): string {
  const parts = path.split('/').filter(Boolean);
  return parts[parts.length - 1] || path;
}

function ageMs(value: string): number {
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? Date.now() - time : Number.POSITIVE_INFINITY;
}

/** Compact age ("5m", "3h", "2d"); null when unknown or under a minute. */
function formatAge(value: string): string | null {
  const diffMs = ageMs(value);
  if (!Number.isFinite(diffMs)) {
    return null;
  }
  const minutes = Math.max(0, Math.floor(diffMs / 60_000));
  if (minutes < 1) {
    return null;
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

const pad = (value: number) => String(value).padStart(2, '0');

function hourlyKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}`;
}

/** Last 24 hours, oldest first, ending with the current hour. */
function buildHourBuckets(usage: UsageStats): HourBucket[] {
  const now = new Date();
  return Array.from({ length: 24 }, (_, index) => {
    const date = new Date(now);
    date.setHours(now.getHours() - (23 - index), 0, 0, 0);
    return {
      value: usageTokenTotal(usage.hourlyHistory[hourlyKey(date)] ?? EMPTY_USAGE),
      label: `${pad(date.getHours())}:00`,
    };
  });
}

/** "Today 07:00" / "Tomorrow 09:00" / "12/02 09:00". */
function formatNextRun(value: string, t: Translate): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return '';
  }
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const dayOffset = Math.floor((date.getTime() - startOfToday.getTime()) / 86_400_000);
  if (dayOffset === 0) {
    return t('trayCockpit.todayAt').replace('{time}', time);
  }
  if (dayOffset === 1) {
    return t('trayCockpit.tomorrowAt').replace('{time}', time);
  }
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${time}`;
}

type StatusTone = 'running' | 'waiting' | 'attention' | 'error' | 'muted';

/** Native runtime statuses (plus legacy terminal ones) → label and tone. */
function describeStatus(status: string, t: Translate): { label: string; tone: StatusTone } {
  switch (status.toLowerCase()) {
    case 'processing':
    case 'running':
      return { label: t('trayCockpit.statusRunning'), tone: 'running' };
    case 'initializing':
    case 'pending':
      return { label: t('trayCockpit.statusStarting'), tone: 'running' };
    case 'ready':
    case 'idle':
      return { label: t('trayCockpit.statusWaiting'), tone: 'waiting' };
    case 'permission_quarantined':
      return { label: t('trayCockpit.statusAttention'), tone: 'attention' };
    case 'interrupted':
      return { label: t('trayCockpit.statusInterrupted'), tone: 'muted' };
    case 'error':
    case 'failed':
      return { label: t('trayCockpit.statusError'), tone: 'error' };
    default:
      return { label: status, tone: 'muted' };
  }
}

const STATUS_DOT: Record<StatusTone, string> = {
  running: 'bg-success animate-pulse',
  waiting: 'bg-primary',
  attention: 'bg-warning',
  error: 'bg-destructive',
  muted: 'bg-[var(--tray-text-3)]',
};

function toSnapshotParts(runtime: TrayRuntimeSnapshot): Omit<TraySnapshot, 'usage'> {
  const nativeRows: TraySessionRow[] = (runtime.nativeSessions ?? []).map((session) => {
    const project = projectName(session.projectDir);
    const age = formatAge(session.updatedAt);
    return {
      key: `native:${session.runtimeId}`,
      title: session.title || project,
      project: [session.title ? project : null, age].filter(Boolean).join(' · '),
      status: session.status,
      native: session,
    };
  });
  const terminalRows: TraySessionRow[] = runtime.sessions
    .filter((session) => session.status.toLowerCase() === 'running')
    .map((session) => ({
      key: `terminal:${session.id}`,
      title: projectName(session.working_dir),
      project: session.env_name,
      status: session.status,
    }));
  const nextRuns = runtime.cronNextRuns ?? {};
  const cronTasks = runtime.cronTasks
    .filter((task) => task.enabled)
    .map((task) => ({ task, nextRun: nextRuns[task.id] ?? null }))
    // Soonest first; tasks without a computable next run go last.
    .sort((left, right) => {
      if (!left.nextRun || !right.nextRun) {
        return left.nextRun ? -1 : right.nextRun ? 1 : 0;
      }
      return left.nextRun.localeCompare(right.nextRun);
    });
  return { sessions: [...nativeRows, ...terminalRows], cronTasks };
}

function applyTheme(theme: string | null | undefined) {
  const root = document.documentElement;
  const previewTheme = new URLSearchParams(window.location.search).get('theme');
  const effectiveTheme = previewTheme === 'dark' || previewTheme === 'light'
    ? previewTheme
    : theme || 'system';
  if (effectiveTheme === 'dark') {
    root.classList.remove('light');
    return;
  }
  if (effectiveTheme === 'light') {
    root.classList.add('light');
    return;
  }
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  root.classList.toggle('light', !prefersDark);
}

async function focusMain(tab: string) {
  const main = await WebviewWindow.getByLabel('main');
  if (main) {
    await main.show();
    await main.unminimize();
    await emit('tray-open-tab', { tab });
    await main.setFocus();
  }
}

async function showMainTab(tab: string) {
  await focusMain(tab);
  await WebviewWindow.getCurrent().hide();
}

/** Reuses the desktop pet's deep link: Workspace opens this exact session. */
async function openNativeSession(session: TrayNativeSession) {
  const main = await WebviewWindow.getByLabel('main');
  if (main) {
    await main.show();
    await main.unminimize();
    const request: PetOpenSessionRequest = {
      notificationId: '',
      runtimeId: session.runtimeId,
      providerSessionId: session.providerSessionId ?? null,
      provider: session.provider,
      status: session.status,
      markRead: false,
    };
    await emit('pet-open-session', request);
    await main.setFocus();
  }
  await WebviewWindow.getCurrent().hide();
}

function TrayCockpitContent() {
  const { t } = useLocale();
  const panelRef = useRef<HTMLElement>(null);
  const [snapshot, setSnapshot] = useState<TraySnapshot>(INITIAL_SNAPSHOT);
  const [refreshing, setRefreshing] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [initialDataLoaded, setInitialDataLoaded] = useState(false);
  const lastReportedHeightRef = useRef(0);
  const runtimeRefreshGateRef = useRef(createTrayRefreshGate({ minIntervalMs: 0 }));
  const usageRefreshGateRef = useRef(createTrayRefreshGate({ minIntervalMs: AUTO_REFRESH_MIN_INTERVAL_MS }));

  const loadRuntime = useCallback(() => runtimeRefreshGateRef.current.run(async () => {
    const runtime = await invoke<TrayRuntimeSnapshot>('get_tray_runtime_snapshot');
    setSnapshot((current) => ({ ...current, ...toSnapshotParts(runtime) }));
    applyTheme(runtime.theme);
  }), []);

  /**
   * `force` recomputes from transcripts (the refresh button). Otherwise the
   * cheap compact summary renders first; when it is stale a background
   * non-forced recompute follows so the numbers never sit hours behind.
   */
  const loadUsage = useCallback(async (force = false) => {
    const summary: { updatedAt: string | null } = { updatedAt: null };
    await usageRefreshGateRef.current.run(async () => {
      const usage = force
        ? await invoke<UsageStats>('get_usage_stats', { force: true })
        : await invoke<UsageStats | null>('get_tray_usage_stats');
      summary.updatedAt = usage?.lastUpdated ?? '';
      if (usage) {
        setSnapshot((current) => ({ ...current, usage }));
      }
    }, { force });

    // Skipped by the gate (null) or fresh: nothing more to do. A stale summary
    // is recomputed in the background — never awaited, so neither the first
    // paint nor the ready signal waits on a transcript scan.
    if (force || summary.updatedAt === null || ageMs(summary.updatedAt) <= USAGE_STALE_MS) {
      return;
    }
    setRefreshing(true);
    void invoke<UsageStats>('get_usage_stats')
      .then((usage) => setSnapshot((current) => ({ ...current, usage })))
      .catch((error) => console.error('Tray usage refresh failed:', error))
      .finally(() => setRefreshing(false));
  }, []);

  const refreshAll = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.allSettled([loadRuntime(), loadUsage(true)]);
    } finally {
      setRefreshing(false);
    }
  }, [loadRuntime, loadUsage]);

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const track = (unlisten: () => void) => {
      if (disposed) {
        unlisten();
      } else {
        unlisteners.push(unlisten);
      }
    };

    void (async () => {
      track(await listen('tray-cockpit-refresh', () => {
        void loadRuntime();
        void loadUsage();
      }));
      const currentWindow = WebviewWindow.getCurrent();
      for (const eventName of [
        'session-updated',
        'native-session-updated',
        'task-completed',
        'task-error',
      ]) {
        track(await listen(eventName, () => {
          void currentWindow.isVisible().then((visible) => {
            if (visible) {
              void loadRuntime();
            }
          }).catch(() => {});
        }));
      }

      await Promise.allSettled([loadRuntime(), loadUsage()]);
      if (!disposed) {
        setInitialDataLoaded(true);
      }
    })();

    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [loadRuntime, loadUsage]);

  // Fit the native window to the panel so no transparent strip blocks clicks.
  // Measured synchronously after every data commit: a hidden WKWebView runs
  // neither requestAnimationFrame nor ResizeObserver callbacks, and the first
  // open keeps the window hidden until it is sized and ready.
  const reportPanelHeight = useCallback(() => {
    const height = Math.ceil(panelRef.current?.getBoundingClientRect().height ?? 0);
    if (height > 0 && height !== lastReportedHeightRef.current) {
      lastReportedHeightRef.current = height;
      void invoke('resize_tray_cockpit', { panelHeight: height }).catch(() => {});
    }
  }, []);

  useLayoutEffect(reportPanelHeight, [reportPanelHeight, snapshot]);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) {
      return;
    }
    const observer = new ResizeObserver(reportPanelHeight);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [reportPanelHeight]);

  // First open: Rust keeps the window hidden until this signal so the user never
  // sees an empty frame. Fired right after the data commit (React's scheduler is
  // not paused in a hidden webview, unlike requestAnimationFrame).
  useEffect(() => {
    if (initialDataLoaded) {
      void emit('tray-cockpit-ready');
    }
  }, [initialDataLoaded]);

  const handleLaunch = async () => {
    setLaunching(true);
    try {
      await focusMain('workspace');
      await emit('tray-launch-claude', {});
      await WebviewWindow.getCurrent().hide();
    } finally {
      setLaunching(false);
    }
  };

  const { usage, sessions, cronTasks } = snapshot;
  const hourBuckets = useMemo(() => buildHourBuckets(usage), [usage]);
  const usageAge = formatAge(usage.lastUpdated);

  return (
    <div className="tray-cockpit-window flex w-full items-start justify-center bg-transparent px-[32px] pt-2 font-sans">
      <section
        ref={panelRef}
        className="tray-cockpit-panel flex max-h-[720px] w-[390px] flex-col overflow-hidden rounded-[14px] text-[var(--tray-text-1)]"
      >
        <header className="flex items-center gap-2 px-4 pb-1 pt-3">
          <img
            src="/logo_preview.png"
            alt="CCEM"
            className="tray-logo-image h-5 w-5 shrink-0 object-contain"
            draggable={false}
          />
          <h1 className="min-w-0 flex-1 truncate text-[13px] font-semibold">{t('trayCockpit.title')}</h1>
          <IconButton label={t('trayCockpit.refresh')} onClick={() => void refreshAll()}>
            <RefreshCw className={cn('h-[14px] w-[14px]', refreshing && 'animate-spin')} />
          </IconButton>
          <IconButton label={t('trayCockpit.openMain')} onClick={() => void showMainTab('workspace')}>
            <AppWindow className="h-[14px] w-[14px]" />
          </IconButton>
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2 pb-2 pt-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <div className="mx-1 rounded-[12px] bg-[var(--tray-surface-2)] px-3.5 pb-3 pt-3">
            <div className="flex items-baseline justify-between text-[11px] text-[var(--tray-text-3)]">
              <span>{t('trayCockpit.today')}</span>
              {usageAge && <span>{t('trayCockpit.updated').replace('{time}', usageAge)}</span>}
            </div>
            <div className="mt-2 flex items-end gap-6">
              <Metric
                value={formatCost(usage.today.cost, usage.today.costIncomplete)}
                caption={t('trayCockpit.monthCost').replace('{cost}', formatCost(usage.month.cost, usage.month.costIncomplete))}
                accent
              />
              <Metric value={formatTokens(usageTokenTotal(usage.today))} caption={t('trayCockpit.tokens')} />
            </div>
            <HourlyBars buckets={hourBuckets} />
          </div>

          {sessions.length > 0 && (
            <Section
              title={t('trayCockpit.inProgress')}
              count={sessions.length}
              openLabel={t('trayCockpit.sessionsPage')}
              onOpen={() => void showMainTab('workspace')}
            >
              {sessions.map((session) => {
                const status = describeStatus(session.status, t);
                return (
                  <button
                    key={session.key}
                    type="button"
                    onClick={() => void (session.native ? openNativeSession(session.native) : showMainTab('sessions'))}
                    className="tray-row flex min-h-[40px] w-full min-w-0 items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left"
                  >
                    <span className={cn('h-2 w-2 shrink-0 rounded-full', STATUS_DOT[status.tone])} aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] leading-tight">{session.title}</span>
                      <span className="block truncate text-[11px] leading-tight text-[var(--tray-text-3)]">{session.project}</span>
                    </span>
                    <span className="shrink-0 text-[11px] text-[var(--tray-text-3)]">{status.label}</span>
                  </button>
                );
              })}
            </Section>
          )}

          {cronTasks.length > 0 && (
            <Section
              title={t('trayCockpit.scheduled')}
              count={cronTasks.length}
              openLabel={t('trayCockpit.scheduled')}
              onOpen={() => void showMainTab('cron')}
            >
              {cronTasks.slice(0, MAX_CRON_TASKS).map(({ task, nextRun }) => (
                <button
                  key={task.id}
                  type="button"
                  onClick={() => void showMainTab('cron')}
                  className="tray-row flex h-8 w-full min-w-0 items-center gap-2.5 rounded-[8px] px-2 text-left"
                >
                  <Clock className="h-[13px] w-[13px] shrink-0 text-[var(--tray-text-3)]" />
                  <span className="min-w-0 flex-1 truncate text-[12.5px]">{task.name}</span>
                  <span className="shrink-0 text-[11px] tabular-nums text-[var(--tray-text-3)]">
                    {nextRun ? formatNextRun(nextRun, t) : task.cronExpression}
                  </span>
                </button>
              ))}
            </Section>
          )}
        </div>

        <footer className="flex items-center gap-2 border-t border-[var(--tray-hairline)] p-2">
          <button
            type="button"
            onClick={() => void handleLaunch()}
            disabled={launching}
            className="tray-action flex h-9 flex-1 items-center justify-center gap-1.5 rounded-[9px] bg-primary text-[13px] font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-70"
          >
            {launching
              ? <RefreshCw className="h-[14px] w-[14px] animate-spin" />
              : <Play className="h-[14px] w-[14px]" />}
            {t('trayCockpit.launch')}
          </button>
          <button
            type="button"
            onClick={() => void showMainTab('workspace')}
            className="tray-action flex h-9 items-center justify-center gap-1.5 rounded-[9px] bg-[var(--tray-surface-2)] px-3 text-[13px] text-[var(--tray-text-1)] hover:bg-[var(--tray-surface-3)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            <Workflow className="h-[14px] w-[14px]" />
            {t('trayCockpit.workspace')}
          </button>
        </footer>
      </section>
    </div>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="tray-icon-button grid h-7 w-7 shrink-0 place-items-center rounded-[7px] text-[var(--tray-text-3)] hover:bg-[var(--tray-surface-2)] hover:text-[var(--tray-text-1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      {children}
    </button>
  );
}

function Metric({ value, caption, accent = false }: { value: string; caption: string; accent?: boolean }) {
  return (
    <div className="min-w-0">
      <div
        className={cn(
          'text-[24px] font-semibold leading-none tracking-[-0.015em] tabular-nums',
          accent ? 'text-[var(--tray-accent)]' : 'text-[var(--tray-text-1)]',
        )}
      >
        {value}
      </div>
      <div className="mt-1.5 truncate text-[11px] text-[var(--tray-text-3)]">{caption}</div>
    </div>
  );
}

/** 24 hourly bars; the current hour is emphasised, hover reads a bar out. */
function HourlyBars({ buckets }: { buckets: HourBucket[] }) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const max = Math.max(...buckets.map((bucket) => bucket.value), 1);
  const lastIndex = buckets.length - 1;
  const shown = buckets[hoveredIndex ?? lastIndex];

  const handleMove = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const index = Math.floor(((event.clientX - rect.left) / rect.width) * buckets.length);
    setHoveredIndex(Math.min(lastIndex, Math.max(0, index)));
  };

  return (
    <div className="mt-3.5">
      <div
        className="tray-chart-hitbox flex items-end gap-[3px]"
        style={{ height: CHART_HEIGHT }}
        onPointerMove={handleMove}
        onPointerLeave={() => setHoveredIndex(null)}
        aria-hidden="true"
      >
        {buckets.map((bucket, index) => {
          const active = index === (hoveredIndex ?? lastIndex);
          return (
            <div
              key={bucket.label}
              className={cn(
                'flex-1 rounded-[2px]',
                bucket.value > 0
                  ? active ? 'bg-[var(--tray-accent)]' : 'bg-[var(--tray-accent)] opacity-40'
                  : 'bg-[var(--tray-divider)]',
              )}
              style={{ height: bucket.value > 0 ? Math.max(3, (bucket.value / max) * CHART_HEIGHT) : 2 }}
            />
          );
        })}
      </div>
      <div className="mt-1.5 flex justify-between text-[10.5px] tabular-nums text-[var(--tray-text-3)]">
        <span>{buckets[0]?.label}</span>
        <span className="text-[var(--tray-text-2)]">{shown ? `${shown.label} · ${formatTokens(shown.value)}` : ''}</span>
      </div>
    </div>
  );
}

function Section({
  title,
  count,
  openLabel,
  onOpen,
  children,
}: {
  title: string;
  count: number;
  openLabel: string;
  onOpen: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col">
      <button
        type="button"
        onClick={onOpen}
        title={openLabel}
        className="tray-row group flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-[11px] font-medium text-[var(--tray-text-3)] hover:text-[var(--tray-text-1)]"
      >
        <span>{title}</span>
        <span className="tabular-nums">{count}</span>
        <ChevronRight className="ml-auto h-3 w-3 opacity-0 transition-opacity group-hover:opacity-100" />
      </button>
      {children}
    </div>
  );
}

export function TrayCockpit() {
  return (
    <LocaleProvider>
      <TrayCockpitContent />
    </LocaleProvider>
  );
}
