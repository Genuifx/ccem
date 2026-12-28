import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { EnvironmentsRouterRules } from '@/components/EnvironmentsRouterRules';
import { SessionList } from '@/components/sessions/SessionList';
import { SessionsPageActions } from '@/components/sessions/SessionsPageActions';
import { TooltipProvider } from '@/components/ui/tooltip';
import { LocaleProvider } from '@/locales';
import { CronTasks } from '@/pages/CronTasks';
import { useAppStore, type CronTask, type CronTaskRun, type Session } from '@/store';
import '@/index.css';

const now = new Date().toISOString();
const task: CronTask = {
  id: 'daily', name: 'Daily report', enabled: true, cronExpression: '0 9 * * *',
  prompt: 'Summarize this week', workingDir: '/fixture/project', envName: null,
  triggerType: 'cron', parentTaskId: null, executionProfile: 'conservative',
  timeoutSecs: 300, templateId: null, createdAt: now, updatedAt: now,
};
const run: CronTaskRun = {
  id: 'report-1', taskId: task.id, status: 'running', startedAt: now, finishedAt: null,
  stdout: '', stderr: '', durationMs: null, exitCode: null,
};
const query = new URLSearchParams(location.search);
mockWindows('main');
mockIPC(async command => {
  if (command === 'get_settings') return { language: query.has('en') ? 'en' : 'zh' };
  if (command === 'get_wecom_task_binding_options' || command === 'hermes_notification_targets') return [];
  if (command === 'list_cron_tasks') return [task];
  if (command === 'get_cron_task_runs') return [run];
  if (command === 'get_cron_next_runs') return [now];
  if (command === 'list_cron_templates') return [];
  return null;
}, { shouldMockEvents: true });
Object.assign(window, {
  finishReport() {
    useAppStore.getState().setCronRuns(task.id, [{
      ...run, status: 'success', exitCode: 0, durationMs: 123, finishedAt: new Date().toISOString(),
    }]);
  },
});

const router = query.has('router');
const sessions: Session[] = ['readonly', 'safe'].map(mode => ({
  id: mode, client: 'claude', envName: 'official', permMode: mode, workingDir: '/project/' + mode + '-repo',
  status: 'running', startedAt: new Date(),
}));
const noop = () => {};

function SessionControls() {
  const [confirming, setConfirming] = useState<string | null>(null);
  const [launches, setLaunches] = useState(0);
  const [closed, setClosed] = useState('');
  return <>
    <SessionsPageActions
      effectiveViewMode="list" hasUnifiedOnlyInView={false} currentEnv="official"
      environments={[{ name: 'official' }]} permissionMode="dev" launchDirDisplay="/project"
      isLaunching={false} launched={false} launcherOpen={false} isMultiLaunching={false}
      onViewModeChange={noop} onEnvironmentChange={noop} onPermissionModeChange={noop}
      onOpenProjectPicker={noop} onLaunchClick={() => setLaunches(n => n + 1)}
      onLauncherOpenChange={noop} onLaunchMulti={noop} onBrowseAndLaunch={async () => {}}
    />
    <SessionList sessions={sessions} onFocus={noop} onOpenInTerminal={noop} onMinimize={noop}
      onClose={setConfirming} confirmingId={confirming} onCancelClose={() => setConfirming(null)}
      onConfirmClose={setClosed} />
    <output>{launches} launches, closed {closed || 'none'}</output>
  </>;
}
if (query.has('sessions')) {
  const slot = document.createElement('div');
  slot.id = 'page-actions-slot';
  document.body.prepend(slot);
}
if (router) {
  useAppStore.getState().setRouterConfig({
    port: 17820, bindings: {}, profiles: [], dynamicRouting: true, defaultAllowedEnvs: [],
  });
}
createRoot(document.getElementById('root')!).render(
  <LocaleProvider><TooltipProvider>
    <main className="p-4">
      {router ? <EnvironmentsRouterRules envNames={['official', 'test']} />
        : query.has('sessions') ? <SessionControls />
        : <CronTasks />}
    </main>
  </TooltipProvider></LocaleProvider>,
);
