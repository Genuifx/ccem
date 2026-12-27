// Real desktop components with synthetic workspace state and no native runtime.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { MacFullscreenWindowControls } from '@/components/layout/MacFullscreenWindowControls';
import { WorkspaceNextStepsCard } from '@/components/workspace/WorkspaceNextStepsCard';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ComposerControls, type EffortLevel } from '@/components/workspace/ComposerControls';
import { ContextWindowIndicator } from '@/components/workspace/ContextWindowIndicator';
import { WorkspaceConversationDetail } from '@/components/workspace/WorkspaceConversationDetail';
import { WorkspaceGlobalSearch } from '@/components/workspace/WorkspaceGlobalSearch';
import { WorkspaceSessionComposer } from '@/components/workspace/WorkspaceSessionComposer';
import { WorkspaceStatusStrip } from '@/components/workspace/WorkspaceStatusStrip';
import type { WorkspaceAnnotation } from '@/components/workspace/workspaceAnnotationModel';
import { buildSessionUsageState } from '@/components/workspace/workspaceUsage';
import type { ConversationMessageData, HistorySessionItem } from '@/features/conversations/types';
import { useZoom } from '@/hooks/useZoom';
import { LocaleProvider } from '@/locales';
import { useAppStore, type Environment } from '@/store';
import '@/index.css';

const query = new URLSearchParams(location.search);
const environments: Environment[] = Array.from({ length: 20 }, (_, i) => ({
  name: 'Environment ' + i,
  defaultOpusModel: i < 3 ? 'claude-opus-4-8' : 'glm-' + i,
  defaultHaikuModel: i === 1 ? 'claude-haiku-4-5' : undefined,
  baseUrl: 'https://example.invalid',
  limitWriteTools: false,
}));
const session: HistorySessionItem = {
  id: 'synthetic', source: 'claude', display: 'A searchable conversation',
  project: '/fixture/demo', projectName: 'demo', timestamp: Date.now(),
};
if (query.has('fullscreen')) Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
mockWindows('main');
const windowActions: unknown[] = [];
Object.assign(window, { windowActions });
mockIPC(async (command, args) => {
  if (command === 'window_control') windowActions.push(args);
  if (command === 'plugin:window|is_fullscreen') return query.has('fullscreen');
  if (command === 'get_settings') return { language: 'en' };
  if (command === 'list_workspace_session_references') return [];
  return null;
}, { shouldMockEvents: true });
useAppStore.setState({ environments, currentEnv: environments[0].name, continuousUsageDays: 42 });

function Toolbar() {
  const [collapsed, toggle] = useState(false);
  const [open, setOpen] = useState(false);
  const [browser, setBrowser] = useState(false);
  const fullscreen = query.has('fullscreen');
  return <div data-sidebar-mode={fullscreen ? 'floating' : undefined}>
    {fullscreen && <MacFullscreenWindowControls />}
    <div className="mx-3">
    <WorkspaceStatusStrip onNavigate={() => {}} onOpenSearch={() => setOpen(true)}
      sidebarCollapsed={collapsed} onToggleSidebar={() => toggle(!collapsed)}
      onNewSession={() => {}} browserOpen={browser} onToggleBrowser={() => setBrowser(!browser)} />
    </div>
    <WorkspaceGlobalSearch isOpen={open} onOpenChange={setOpen} sessions={[session]}
      onSelectSession={() => setOpen(false)} onSelectProject={() => setOpen(false)} />
  </div>;
}

function NextSteps() {
  const [started, setStarted] = useState(new Map<string, string[]>());
  const [opened, setOpened] = useState('');
  return <>
    <WorkspaceNextStepsCard
      nextSteps={{ anchorKey: 'anchor', composerPrompt: null, suggestions: [{ title: 'Follow up', prompt: 'Review this change' }] }}
      actions={{
        startedChildKeys: started,
        onStartSession: async id => setStarted(new Map([[id, ['child']]])),
        onDoHere: async () => {},
        onOpen: keys => setOpened(keys[0]),
      }}
    />
    <output>{opened}</output>
  </>;
}

function Composer() {
  const [value, setValue] = useState('');
  const [envName, setEnvName] = useState(environments[0].name);
  const [effort, setEffort] = useState<EffortLevel>('high');
  const [sent, setSent] = useState('');
  const usage = { ...buildSessionUsageState(null) };
  if (!query.has('empty')) {
    usage.context = {
      usedTokens: 600, maxTokens: 1000, percentage: 60, provider: 'claude', model: 'synthetic',
      rawMaxTokens: null, autoCompactThreshold: null, isAutoCompactEnabled: false,
      categories: ['System prompt', 'System tools', 'MCP tools', 'Messages', 'Skills', 'Attachments']
        .map(name => ({ name, tokens: 100 })),
    };
  }
  return <>
    <output style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>{sent}</output>
    <WorkspaceSessionComposer value={value} onValueChange={setValue}
      onSubmit={() => { setSent(value); setValue(''); return true; }}
      placeholder="Message" canSubmit={Boolean(value.trim())} submitLabel="Send"
      provider="claude" workingDir={session.project} compact={query.has('compact')}
      codexInstalled onLaunchNewSession={() => {}}
      controls={<ComposerControls provider="claude" envName={envName}
        permMode="dev" effort={effort} environments={environments} onEnvChange={setEnvName}
        onPermModeChange={() => {}} onEffortChange={setEffort} />}
      secondaryActions={query.has('compact') ? null : <ContextWindowIndicator usage={usage} />} />
  </>;
}

const long = 'abcdef0123456789'.repeat(12);
const markdown = [
  ...Array.from({ length: 10 }, (_, i) => (i + 1) + '. Numbered item'), '',
  'inline `' + long + '`', '', long, '', '~~~', long, '~~~', '',
  '| ID | Name |', '|---|---|', '| 1 | ' + long + ' |',
].join('\n');
function message(content: string, i: number): ConversationMessageData {
  return {
    msgType: 'assistant', uuid: 'message-' + i, content, segmentIndex: 0,
    isCompactBoundary: false, timestamp: session.timestamp + i * 1000,
  };
}
const messages = query.has('history')
  ? Array.from({ length: 90 }, (_, i) => message('Round ' + i + ' **bold words** and *more text*.', i))
  : [message(markdown, 0)];

function Transcript() {
  const [annotations, setAnnotations] = useState<WorkspaceAnnotation[]>([]);
  return <WorkspaceConversationDetail selectedSession={session} messages={messages} segments={[]}
    activeSegment={null} onActiveSegmentChange={() => {}} isLoadingMessages={false}
    annotations={annotations} canAddAnnotation
    onAddAnnotation={(quote, note, anchor) => {
      setAnnotations([{ id: 'saved', quote, note, anchor, createdAt: new Date().toISOString() }]);
      return true;
    }}
    onUpdateAnnotation={() => true} onRemoveAnnotation={() => setAnnotations([])} />;
}

function Fixture() {
  useZoom();
  return <LocaleProvider><TooltipProvider>
    <main style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      {query.has('toolbar') ? <Toolbar /> : query.has('steps') ? <NextSteps /> : query.has('composer') ? <Composer /> : <Transcript />}
    </main>
  </TooltipProvider></LocaleProvider>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
