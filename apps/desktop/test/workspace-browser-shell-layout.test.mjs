import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');

test('workspace browser renders as a retained sidebar sibling of the workspace column', async () => {
  const workspaceSource = await fs.readFile(
    path.join(desktopDir, 'src', 'pages', 'Workspace.tsx'),
    'utf8',
  );

  assert.match(
    workspaceSource,
    /data-ccem-workspace-browser-layout=\{sidePanelOpen \? 'shell-browser-split' : 'workspace'\}/,
  );
  assert.match(workspaceSource, /ref=\{browserLayoutRef\}/);
  assert.match(workspaceSource, /data-ccem-workspace-column="true"/);
  assert.match(workspaceSource, /data-ccem-workspace-shell="true"/);
  assert.match(workspaceSource, /browserTargetBySessionId/);
  assert.match(workspaceSource, /const activeBrowserSessionId = useMemo/);
  assert.match(workspaceSource, /const activeBrowserTarget = browserTargetBySessionId\[activeBrowserSessionId\] \?\? null/);
  assert.match(workspaceSource, /const activeVisibleBrowserTarget = isBrowserPanelTargetVisible\(activeBrowserTarget\)/);
  assert.match(workspaceSource, /const browserPanelOpen = activeVisibleBrowserTarget !== null/);
  assert.match(
    workspaceSource,
    /<WorkspaceStatusStrip[\s\S]*browserOpen=\{sidePanelOpen && !sidePanelClosing\}[\s\S]*onToggleBrowser=\{browserWorkspaceReady && !isSplitView \? \(\) => toggleSidePanel\(skillsContext\.workingDir, workspaceReviewModel\?\.changedFiles\.length \?\? 0\) : undefined\}/,
  );
  assert.match(
    workspaceSource,
    /className="workspace-main-container flex min-h-0 min-w-0 flex-1 overflow-hidden"/,
  );
  assert.doesNotMatch(workspaceSource, /browser_panel_requested|browser_set_active_session/);

  const layoutIndex = workspaceSource.indexOf('data-ccem-workspace-browser-layout');
  const columnIndex = workspaceSource.indexOf('data-ccem-workspace-column="true"', layoutIndex);
  const statusStripIndex = workspaceSource.indexOf('<WorkspaceStatusStrip', columnIndex);
  const shellIndex = workspaceSource.indexOf('data-ccem-workspace-shell="true"', columnIndex);
  const siblingBrowserTargetMapIndex = workspaceSource.indexOf(
    '\n        {Object.entries(browserTargetBySessionId).map',
    columnIndex,
  );
  const browserPanelIndex = workspaceSource.indexOf('<BrowserPanel', siblingBrowserTargetMapIndex);

  assert.ok(columnIndex > layoutIndex);
  assert.ok(statusStripIndex > columnIndex);
  assert.ok(shellIndex > statusStripIndex);
  assert.ok(siblingBrowserTargetMapIndex > shellIndex);
  assert.ok(browserPanelIndex > siblingBrowserTargetMapIndex);
  assert.match(
    workspaceSource.slice(siblingBrowserTargetMapIndex, browserPanelIndex + 900),
    /const panelKey = String\(target\.instanceId\);[\s\S]*sessionId: target\.surfaceSessionId,[\s\S]*isActiveSurface: isPanelActive,[\s\S]*surfaceOccluded: browserSurfaceOccluded \|\| !isPanelActive,[\s\S]*key=\{panelKey\}[\s\S]*isPanelActive \? 'flex' : 'hidden'/,
  );
});

test('status-strip browser entry is one direct open-hide toggle and preserves the Route chip', async () => {
  const statusStripSource = await fs.readFile(
    path.join(desktopDir, 'src', 'components', 'workspace', 'WorkspaceStatusStrip.tsx'),
    'utf8',
  );

  assert.match(statusStripSource, /import \{ WorkspaceRouteChip \} from '\.\/WorkspaceRouter'/);
  assert.match(statusStripSource, /<WorkspaceRouteChip/);
  assert.match(statusStripSource, /browserOpen\?: boolean/);
  assert.match(statusStripSource, /onToggleBrowser\?: \(\) => void/);
  assert.match(statusStripSource, /data-ccem-workspace-browser-toggle="true"/);
  assert.match(statusStripSource, /onClick=\{onToggleBrowser\}/);
  assert.match(statusStripSource, /browserOpen \? 'workspace\.sidePanelClose' : 'workspace\.sidePanelOpen'/);
  assert.match(statusStripSource, /PanelRightOpen/);
  assert.match(statusStripSource, /PanelRightClose/);
  assert.doesNotMatch(
    statusStripSource,
    /BrowserLauncherPopover|browserBackend|onTogglePreviewBrowser|onOpenLoginBrowser/,
  );

  const reviewIndex = statusStripSource.indexOf("title={t('workspace.reviewEntry')}");
  const browserIndex = statusStripSource.indexOf('data-ccem-workspace-browser-toggle="true"');
  assert.ok(reviewIndex > 0);
  assert.ok(browserIndex > reviewIndex);
});

test('browser panel exposes only Mode 2 sidebar chrome and native surface IPC', async () => {
  const [browserPanelSource, browserPanelChromeSource, cssSource] = await Promise.all([
    fs.readFile(
      path.join(desktopDir, 'src', 'components', 'workspace', 'BrowserPanel.tsx'),
      'utf8',
    ),
    fs.readFile(
      path.join(desktopDir, 'src', 'components', 'workspace', 'BrowserPanelChrome.tsx'),
      'utf8',
    ),
    fs.readFile(path.join(desktopDir, 'src', 'index.css'), 'utf8'),
  ]);

  assert.match(browserPanelSource, /data-ccem-browser-panel="true"/);
  assert.match(browserPanelSource, /data-ccem-browser-backend="login"/);
  assert.match(browserPanelSource, /backend: 'login'/);
  assert.match(browserPanelSource, /data-ccem-browser-resize-handle="true"/);
  // The workspace side panel already renders the tab header; the browser panel
  // must not stack a second persistent strip under it. Surface statuses are
  // on-demand elements inside the navigation toolbar, not a separate row.
  assert.doesNotMatch(browserPanelSource, /data-ccem-browser-tab-strip|BrowserPanelTabStrip/);
  assert.doesNotMatch(browserPanelSource, /data-ccem-browser-status-strip|BrowserPanelStatusStrip/);
  assert.match(browserPanelSource, /<BrowserPanelNavigation/);
  assert.match(browserPanelChromeSource, /data-ccem-browser-navigation="true"/);
  assert.match(browserPanelChromeSource, /data-ccem-browser-url-display="true"/);
  assert.match(browserPanelChromeSource, /data-ccem-browser-url-input="true"/);
  assert.match(browserPanelSource, /browserSurfaceClient\.acquire/);
  assert.match(browserPanelSource, /browser_surface_state_changed/);
  assert.match(browserPanelSource, /browserSurfaceClient\.navigate/);
  assert.match(browserPanelSource, /browserSurfaceClient\.release/);
  assert.match(browserPanelSource, /occlude: occludeSurface/);
  assert.match(browserPanelSource, /autoHandoffAttemptedLeaseRef/);
  assert.match(browserPanelChromeSource, /data-ccem-browser-control-toggle="true"/);
  assert.doesNotMatch(browserPanelChromeSource, /loginBrowserControl\.pauseAgent/);
  assert.doesNotMatch(
    `${browserPanelSource}\n${browserPanelChromeSource}`,
    /backend:\s*'preview'|backend === 'preview'|browser_open|browser_set_visible|usePreviewSurfaceMutation/i,
  );

  // Surface-close and popup-close actions moved from the removed tab strip into
  // the navigation toolbar; the recovery/cleanup/popup/crashed status texts are
  // on-demand elements of that same toolbar with unchanged predicates.
  assert.match(browserPanelChromeSource, /workspace\.browserPopupClose/);
  assert.match(browserPanelChromeSource, /loginBrowserControl\.closeBrowser/);
  assert.match(browserPanelChromeSource, /data-ccem-browser-recovery-status=/);
  assert.match(browserPanelChromeSource, /sessionStatus === 'cleanup_required'/);
  assert.match(browserPanelChromeSource, /lifecycle === 'failed' \|\| lifecycle === 'closed'/);
  assert.match(browserPanelChromeSource, /workspace\.browserPopupActive/);
  assert.match(browserPanelChromeSource, /workspace\.browserCrashed/);

  const navigationIndex = browserPanelSource.indexOf('<BrowserPanelNavigation');
  assert.ok(navigationIndex > 0);
  assert.match(browserPanelSource, /recoveryStates=\{recoveryStates\}/);
  assert.match(browserPanelSource, /lifecycle=\{lifecycle\}/);

  const browserPanelCss = cssSource.match(/\.workspace-browser-panel \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.match(browserPanelCss, /border-left:/);
  assert.doesNotMatch(browserPanelCss, /border-radius:/);

  // BrowserPanel's DOMRect is used as an AppKit child-view rectangle. Any transformed ancestor
  // changes that DOMRect without changing the native parent NSView, so the workspace motion
  // layers must become transform-free as soon as a native browser owner is mounted.
  assert.match(
    cssSource,
    /\[data-motion-page='workspace'\]:has\(\[data-ccem-browser-panel-owner\]\)[\s\S]*?transform:\s*none\s*!important/,
  );
  assert.match(
    cssSource,
    /\.page-transition-enter:has\(\[data-ccem-browser-panel-owner\]\)[\s\S]*?animation:\s*none\s*!important/,
  );
});
