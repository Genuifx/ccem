import { createRoot } from 'react-dom/client';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { AppUpdateContext } from '@/components/app-update/appUpdateContext';
import { initialAppUpdateState } from '@/components/app-update/appUpdateState';
import { ModelDistribution } from '@/components/analytics/ModelDistribution';
import { ClaudeTaskProfile } from '@/components/cron/ClaudeTaskProfile';
import { EnvList } from '@/components/environments/EnvList';
import { TooltipProvider } from '@/components/ui/tooltip';
import { LocaleProvider } from '@/locales';
import { Settings } from '@/pages/Settings';
import { useAppStore } from '@/store';
import '@/index.css';

const calls: { command: string; args: unknown }[] = [];
Object.assign(window, { profileCalls: calls });
mockWindows('main');
mockIPC(async (command, args) => {
  if (command === 'get_settings') return { language: 'en', theme: 'light' };
  if (['save_settings', 'save_enabled_environments', 'set_current_env', 'plugin:shell|open'].includes(command)) {
    calls.push({ command, args });
  }
  if (command === 'inspect_claude_task_profile' || command === 'repair_claude_task_profile') {
    calls.push({ command, args });
    return {
      workingDir: '/canonical/project', trusted: command === 'repair_claude_task_profile',
      skills: [{ name: 'sample', sourcePath: '/old-skill', state: 'available' }],
      sourceWarnings: [],
    };
  }
  return null;
}, { shouldMockEvents: true });
useAppStore.setState({
  isLoadingSettings: false,
  environments: Array.from({ length: 5 }, (_, index) => ({
    name: 'Test ' + index, baseUrl: 'https://example.invalid', limitWriteTools: false,
  })),
});

function usage(inputTokens: number, outputTokens: number, cacheReadTokens = 0, cacheCreationTokens = 0) {
  return { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, cost: 0, unpricedTokens: 0, costIncomplete: false };
}

createRoot(document.getElementById('root')!).render(
  <LocaleProvider><TooltipProvider>
    {location.search === '?grid'
      ? <EnvList viewMode="grid" />
      : location.search === '?analytics'
      ? <ModelDistribution
          breakdown={{
            '2026-01-01': { Alpha: usage(7, 3), Beta: usage(2, 2, 2, 4) },
            '2026-01-02': { Beta: usage(15, 5) },
          }}
          byModel={{ Other: usage(100, 100) }} />
      : location.search === '?profile'
      ? <ClaudeTaskProfile workingDir="  /project  " />
      : <AppUpdateContext.Provider value={{
          state: initialAppUpdateState, checkForUpdate: async () => null,
          downloadUpdate: async () => {}, restartForUpdate: async () => {},
        }}>
        <div className="flex h-screen">
          <div className="min-w-0 flex-1"><Settings /></div>
          <div className="w-80"><EnvList viewMode="list" /></div>
        </div>
      </AppUpdateContext.Provider>}
  </TooltipProvider></LocaleProvider>,
);
