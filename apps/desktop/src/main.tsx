import React, { type ComponentType } from 'react';
import ReactDOM from 'react-dom/client';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { initPerformanceMode } from './lib/performance';
import { initPerfLog } from './lib/perf-log';
import { resolveDesktopWindowRoot, type DesktopWindowRoot } from './lib/windowRootRouting';
import { initializeWebcontentRecovery } from './lib/webcontentRecovery';
import { initializeNativeBrowserOverlays } from './lib/nativeBrowserOverlay';
import './index.css';

const rootName = resolveRootName();
initPerformanceMode();
if (rootName === 'main') {
  initPerfLog();
}

function resolveRootName(): DesktopWindowRoot {
  const requestedWindow = new URLSearchParams(window.location.search).get('window');
  let nativeWindowLabel: string | null = null;
  try {
    nativeWindowLabel = getCurrentWindow().label;
  } catch {
    // Browser-only preview has no native Tauri window label.
  }
  const root = resolveDesktopWindowRoot(requestedWindow, nativeWindowLabel);
  document.documentElement.dataset.window = root;
  return root;
}

// Each webview loads only its own page root. The tray cockpit and desktop pet
// are small popovers; statically importing App here made them parse the whole
// main-window bundle (workspace, editors, browser surfaces) on every cold open.
function loadRoot(root: DesktopWindowRoot): Promise<ComponentType> {
  switch (root) {
    case 'desktop-pet':
      return import('./pages/PetOverlay').then((module) => module.PetOverlay);
    case 'tray-cockpit':
      return import('./pages/TrayCockpit').then((module) => module.TrayCockpit);
    case 'main':
    default: {
      // The recovery fence must start synchronously at boot; App downloads in
      // parallel and mounts only after native composition setup settled.
      const ready = initializeWebcontentRecovery().then(initializeNativeBrowserOverlays);
      const app = import('./App').then((module) => module.default);
      return Promise.all([app, ready]).then(([App]) => App);
    }
  }
}

void loadRoot(rootName).then((Root) => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode><Root /></React.StrictMode>,
  );
});
