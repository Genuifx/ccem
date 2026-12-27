import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, stop as stopEsbuild } from 'esbuild';
import { JSDOM } from 'jsdom';

export const desktopDir = path.resolve(import.meta.dirname, '..', '..');
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
});

const previousGlobals = new Map();
function expose(name, value) {
  previousGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}
for (const name of [
  'window', 'document', 'navigator', 'localStorage', 'Node', 'Element', 'HTMLElement',
  'HTMLInputElement', 'HTMLTextAreaElement', 'Event', 'CustomEvent', 'KeyboardEvent',
  'MouseEvent', 'PointerEvent', 'MutationObserver', 'NodeFilter', 'DOMRect',
]) {
  expose(name, name === 'window' ? dom.window : dom.window[name]);
}
if (!globalThis.PointerEvent) {
  expose('PointerEvent', dom.window.MouseEvent);
}
Object.defineProperty(dom.window.navigator, 'platform', { value: 'MacIntel', configurable: true });
const mockMatchMedia = () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
});
dom.window.matchMedia = mockMatchMedia;
expose('matchMedia', mockMatchMedia);
expose('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
expose('requestAnimationFrame', dom.window.requestAnimationFrame.bind(dom.window));
expose('cancelAnimationFrame', dom.window.cancelAnimationFrame.bind(dom.window));
expose('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
expose('MessageChannel', class {
  constructor() {
    this.port1 = { onmessage: null };
    this.port2 = { postMessage: (data) => setImmediate(() => this.port1.onmessage?.({ data })) };
  }
});
expose('IS_REACT_ACT_ENVIRONMENT', true);

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Controlled IPC backend state shared with the bundled real App + real Workspace.
function createMockBackend() {
  return {
    nativeSessions: [],
    overviewSessions: [],
    fullOverviewSessions: null, // defaults to overviewSessions when null
    archivedSessions: [],
    archiveOverlay: [],
    detailsByKey: new Map(),
    projectTreeRenders: 0,
    creations: [],
    listNativeCalls: 0,
    overviewLimits: [],
    nextListNativeGate: null,
    nextListNativeGates: [],
    nextDetailGatesByKey: new Map(),
    nextNativeEventPageGate: null,
    nextCreateNativeGate: null,
    nextCreateSummary: null,
    nextDirectoryPick: null,
    nextDirectoryPickGate: null,
    onInvoke: null,
  };
}

let backend = createMockBackend();
globalThis.__testBackend = () => backend;
globalThis.__testScheduledDeferred = [];

const nonWorkspacePages = {
  Analytics: 'analytics',
  Environments: 'environments',
  Skills: 'skills',
  History: 'history',
  Sessions: 'sessions',
  ProxyDebug: 'proxy-debug',
  ChatApp: 'chat-app',
  Settings: 'settings',
};

const stubs = {
  '@tauri-apps/api/core': `
    export async function invoke(cmd, args = {}) {
      const b = globalThis.__testBackend();
      if (b.onInvoke) {
        const custom = await b.onInvoke(cmd, args);
        if (custom !== undefined) return custom;
      }
      if (cmd === 'get_settings') return { defaultMode: 'dev', enabledEnvironments: null };
      if (cmd === 'get_usage_stats') return null;
      if (cmd === 'get_companion') return null;
      if (cmd === 'team_overview') return [];
      if (cmd === 'get_session_archive_overlay') return [...b.archiveOverlay];
      if (cmd === 'get_archived_sessions') return [...b.archivedSessions];
      if (cmd === 'set_sessions_archived') {
        const archived = args.archived;
        for (const target of args.targets || []) {
          const match = (s) => s.source === target.source && s.id === target.sessionId;
          if (archived === true) {
            const found = (b.fullOverviewSessions ?? b.overviewSessions).find(match);
            if (found && !b.archivedSessions.some(match)) {
              b.archivedSessions.push({ ...found, archived: true });
            }
            b.overviewSessions = b.overviewSessions.filter((s) => !match(s));
            if (b.fullOverviewSessions) {
              b.fullOverviewSessions = b.fullOverviewSessions.filter((s) => !match(s));
            }
          } else {
            const found = b.archivedSessions.find(match);
            b.archivedSessions = b.archivedSessions.filter((s) => !match(s));
            if (found && !b.overviewSessions.some(match)) {
              b.overviewSessions.unshift({ ...found, archived: false });
            }
          }
        }
        return null;
      }
      if (cmd === 'get_workspace_overview_snapshot') {
        const limit = args.limit ?? 240;
        b.overviewLimits.push(limit);
        const list = limit === 0
          ? (b.fullOverviewSessions ?? b.overviewSessions)
          : b.overviewSessions.slice(0, limit);
        return {
          sessions: list,
          projectNodes: [],
          totalSessions: list.length,
          totalProjects: 1,
        };
      }
      if (cmd === 'get_conversation_detail') {
        const key = args.source + ':' + (args.source === 'codex' && args.codexIsolated ? 'isolated:' : '') + args.sessionId;
        const detailGate = b.nextDetailGatesByKey.get(key) ?? b.nextDetailGatesByKey.get(args.sessionId);
        if (detailGate) {
          b.nextDetailGatesByKey.delete(key);
          b.nextDetailGatesByKey.delete(args.sessionId);
          await detailGate.promise;
        }
        const detail = b.detailsByKey.get(key) ?? b.detailsByKey.get(args.sessionId);
        if (detail instanceof Error || (detail && detail.__error)) {
          throw detail.__error ?? detail;
        }
        return detail ?? { messages: [{ msgType: 'user', content: 'msg for ' + key, segmentIndex: 0, isCompactBoundary: false }], segments: [] };
      }
      return null;
    }
  `,
  '@tauri-apps/api/event': `
    export const handlers = new Map();
    export async function listen(name, callback) {
      handlers.set(name, callback);
      return () => handlers.delete(name);
    }
  `,
  '@/hooks/useTauriCommands': `
    const noop = async () => {};
    const stableCommands = {
      loadEnvironments: async () => [],
      loadCurrentEnv: async () => 'official',
      loadSessions: async () => [],
      loadAppConfig: async () => {},
      launchClaudeCode: noop,
      openInteractiveSessionInTerminal: noop,
      addEnvironment: noop,
      updateEnvironment: noop,
      deleteEnvironment: noop,
      loadEnabledEnvironments: async () => null,
      loadFromRemote: noop,
      switchEnvironment: noop,
      openDirectoryPicker: async () => {
        const b = globalThis.__testBackend();
        if (b.nextDirectoryPickGate) {
          const gate = b.nextDirectoryPickGate;
          b.nextDirectoryPickGate = null;
          await gate.promise;
        }
        return b.nextDirectoryPick ?? null;
      },
      recordRecentProject: noop,
      loadCronTasks: async () => [],
      loadInstalledSkills: async () => [],
      loadWorkspaceSkills: async () => [],
      loadWorkspaceCommands: async () => [],
      checkCodexInstalled: async () => true,
      checkOpenCodeInstalled: async () => false,
      setSessionTitle: async () => ({ applied: true, revision: 1 }),
      setSessionAnnotation: noop,
      preflightCodexModelMigration: async () => ({ required: false }),
      createNativeSession: async (params) => {
        const b = globalThis.__testBackend();
        b.creations.push(params);
        if (b.nextCreateNativeGate) {
          const gate = b.nextCreateNativeGate;
          b.nextCreateNativeGate = null;
          await gate.promise;
        }
        const summary = b.nextCreateSummary ?? {
          runtime_id: 'rt-created-' + Date.now(),
          provider: params.provider ?? 'claude',
          codex_isolated: Boolean(params.codexIsolated),
          provider_session_id: params.providerSessionId ?? ('prov-created-' + Date.now()),
          project_dir: params.workingDir ?? '/repo/initial',
          env_name: params.envName ?? 'official',
          perm_mode: params.permMode ?? 'dev',
          status: 'running',
          is_active: true,
          created_at: '2026-12-19T10:00:00Z',
          updated_at: '2026-12-19T10:05:00Z',
          last_event_seq: 1,
        };
        b.nextCreateSummary = null;
        b.nativeSessions = [summary, ...b.nativeSessions.filter((s) => s.runtime_id !== summary.runtime_id)];
        return summary;
      },
      listSessionParents: async () => [],
      recordSessionParent: noop,
      getNativeSessionEventPage: async (id) => {
        const b = globalThis.__testBackend();
        if (b.nextNativeEventPageGate) {
          const gate = b.nextNativeEventPageGate;
          b.nextNativeEventPageGate = null;
          await gate.promise;
        }
        return b.nativeReplay?.(id) ?? { events: [], has_more: false, next_before_seq: null };
      },
      getNativeSessionEvents: async () => ({ events: [], latest_seq: 0 }),
      listNativeSessions: async () => {
        const b = globalThis.__testBackend();
        b.listNativeCalls += 1;
        if (b.nextListNativeGates.length > 0) {
          const gate = b.nextListNativeGates.shift();
          const snapshotBeforeWait = gate.freezeSnapshot ? [...b.nativeSessions] : null;
          await gate.promise;
          return snapshotBeforeWait ?? [...b.nativeSessions];
        } else if (b.nextListNativeGate) {
          const gate = b.nextListNativeGate;
          b.nextListNativeGate = null;
          const snapshotBeforeWait = gate.freezeSnapshot ? [...b.nativeSessions] : null;
          await gate.promise;
          return snapshotBeforeWait ?? [...b.nativeSessions];
        }
        return [...b.nativeSessions];
      },
      loadRouterStatus: async () => null,
      loadRouterSettings: async () => null,
      launchOpenCodeWeb: noop,
      searchWorkspaceFiles: async () => [],
      stopNativeSession: noop,
      generateWorkspaceSessionTitle: async () => null,
      getWorkspaceGitSnapshot: async () => null,
      getWorkspaceFileDiff: async () => null,
      getWorkspaceMediaPreview: async () => null,
      getSessionSubagents: async () => ({ subagents: [] }),
      updateSessionRouter: async () => ({ ok: true }),
    };
    export function useTauriCommands() {
      return stableCommands;
    }
    export const SESSION_TITLE_UPDATED_EVENT = 'ccem-session-title-updated';
  `,
  '@/hooks/useTauriEvents': `
    export const useSessionInterruptedEvent = () => {};
    export const useSessionUpdatedEvent = () => {};
    export const useTaskCompletedEvent = () => {};
    export const useTaskErrorEvent = () => {};
    export const useRouterStatusEvent = () => {};
    export const useSessionRouterUpdatedEvent = () => {};
  `,
  '@/hooks/useAgyModels': `
    export const useAgyModels = () => ({ models: [], defaultModel: null, loading: false, refresh: () => {} });
  `,
  '@/hooks/useAgyRuntime': `export const AGY_RUNTIME_CHANGED_EVENT = 'agy-changed';`,
  '@/hooks/useStartup': "export const useStartup = () => ({ ready: true, phase: 'ready' });",
  '@/hooks/useLeadAttention': 'export const useLeadAttention = () => {};',
  '@/hooks/useZoom': 'export const useZoom = () => {}; export const readAppZoom = () => 1; export const readNativeWebviewZoom = () => 1; export const dispatchAppZoomCommand = () => {};',
  '@/hooks/useWebcontentLifecycle': 'export const useWebcontentLifecycle = () => {};',
  '@/lib/webcontentRecovery': `
    export const hasRecoveredWebcontent = () => false;
    export const isRecoveringWebcontent = () => false;
    export const registerWebcontentSessionSample = () => () => {};
    export const currentWebcontentDocumentIdentity = () => null;
    export const invokeBrowserCommand = async () => null;
  `,
  '@/lib/idle': `
    export function scheduleAfterFirstPaint(cb) {
      globalThis.__testScheduledDeferred.push(cb);
      return () => {
        const idx = globalThis.__testScheduledDeferred.indexOf(cb);
        if (idx >= 0) globalThis.__testScheduledDeferred.splice(idx, 1);
      };
    }
  `,
  '@/components/NativeBackgroundTaskAppGuard': `
    export const NativeBackgroundTaskAppGuardProvider = ({ children }) => children;
    export const useNativeBackgroundTaskAppGuard = () => ({ requestQuit() {} });
  `,
  '@/components/app-update/AppUpdateProvider': 'export const AppUpdateProvider = ({ children }) => children;',
  '@/components/layout/StartupSplash': 'export const StartupSplash = () => null;',
  '@/components/DeleteEnvConfirmDialog': 'export const DeleteEnvConfirmDialog = () => null;',
  '@/components/EnvironmentDialog': 'export const EnvironmentDialog = () => null;',
  '@/components/ClaudeRuntimeSettings': 'export const ClaudeRuntimeRequiredDialog = () => null;',
  '@/components/AgyRuntimeCard': 'export const AgyAuthRequiredDialog = () => null;',
  '@/components/workspace/RemoteAccessEntry': 'export const RemoteAccessEntry = () => null;',
  '@/components/workspace/LazyWorkspaceReviewPopover': `
    export function LazyWorkspaceReviewPopover({ isOpen, model }) {
      return isOpen ? <output data-testid="review-todos">{model.todos.map(todo => todo.text).join(',')}</output> : null;
    }
  `,
  '@/components/workspace/WorkspaceCodexModelMigrationDialog': 'export const WorkspaceCodexModelMigrationDialog = () => null;',
  '@/components/workspace/WorkspaceForkDialog': 'export const WorkspaceForkDialog = () => null; export const getWorkspaceForkTurnPreview = () => "";',
  '@/components/workspace/WorkspaceGlobalSearch': 'export const WorkspaceGlobalSearch = () => null;',
  '@/components/workspace/WorkspaceSidePanel': `
    import React from 'react';
    export const WorkspaceSidePanelContext = React.createContext(null);
    export const isFileTab = () => false;
    export const useWorkspaceSidePanelController = () => ({ tab: null, open: () => {}, close: () => {}, revealBrowser: () => () => {} });
    export const WorkspaceSidePanel = ({ children }) => <div data-testid="side-panel-host">{children}</div>;
  `,
  '@/components/workspace/BrowserPanel': `
    export const BrowserPanel = () => (
      <div data-ccem-browser-panel="true">
        <button type="button" data-testid="browser-inner-btn">Browser Inner</button>
      </div>
    );
  `,
  '@/components/workspace/useBrowserWorkspaceRecovery': `
    import { useRef } from 'react';
    export function useBrowserWorkspaceRecovery() {
      const targetsRef = useRef({});
      const instanceSequenceRef = useRef(0);
      const sessionKeyRegistryRef = useRef({
        resolveLive: ({ runtimeId }) => runtimeId,
        resolveHistory: ({ providerSessionId }) => providerSessionId,
      });
      return {
        ready: false,
        targets: {},
        targetsRef,
        updateTargets: () => ({}),
        instanceSequenceRef,
        sessionKeyRegistryRef,
      };
    }
  `,
  '@/components/workspace/useNativeBrowserActivation': `
    export const useNativeBrowserActivation = () => ({ status: () => {}, cancel: () => {} });
  `,
  '@/components/workspace/useWorkspaceSessionDecorations': `
    export const useWorkspaceSessionDecorations = () => ({ decorationsBySessionKey: {} });
  `,
  '@/components/workspace/useWorkspaceAnnotations': `
    export const useWorkspaceAnnotations = () => ({
      canAddAnnotation: false,
      annotations: [],
      pendingAnnotations: [],
      addAnnotation: () => {},
      updateAnnotation: () => {},
      removeAnnotation: () => {},
      clearPendingAnnotations: () => {},
      markAllSent: () => {},
      restoreAnnotations: () => {},
    });
  `,
  '@/components/lead/LeadRows': 'export const LeadRows = () => null;',
  '@/components/workspace/ProjectTree': `
    import React from 'react';
    import { toSessionKey } from '@/features/conversations/types';
    export function ProjectTree({
      sessions,
      selectedKey,
      onSelect,
      onToggleSplit,
      onNewSession,
      onArchiveSessions,
      onUnarchiveSession,
      onOpenArchivedSession,
      collapsed,
    }) {
      if (collapsed) return null;
      globalThis.__testBackend().projectTreeRenders++;
      return (
        <div data-testid="project-tree" data-selected-key={selectedKey ?? ''}>
          <button type="button" data-testid="tree-new-session" onClick={() => onNewSession?.()}>New</button>
          {sessions.map((s) => {
            const key = toSessionKey(s);
            return (
              <div key={key}>
                <button type="button" data-testid={'tree-select-' + key} onClick={() => onSelect(s)}>{s.display}</button>
                <button type="button" data-testid={'tree-split-' + key} onClick={() => onToggleSplit?.(s)}>Split</button>
                <button type="button" data-testid={'tree-archive-' + key} onClick={() => onArchiveSessions?.([s])}>Archive</button>
              </div>
            );
          })}
          <button
            type="button"
            data-testid="tree-open-first-archived"
            onClick={() => {
              const first = globalThis.__testBackend().archivedSessions[0];
              if (first) onOpenArchivedSession?.(first);
            }}
          >Open Archived</button>
          <button
            type="button"
            data-testid="tree-unarchive-first"
            onClick={() => {
              const first = globalThis.__testBackend().archivedSessions[0];
              if (first) onUnarchiveSession?.(first);
            }}
          >Unarchive</button>
        </div>
      );
    }
  `,
  '@/components/workspace/WorkspaceNativeSessionView': `
    import React from 'react';
    export function readPendingGuidanceQueueIds() { return new Set(); }
    export function WorkspaceNativeSessionView({ session, isVisible, isFocused, compact, readOnly, onResumeTerminal }) {
      return (
        <div
          data-testid={'native-view-' + session.runtime_id}
          data-visible={String(Boolean(isVisible))}
          data-focused={String(Boolean(isFocused))}
          data-compact={String(Boolean(compact))}
          data-readonly={String(Boolean(readOnly))}
          data-has-resume-terminal={String(typeof onResumeTerminal === 'function')}
          data-provider-session-id={session.provider_session_id ?? ''}
        >
          {readOnly ? <div data-ccem-archived-readonly="true">Archived readonly</div> : null}
          Native:{session.runtime_id}
        </div>
      );
    }
  `,
  '@/components/workspace/WorkspaceConversationDetail': `
    import React from 'react';
    import { toSessionKey } from '@/features/conversations/types';
    import { useWorkspaceSessionLinks } from '@/components/workspace/WorkspaceSessionLinkContext';
    export function WorkspaceConversationDetail({ selectedSession, messages, isLoadingMessages }) {
      const links = useWorkspaceSessionLinks();
      return (
        <div
          data-testid="history-detail"
          data-session-key={toSessionKey(selectedSession)}
          data-codex-isolated={String(Boolean(selectedSession.codexIsolated))}
          data-loading={String(Boolean(isLoadingMessages))}
          data-msg-count={String(messages.length)}
          data-first-msg={typeof messages[0]?.content === 'string' ? messages[0].content : ''}
        >
          {selectedSession.display}
          <button data-testid="history-receipt-source" onClick={() => links.openSession({ runtimeId: 'rt-worker' })} />
        </div>
      );
    }
  `,
  '@/components/workspace/WorkspaceSessionComposer': `
    import React, { useEffect, useState } from 'react';
    export function WorkspaceSessionComposer({
      hero,
      value,
      valueRevision,
      onValueChange,
      onSubmit,
      placeholder,
      disabled,
      workingDir,
      routeDraft,
      onRouteDraftChange,
    }) {
      const [localVal, setLocalVal] = useState(value ?? '');
      useEffect(() => {
        setLocalVal(value ?? '');
      }, [valueRevision]);
      const testPrefix = hero ? 'compose' : 'history';
      return (
        <div
          data-testid={testPrefix + '-composer'}
          data-working-dir={workingDir ?? ''}
          data-disabled={String(Boolean(disabled))}
          data-placeholder={placeholder ?? ''}
          data-route-opt-in={String(Boolean(routeDraft?.optIn))}
          data-route-profile-id={routeDraft?.profileId ?? ''}
        >
          <input
            data-testid={testPrefix + '-composer-input'}
            value={localVal}
            disabled={Boolean(disabled)}
            onChange={(e) => {
              setLocalVal(e.target.value);
              onValueChange?.(e.target.value);
            }}
          />
          <button
            type="button"
            data-testid={testPrefix + '-select-custom-route'}
            onClick={() => onRouteDraftChange?.({ optIn: true, profileId: 'custom' })}
          >Custom Route</button>
          <button
            type="button"
            data-testid={testPrefix + '-composer-submit'}
            disabled={Boolean(disabled)}
            onClick={() => void onSubmit?.({ text: localVal, displayText: localVal, attachments: [] })}
          >Send</button>
        </div>
      );
    }
  `,
  '@/pages/CronTasks': `
    export const CronTasks = ({ onOpenSessionLink }) => (
      <section data-page="cron">
        <button
          type="button"
          data-testid="cron-open-link"
          onClick={() => onOpenSessionLink?.(globalThis.__testCronLink)}
        >Open Cron Session</button>
      </section>
    );
  `,
};

for (const [name, tab] of Object.entries(nonWorkspacePages)) {
  stubs[`@/pages/${name}`] = `
    export const ${name} = () => <section data-page="${tab}">${tab} content</section>;
    export const prime${name}Page = () => {};
  `;
}

stubs['@/pages/History'] = `
  export const History = ({ onOpenWorkspaceSession }) => (
    <section data-page="history">
      history content
      <button data-testid="receipt-source" onClick={() => onOpenWorkspaceSession({
        runtimeId: 'native-failed', provider: 'claude', projectDir: '/repo/a',
      })}>Open receipt source</button>
    </section>
  );
  export const primeHistoryPage = () => {};
`;

const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-nav-history-real-ws-'));
const outputPath = path.join(tempDir, 'harness.cjs');

await build({
  stdin: {
    contents: `
      import React, { act } from 'react';
      import { createRoot } from 'react-dom/client';
      import App from './src/App';
      import { LocaleProvider } from '@/locales';
      import { WorkspaceSplitHistoryPane } from '@/components/workspace/WorkspaceSplitHistoryPane';
      import { invalidateHistoryCache } from '@/features/conversations/historyData';
      import { useAppStore } from '@/store';
      export { act, invalidateHistoryCache, useAppStore };
      export { handlers as tauriEventHandlers } from '@tauri-apps/api/event';
      export function mountApp(container) {
        const root = createRoot(container);
        act(() => root.render(<App />));
        return () => act(() => root.unmount());
      }
      export function mountSplitHistoryPane(container, props) {
        const root = createRoot(container);
        act(() => root.render(
          <LocaleProvider>
            <WorkspaceSplitHistoryPane {...props} />
          </LocaleProvider>
        ));
        return () => act(() => root.unmount());
      }
    `,
    resolveDir: desktopDir,
    sourcefile: 'harness.tsx',
    loader: 'tsx',
  },
  outfile: outputPath,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  jsx: 'automatic',
  logLevel: 'silent',
  define: { 'import.meta.env.DEV': 'false' },
  plugins: [{
    name: 'real-workspace-dom-stubs',
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => {
        if (stubs[args.path]) return { path: args.path, namespace: 'stub' };
        if (args.path === './WorkspaceConversationDetail') {
          return { path: '@/components/workspace/WorkspaceConversationDetail', namespace: 'stub' };
        }
        if (args.path === './WorkspaceSessionComposer') {
          return { path: '@/components/workspace/WorkspaceSessionComposer', namespace: 'stub' };
        }
        if (/MacFullscreenWindowControls$|GlobalUpdateIndicator$/.test(args.path)) {
          return { path: 'native-controls', namespace: 'stub' };
        }
      });
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path: name }) => ({
        loader: 'tsx',
        resolveDir: desktopDir,
        contents: stubs[name] ?? `
          export const MacFullscreenWindowControls = () => null;
          export const GlobalUpdateIndicator = () => null;
        `,
      }));
      builder.onResolve({ filter: /^@\// }, async (args) => {
        const base = path.join(desktopDir, 'src', args.path.slice(2));
        for (const suffix of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) {
          const candidate = `${base}${suffix}`;
          if (await fs.stat(candidate).then((s) => s.isFile()).catch(() => false)) {
            return { path: candidate };
          }
        }
        return { errors: [{ text: `Unresolved import: ${args.path}` }] };
      });
    },
  }],
});

const { mountApp, mountSplitHistoryPane, act, invalidateHistoryCache, useAppStore, tauriEventHandlers } =
  await import(pathToFileURL(outputPath).href);

export const query = (selector) => document.querySelector(selector);
export const settle = async (ms = 25) => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
};

export function click(selector) {
  const el = query(selector);
  assert.ok(el, `missing click element: ${selector}`);
  act(() => el.click());
}

export function navMenuTo(tab) {
  if (!query('[data-testid="workspace-navigation-menu"]')) {
    click('[data-testid="workspace-navigation-trigger"]');
  }
  click(`[data-testid="nav-${tab}"]`);
}

export function typeInto(selector, value) {
  const input = query(selector);
  assert.ok(input, `missing input: ${selector}`);
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
}

export function resetHarness() {
  localStorage.clear();
  localStorage.setItem('ccem-workspace-sidebar-collapsed', 'false');
  invalidateHistoryCache();
  backend = createMockBackend();
  globalThis.__testScheduledDeferred = [];
  useAppStore.setState({
    selectedWorkingDir: '/repo/initial',
    defaultWorkingDir: '/repo/initial',
    environments: [{ name: 'official', baseUrl: 'https://api.anthropic.com', defaultOpusModel: '', limitWriteTools: false }],
    currentEnv: 'official',
    isLoadingEnvs: false,
    isLoadingStats: false,
  });
  return backend;
}

// Mirror of locked Tauri 2.11.5 drag.js isDragRegion(composedPath) rule.
const TAURI_CLICKABLE_TAGS = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'LABEL', 'SUMMARY']);
const TAURI_INTERACTIVE_ROLES = new Set(['button', 'link', 'menuitem', 'tab', 'checkbox', 'radio', 'switch', 'option']);
export function tauriIsDragRegion(el) {
  const composedPath = [];
  let cursor = el;
  while (cursor) {
    composedPath.push(cursor);
    cursor = cursor.parentElement;
  }
  for (const node of composedPath) {
    if (!(node instanceof dom.window.HTMLElement)) continue;
    const attr = node.getAttribute('data-tauri-drag-region');
    const clickable = TAURI_CLICKABLE_TAGS.has(node.tagName)
      || (node.hasAttribute('contenteditable') && node.getAttribute('contenteditable') !== 'false')
      || (node.hasAttribute('tabindex') && node.getAttribute('tabindex') !== '-1')
      || TAURI_INTERACTIVE_ROLES.has(node.getAttribute('role'));
    if (clickable && attr === null) return false;
    if (attr === null) continue;
    if (attr === 'false') return false;
    if (attr === 'deep') return true;
    if (attr === '' || attr === 'true') return node === composedPath[0];
  }
  return false;
}

export { dom, mountApp, mountSplitHistoryPane, act, invalidateHistoryCache, useAppStore, tauriEventHandlers };
export async function disposeHarness() {
  stopEsbuild();
  dom.window.close();
  for (const [name, descriptor] of previousGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  }
  await fs.rm(tempDir, { recursive: true, force: true });
}
