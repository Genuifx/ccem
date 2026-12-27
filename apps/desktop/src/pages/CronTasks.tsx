import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { shallow } from 'zustand/shallow';
import { toast } from 'sonner';
import { useLocale } from '@/locales';
import { useAppStore, type CronTask, type CronTaskRun, type CronTemplate } from '@/store';
import { useTauriCommands } from '@/hooks/useTauriCommands';
import { buildCronRunSessionLink } from '@/components/cron/cronSessionLink';
import { CronRecentRuns } from '@/components/cron/CronRecentRuns';
import { CronRunDrawer } from '@/components/cron/CronRunDrawer';
import { CronTaskDialog, type CronTaskDialogTarget, type CronTaskFormData } from '@/components/cron/CronTaskDialog';
import { CronTaskRow } from '@/components/cron/CronTaskRow';
import { CronTimeline } from '@/components/cron/CronTimeline';
import { describeCron, upcomingRunCount } from '@/components/cron/cronSchedule';
import { formatDay } from '@/components/cron/cronFormat';
import { PageActionsSlot } from '@/components/layout';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { ErrorBanner } from '@/components/ui/EmptyState';
import {
  AlertTriangle, Clock, FileText, FlaskConical, GitPullRequest, Newspaper, Plus, Shield, Sparkles,
} from '@/lib/lucide-react';
import { ccemMotion, clearMotionProps, getMotionTargets, gsap, shouldReduceMotion, useGSAP } from '@/lib/gsapMotion';
import type { PlatformCapabilities } from '@/lib/tauri-ipc';

const TEMPLATE_ICONS: Record<string, typeof Clock> = {
  'code-review': GitPullRequest,
  'test-runner': FlaskConical,
  'doc-gen': FileText,
  'security-scan': Shield,
  changelog: Newspaper,
};

/** Re-renders relative times; also ticks as soon as a hidden page is shown again. */
function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => { if (!document.hidden) setNow(Date.now()); };
    const timer = window.setInterval(tick, intervalMs);
    document.addEventListener('visibilitychange', tick);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [intervalMs]);
  return now;
}

function CronEmptyState({ templates, onAdd, onAi, onTemplate }: {
  templates: CronTemplate[];
  onAdd: () => void;
  onAi: () => void;
  onTemplate: (template: CronTemplate) => void;
}) {
  const { t } = useLocale();
  return (
    <div className="mx-auto max-w-2xl pt-12">
      <h3 className="text-center text-base font-semibold text-foreground">{t('cron.noTasks')}</h3>
      <div className="mt-5 flex justify-center gap-2">
        <Button size="sm" onClick={onAi}><Sparkles className="mr-1.5 h-3.5 w-3.5" />{t('cron.aiCreate')}</Button>
        <Button size="sm" variant="outline" onClick={onAdd}><Plus className="mr-1.5 h-3.5 w-3.5" />{t('cron.addTask')}</Button>
      </div>
      {templates.length > 0 && (
        <div className="mt-10">
          <p className="mb-2 px-1 text-xs text-muted-foreground">{t('cron.templates')}</p>
          <div className="glass-card glass-noise overflow-hidden rounded-xl p-1.5">
            {templates.map((template) => {
              const Icon = TEMPLATE_ICONS[template.id] ?? Clock;
              return (
                <button key={template.id} type="button" onClick={() => onTemplate(template)} className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-foreground/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <Icon className="h-4 w-4 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">{template.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{template.description}</span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{describeCron(template.cronExpression, t)}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export function CronTasks({ onAiCreate, onOpenSessionLink }: {
  onAiCreate?: () => void;
  onOpenSessionLink?: (link: string) => void;
}) {
  const { t, lang } = useLocale();
  const { cronTasks, cronRuns, environments } = useAppStore(
    (state) => ({
      cronTasks: state.cronTasks,
      cronRuns: state.cronRuns,
      environments: state.environments,
    }),
    shallow
  );
  const {
    loadCronTasks, addCronTask, updateCronTask,
    deleteCronTask, toggleCronTask, listCronTemplates,
    getPlatformCapabilities, getCronNextRuns, retryCronTask,
    getCronRunDetail, loadCronTaskRuns,
  } = useTauriCommands();

  const now = useNow(30_000);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [dialogTarget, setDialogTarget] = useState<CronTaskDialogTarget | null>(null);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [highlightTaskId, setHighlightTaskId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<CronTask | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [templates, setTemplates] = useState<CronTemplate[]>([]);
  const [platformCapabilities, setPlatformCapabilities] = useState<PlatformCapabilities | null>(null);
  const [nextRuns, setNextRuns] = useState<Record<string, string[]>>({});
  const [scheduled, setScheduled] = useState(false);
  // The store flag flips on every refresh; only the first load may replace the page.
  // Rows also wait for their first schedule, because it decides how they are grouped.
  const isLoadingCron = cronTasks.length === 0 ? loadState === 'loading' : !scheduled;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerRun, setDrawerRun] = useState<CronTaskRun | null>(null);
  const [drawerTask, setDrawerTask] = useState<CronTask | null>(null);
  const cronMotionRef = useRef<HTMLDivElement>(null);
  const hasHydratedCronMotionRef = useRef(false);
  const seenCronMotionTargetsRef = useRef<Set<string>>(new Set());
  const showTmuxNotice = platformCapabilities?.tmuxSupported === true && !platformCapabilities.tmuxInstalled;
  const tmuxInstallCommand = platformCapabilities?.tmuxInstallCommand ?? null;

  const reload = useCallback(async () => {
    setLoadState('loading');
    try {
      await loadCronTasks();
      setLoadState('ready');
    } catch (error) {
      console.error('Failed to load cron tasks:', error);
      setLoadState('error');
    }
  }, [loadCronTasks]);

  const drawerRequest = useRef(0);
  const closeRunDrawer = useCallback(() => { drawerRequest.current += 1; setDrawerOpen(false); }, []);
  const openRunDrawer = useCallback(async (taskId: string, runId: string) => {
    const request = ++drawerRequest.current;
    setDrawerOpen(true);
    setDrawerRun(null);
    setDrawerTask(useAppStore.getState().cronTasks.find((task) => task.id === taskId) ?? null);
    try {
      const detail = await getCronRunDetail(taskId, runId);
      if (request === drawerRequest.current) setDrawerRun(detail);
    } catch (error) {
      if (request !== drawerRequest.current) return;
      console.error('Failed to load run detail:', error);
      toast.error(t('cron.runLoadFailed'));
      closeRunDrawer();
    }
  }, [closeRunDrawer, getCronRunDetail, t]);

  useEffect(() => {
    if (!drawerOpen || !drawerRun || (drawerRun.status !== 'running' && !['waiting', 'pending', 'sending', 'unavailable'].includes(drawerRun.hermesNotification?.status ?? ''))) return;
    let active = true;
    const request = drawerRequest.current;
    let pending = false;
    const timer = window.setInterval(() => {
      if (document.hidden || pending) return;
      pending = true;
      getCronRunDetail(drawerRun.taskId, drawerRun.id)
        .then((run) => { if (active && request === drawerRequest.current) setDrawerRun(run); })
        .catch(() => {})
        .finally(() => { pending = false; });
    }, 2500);
    return () => { active = false; window.clearInterval(timer); };
  }, [drawerOpen, drawerRun?.taskId, drawerRun?.id, drawerRun?.status, drawerRun?.hermesNotification?.status, getCronRunDetail]);

  const openRunSession = useCallback((task: CronTask | null | undefined, run: CronTaskRun) => {
    const link = buildCronRunSessionLink({ ...run, workingDir: run.workingDir ?? task?.workingDir ?? null }, { focus: 'live' });
    if (link && onOpenSessionLink) onOpenSessionLink(link);
    else toast.error(t('cron.sessionUnavailable'));
  }, [onOpenSessionLink, t]);

  useEffect(() => {
    void reload();
    listCronTemplates().then(setTemplates).catch(() => {});
    getPlatformCapabilities().then(setPlatformCapabilities).catch(() => {});
  }, [reload, listCronTemplates, getPlatformCapabilities]);

  useEffect(() => {
    for (const task of cronTasks) {
      loadCronTaskRuns(task.id).catch((error) => console.error('Failed to load cron runs:', error));
    }
  }, [cronTasks, loadCronTaskRuns]);

  // Event listeners for cron task lifecycle
  useEffect(() => {
    let mounted = true;
    const unsubs: (() => void)[] = [];
    const setup = async () => {
      try {
        for (const evt of ['cron-task-started', 'cron-task-completed', 'cron-task-failed']) {
          const fn = await listen<CronTaskRun>(evt, ({ payload }) => {
            if (!mounted) return;
            setDrawerRun((current) => current?.id === payload.id && current.taskId === payload.taskId ? payload : current);
            // A fresh task list also re-reads every task's runs.
            loadCronTasks().catch((error) => console.error('Failed to refresh cron tasks:', error));
          });
          // If unmounted while listen() was resolving, immediately clean up
          if (!mounted) { fn(); return; }
          unsubs.push(fn);
        }
      } catch (err) {
        console.error('Failed to setup cron event listeners:', err);
      }
    };
    void setup();
    return () => {
      mounted = false;
      unsubs.forEach((fn) => fn());
    };
  }, [loadCronTasks]);

  // Upcoming runs are fetched ahead, then refreshed once one of them has passed.
  const passedRuns = Object.values(nextRuns).filter((times) => times[0] && new Date(times[0]).getTime() <= now).length > 0;
  useEffect(() => {
    if (cronTasks.length === 0) return;
    let current = true;
    // Paused tasks too, so that switching one on places it straight away.
    void Promise.all(cronTasks.map(async (task) => {
      const times = await getCronNextRuns(task.cronExpression, upcomingRunCount(task.cronExpression)).catch(() => []);
      return [task.id, times] as const;
    })).then((entries) => { if (current) { setNextRuns(Object.fromEntries(entries)); setScheduled(true); } });
    return () => { current = false; };
  }, [cronTasks, getCronNextRuns, passedRuns]);

  const nextRunOf = useCallback((task: CronTask) => (
    task.enabled ? nextRuns[task.id]?.find((time) => new Date(time).getTime() > now) : undefined
  ), [nextRuns, now]);

  // Enabled tasks by the day they run next, then paused ones.
  const groups = useMemo(() => {
    const time = (task: CronTask) => { const next = nextRunOf(task); return next ? new Date(next).getTime() : Infinity; };
    const result: { label: string; tasks: CronTask[] }[] = [];
    for (const task of cronTasks.filter((item) => item.enabled).sort((a, b) => time(a) - time(b))) {
      const next = nextRunOf(task);
      const label = next ? formatDay(next, now, t, lang) : nextRuns[task.id] ? t('cron.noNextRun') : t('cron.enabled');
      const last = result[result.length - 1];
      if (last?.label === label) last.tasks.push(task);
      else result.push({ label, tasks: [task] });
    }
    const paused = cronTasks.filter((task) => !task.enabled);
    if (paused.length > 0) result.push({ label: t('cron.paused'), tasks: paused });
    return result;
  }, [cronTasks, lang, nextRunOf, nextRuns, now, t]);

  // Only structural list identity may replay entrance motion, not status refreshes.
  const cronMotionStructureKey = `${isLoadingCron}:${groups.flatMap((group) => group.tasks.map((task) => task.id)).join('|')}`;

  useGSAP(() => {
    const root = cronMotionRef.current;
    if (!root || isLoadingCron) {
      return;
    }

    const targets = [
      ...getMotionTargets(root, '[data-cron-motion-card]', 6),
      ...getMotionTargets(root, '[data-cron-motion-run]', 4),
    ];
    const next = new Set<string>();
    const freshTargets = targets.filter((el) => {
      const key = el.dataset.cronTaskId ? `task:${el.dataset.cronTaskId}` : `run:${el.dataset.cronRunId}`;
      next.add(key);
      return !seenCronMotionTargetsRef.current.has(key);
    }).slice(0, 3);
    seenCronMotionTargetsRef.current = next;
    if (!hasHydratedCronMotionRef.current) {
      hasHydratedCronMotionRef.current = true;
      return;
    }
    if (!freshTargets.length || document.hidden || shouldReduceMotion()) return;

    gsap.killTweensOf(freshTargets);
    gsap.fromTo(
      freshTargets,
      { opacity: 0.86, y: 3 },
      {
        opacity: 1,
        y: 0,
        duration: ccemMotion.duration.quick,
        ease: ccemMotion.ease.standard,
        stagger: 0.02,
        overwrite: 'auto',
        onComplete: () => clearMotionProps(freshTargets),
      },
    );
  }, { scope: cronMotionRef, dependencies: [cronMotionStructureKey, isLoadingCron], revertOnUpdate: true });

  const handleAdd = () => setDialogTarget({});

  const handleSave = useCallback(async ({ task }: CronTaskDialogTarget, data: CronTaskFormData) => {
    if (task) {
      const { templateId: _templateId, ...changes } = data;
      await updateCronTask({ id: task.id, ...changes });
    } else {
      await addCronTask(data);
    }
    toast.success(t(task ? 'cron.taskUpdated' : 'cron.taskAdded'));
    setDialogTarget(null);
  }, [addCronTask, updateCronTask, t]);

  const handleDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await deleteCronTask(pendingDelete.id);
      toast.success(t('cron.taskDeleted'));
      setPendingDelete(null);
    } catch (error) {
      console.error('Failed to delete cron task:', error);
      toast.error(t('cron.deleteFailed'));
    } finally {
      setDeleting(false);
    }
  };

  const handleRunNow = async (taskId: string) => {
    try {
      await retryCronTask(taskId);
      toast.success(t('cron.taskRetried'));
    } catch {
      toast.error(t('cron.retryFailed'));
    }
  };

  const handleToggle = async (taskId: string) => {
    try {
      await toggleCronTask(taskId);
    } catch (error) {
      console.error('Failed to toggle cron task:', error);
      toast.error(t('cron.toggleFailed'));
    }
  };

  const revealTask = (taskId: string) => {
    setExpandedTaskId(taskId);
    cronMotionRef.current?.querySelector(`[data-cron-task-id="${CSS.escape(taskId)}"]`)
      ?.scrollIntoView({ block: 'nearest', behavior: shouldReduceMotion() ? 'auto' : 'smooth' });
  };

  return (
    <div ref={cronMotionRef} className="space-y-4">
      {showTmuxNotice && (
        <div className="rounded-xl border border-warning/25 bg-warning/8 px-4 py-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <div>
              <p className="text-sm font-medium text-foreground">{t('cron.tmuxOptionalTitle')}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t('cron.tmuxOptionalNotice')}</p>
              {tmuxInstallCommand && (
                <p className="mt-2 font-mono text-2xs text-muted-foreground">{tmuxInstallCommand}</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Page action buttons — portaled to titlebar */}
      <PageActionsSlot>
        <button
          onClick={() => onAiCreate?.()}
          className="inline-flex items-center gap-1.5 px-4 py-[7px] rounded-full text-[13px] font-medium bg-transparent text-primary border border-primary/40 hover:border-primary/70 transition-all active:scale-[0.97]"
        >
          <Sparkles className="w-3.5 h-3.5" />
          {t('cron.aiCreate')}
        </button>
        <button
          onClick={handleAdd}
          className="inline-flex items-center gap-1.5 px-4 py-[7px] rounded-full text-[13px] font-medium bg-primary text-white shadow-sm hover:bg-primary/90 transition-all active:scale-[0.97]"
        >
          <Plus className="w-3.5 h-3.5" />
          {t('cron.addTask')}
        </button>
      </PageActionsSlot>

      {loadState === 'error' && (
        <ErrorBanner message={t('cron.loadFailed')} onRetry={() => void reload()} retryLabel={t('common.retry')} />
      )}

      {isLoadingCron ? (
        <div aria-busy="true" className="space-y-4">
          <div className="glass-card glass-noise h-28 rounded-xl" />
          <div className="glass-card glass-noise space-y-6 rounded-xl p-5">
            {[1, 2, 3].map((i) => <div key={i} className="h-4 w-2/3 animate-pulse rounded bg-foreground/[0.06]" />)}
          </div>
        </div>
      ) : cronTasks.length === 0 ? (
        loadState === 'ready' && (
          <CronEmptyState
            templates={templates}
            onAdd={handleAdd}
            onAi={() => onAiCreate?.()}
            onTemplate={(template) => setDialogTarget({
              draft: { name: template.name, cronExpression: template.cronExpression, prompt: template.prompt, templateId: template.id },
            })}
          />
        )
      ) : (
        <>
          <CronTimeline
            tasks={cronTasks}
            runs={cronRuns}
            nextRuns={nextRuns}
            now={now}
            highlightTaskId={highlightTaskId}
            onHighlight={setHighlightTaskId}
            onSelectRun={openRunDrawer}
            onSelectTask={revealTask}
          />
          <div className="grid grid-cols-1 items-start gap-x-4 gap-y-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(300px,1fr)]">
            <div className="min-w-0 space-y-4">
              {groups.map((group) => (
                <section key={group.label} aria-label={group.label}>
                  <h3 className="mb-2 flex h-7 items-center gap-1.5 px-1 text-[13px] font-semibold text-foreground">
                    {group.label}
                    <span className="font-normal text-muted-foreground tabular-nums">{group.tasks.length}</span>
                  </h3>
                  <div className="glass-card glass-noise overflow-hidden rounded-xl">
                    {group.tasks.map((task) => (
                      <CronTaskRow
                        key={task.id}
                        task={task}
                        runs={cronRuns[task.id] ?? []}
                        nextRun={nextRunOf(task)}
                        now={now}
                        expanded={expandedTaskId === task.id}
                        highlighted={highlightTaskId === task.id}
                        onHighlight={setHighlightTaskId}
                        onToggleExpand={() => setExpandedTaskId(expandedTaskId === task.id ? null : task.id)}
                        onEdit={() => setDialogTarget({ task })}
                        onDelete={() => setPendingDelete(task)}
                        onToggleEnabled={() => handleToggle(task.id)}
                        onRunNow={() => handleRunNow(task.id)}
                        onViewRun={(runId) => void openRunDrawer(task.id, runId)}
                        onOpenSession={(run) => openRunSession(task, run)}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </div>
            <div className="min-w-0">
              <CronRecentRuns
                tasks={cronTasks}
                runs={cronRuns}
                now={now}
                onViewRun={(taskId, runId) => void openRunDrawer(taskId, runId)}
                onOpenSession={openRunSession}
              />
            </div>
          </div>
        </>
      )}

      <CronTaskDialog target={dialogTarget} environments={environments} onClose={() => setDialogTarget(null)} onSave={handleSave} />

      <Dialog open={pendingDelete !== null} onOpenChange={(open) => { if (!open) setPendingDelete(null); }}>
        <DialogContent showCloseButton={false} className="max-w-sm gap-2 rounded-2xl border-border/50 shadow-dialog">
          <DialogTitle className="text-base leading-snug">{t('cron.confirmDelete', { name: pendingDelete?.name ?? '' })}</DialogTitle>
          <DialogDescription>{t('cron.confirmDeleteHint')}</DialogDescription>
          <div className="mt-3 flex justify-end gap-2">
            <Button size="sm" variant="secondary" onClick={() => setPendingDelete(null)}>{t('common.cancel')}</Button>
            <Button size="sm" variant="destructive" disabled={deleting} onClick={() => void handleDelete()}>{t('common.delete')}</Button>
          </div>
        </DialogContent>
      </Dialog>

      <CronRunDrawer
        open={drawerOpen}
        run={drawerRun}
        task={drawerTask}
        now={now}
        onClose={closeRunDrawer}
        onOpenSession={(run) => openRunSession(drawerTask, run)}
      />
    </div>
  );
}
