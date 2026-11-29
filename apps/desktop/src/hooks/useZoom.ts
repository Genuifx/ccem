import { useEffect } from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';

// Whole-app zoom shortcuts for the desktop shell:
//   Cmd+= / Cmd++ / Cmd+- / Cmd+0 on macOS
//   Ctrl+= / Ctrl++ / Ctrl+- / Ctrl+0 elsewhere
//
// Why root `rem` scaling + single-frame transition freeze + perceptual steps:
//   1. `WKWebView.setPageZoom` and WebKit CSS `zoom` share WebKit's internal
//      `effectiveZoom` path, which fails to scale `em` padding on inherited
//      font sizes (clipping ordered list markers) and mutates
//      `window.devicePixelRatio` to fractional values (`2.2`, `2.6`, `3.2`),
//      blurring GPU-composited layers on Retina displays.
//   2. Scaling `:root` font-size (`16px * zoom`) paired with build-time
//      `postcss-zoom-rem` keeps `devicePixelRatio` at exact native hardware
//      scale for razor-sharp vector text/SVG rasterization up to 2.0x, keeps
//      `100vh`/`100vw` exact, and keeps `getBoundingClientRect()` 1:1 with
//      host-window logical coordinates.
//   3. Freezing CSS transitions for one paint frame (`data-zoom-transitioning`)
//      eliminates staggered `transition-all` layout wobble, while preserving
//      scroll ratios and emitting HUD feedback makes stepping feel atomic and
//      native like Chromium/Linear.

export const CCEM_ZOOM_STORAGE_KEY = 'ccem-zoom-level';
export const CCEM_ZOOM_CHANGE_EVENT = 'ccem-zoom-change';
export const CCEM_ZOOM_COMMAND_EVENT = 'ccem-zoom-command';
export const CCEM_ZOOM_FEEDBACK_EVENT = 'ccem-zoom-feedback';
export type AppZoomCommand = 'zoom_in' | 'zoom_out' | 'zoom_reset';

// Perceptual zoom ladder: 10% fine steps around 100% (80%–120%), geometric
// steps toward 50% and 200% so every keypress has uniform visual weight.
export const APP_ZOOM_STEPS = [
  0.5,
  0.6,
  0.67,
  0.75,
  0.8,
  0.9,
  1.0,
  1.1,
  1.2,
  1.35,
  1.5,
  1.75,
  2.0,
] as const;

export const MIN_APP_ZOOM = APP_ZOOM_STEPS[0];
export const MAX_APP_ZOOM = APP_ZOOM_STEPS[APP_ZOOM_STEPS.length - 1];
const DEFAULT_ZOOM = 1.0;
const BASE_ROOT_FONT_SIZE_PX = 16;
const STEP_EPSILON = 0.001;

let appliedZoom = DEFAULT_ZOOM;
let nativeWebviewZoom = DEFAULT_ZOOM;
let transitionFreezeRaf1: number | null = null;
let transitionFreezeRaf2: number | null = null;
let transitionFreezeTimeout: ReturnType<typeof setTimeout> | null = null;

export function readAppZoom(): number {
  return appliedZoom;
}

// Native child surfaces (CEF BrowserPanel, AppKit/Win32 overlay regions, and
// macOS file-drop points) convert against the native WebView zoom factor, which
// stays pinned at 1.0 when UI scaling is driven through `:root` font-size.
export function readNativeWebviewZoom(): number {
  return nativeWebviewZoom;
}

function isMacPlatform(): boolean {
  const platform = navigator.platform || '';
  const userAgent = navigator.userAgent || '';
  return /\b(Mac|iPhone|iPad|iPod)\b/.test(platform) || userAgent.includes('Macintosh');
}

function isZoomModifier(e: KeyboardEvent, isMac: boolean): boolean {
  if (e.altKey) return false;
  return isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

function clamp(value: number): number {
  if (Number.isNaN(value)) return DEFAULT_ZOOM;
  return Math.min(MAX_APP_ZOOM, Math.max(MIN_APP_ZOOM, value));
}

function roundZoom(value: number): number {
  return Math.round(value * 100) / 100;
}

export function resolveNextZoomStep(current: number, direction: 'in' | 'out'): number {
  if (direction === 'in') {
    for (const step of APP_ZOOM_STEPS) {
      if (step > current + STEP_EPSILON) {
        return step;
      }
    }
    return MAX_APP_ZOOM;
  }
  for (let index = APP_ZOOM_STEPS.length - 1; index >= 0; index -= 1) {
    const step = APP_ZOOM_STEPS[index];
    if (step < current - STEP_EPSILON) {
      return step;
    }
  }
  return MIN_APP_ZOOM;
}

function readStoredZoom(): number {
  try {
    const raw = localStorage.getItem(CCEM_ZOOM_STORAGE_KEY);
    if (!raw) return DEFAULT_ZOOM;
    const parsed = parseFloat(raw);
    if (!Number.isFinite(parsed)) return DEFAULT_ZOOM;
    return roundZoom(clamp(parsed));
  } catch {
    return DEFAULT_ZOOM;
  }
}

interface ScrollSnapshot {
  element: HTMLElement;
  wasAtBottom: boolean;
  scrollRatio: number;
}

function captureScrollSnapshots(): ScrollSnapshot[] {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') {
    return [];
  }
  const candidates = document.querySelectorAll<HTMLElement>(
    '.ccem-scroll-area-viewport, [data-radix-scroll-area-viewport], main',
  );
  const snapshots: ScrollSnapshot[] = [];
  for (const element of Array.from(candidates)) {
    const maxScroll = element.scrollHeight - element.clientHeight;
    if (maxScroll <= 1 || element.scrollTop <= 0) continue;
    // Live transcripts have their own item-key ResizeObserver compensator;
    // skip them so follow/reading mode invariants stay owned in one place.
    if (typeof element.querySelector === 'function' && element.querySelector('[data-transcript-item-key]')) {
      continue;
    }
    const wasAtBottom = maxScroll - element.scrollTop <= 8;
    snapshots.push({
      element,
      wasAtBottom,
      scrollRatio: element.scrollTop / maxScroll,
    });
  }
  return snapshots;
}

function restoreScrollSnapshots(snapshots: ScrollSnapshot[]): void {
  for (const { element, wasAtBottom, scrollRatio } of snapshots) {
    if (wasAtBottom) {
      element.scrollTop = element.scrollHeight;
      continue;
    }
    const nextMaxScroll = Math.max(0, element.scrollHeight - element.clientHeight);
    element.scrollTop = Math.round(scrollRatio * nextMaxScroll);
  }
}

function clearTransitionFreezeTimers(): void {
  if (transitionFreezeRaf1 !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(transitionFreezeRaf1);
    transitionFreezeRaf1 = null;
  }
  if (transitionFreezeRaf2 !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(transitionFreezeRaf2);
    transitionFreezeRaf2 = null;
  }
  if (transitionFreezeTimeout !== null) {
    clearTimeout(transitionFreezeTimeout);
    transitionFreezeTimeout = null;
  }
}

function freezeTransitionsForSingleFrame(root: HTMLElement): void {
  if (!root.dataset) return;
  clearTransitionFreezeTimers();
  root.dataset.zoomTransitioning = 'true';

  const release = () => {
    clearTransitionFreezeTimers();
    if (root.dataset) {
      delete root.dataset.zoomTransitioning;
    }
  };

  if (typeof requestAnimationFrame === 'function') {
    transitionFreezeRaf1 = requestAnimationFrame(() => {
      transitionFreezeRaf1 = null;
      transitionFreezeRaf2 = requestAnimationFrame(() => {
        transitionFreezeRaf2 = null;
        release();
      });
    });
  }
  // Fallback in case the window is occluded and WebKit pauses animation frames.
  if (typeof setTimeout === 'function') {
    transitionFreezeTimeout = setTimeout(release, 90);
  }
}

function applyDomZoom(value: number, { interactive = false }: { interactive?: boolean } = {}): void {
  const snapshots = interactive ? captureScrollSnapshots() : [];
  if (typeof document !== 'undefined' && document.documentElement) {
    const root = document.documentElement;
    if (interactive) {
      freezeTransitionsForSingleFrame(root);
    }
    root.style.setProperty('--ccem-app-zoom', String(value));
    if (value === DEFAULT_ZOOM) {
      root.style.removeProperty('font-size');
      if (root.dataset) {
        delete root.dataset.appZoom;
      }
    } else {
      root.style.fontSize = `${roundZoom(BASE_ROOT_FONT_SIZE_PX * value)}px`;
      if (root.dataset) {
        root.dataset.appZoom = String(value);
      }
    }
  }
  if (snapshots.length > 0) {
    restoreScrollSnapshots(snapshots);
  }
  appliedZoom = value;
  emitZoomChange(value);
}

async function resetNativeWebviewZoom(): Promise<void> {
  try {
    await getCurrentWebview().setZoom(DEFAULT_ZOOM);
    nativeWebviewZoom = DEFAULT_ZOOM;
  } catch (err) {
    // The webview API can fail outside of a Tauri shell (e.g. browser preview)
    // or if the permission is missing. Don't crash the UI in that case.
    console.warn('[useZoom] setZoom reset failed', err);
  }
}

function persistZoom(value: number): void {
  try {
    if (value === DEFAULT_ZOOM) {
      localStorage.removeItem(CCEM_ZOOM_STORAGE_KEY);
    } else {
      localStorage.setItem(CCEM_ZOOM_STORAGE_KEY, String(value));
    }
  } catch {
    // Ignore storage failures (private mode, quota, etc.).
  }
}

function emitZoomChange(value: number): void {
  window.dispatchEvent(new CustomEvent(CCEM_ZOOM_CHANGE_EVENT, { detail: { zoom: value } }));
}

function emitZoomFeedback(value: number): void {
  window.dispatchEvent(new CustomEvent(CCEM_ZOOM_FEEDBACK_EVENT, { detail: { zoom: value } }));
}

function isAppZoomCommand(value: unknown): value is AppZoomCommand {
  return value === 'zoom_in' || value === 'zoom_out' || value === 'zoom_reset';
}

export function dispatchAppZoomCommand(command: AppZoomCommand): void {
  window.dispatchEvent(new CustomEvent(CCEM_ZOOM_COMMAND_EVENT, {
    detail: { command },
  }));
}

export function useZoom(): void {
  useEffect(() => {
    // Clear any residual native WebView pageZoom from older sessions so DOM
    // geometry stays 1:1 with host logical points and Retina DPR stays exact.
    void resetNativeWebviewZoom();

    // Restore the persisted UI zoom on mount without showing the interactive HUD.
    const initial = readStoredZoom();
    applyDomZoom(initial, { interactive: false });
    persistZoom(initial);

    let current = initial;
    const isMac = isMacPlatform();

    const setZoom = (next: number) => {
      const clamped = roundZoom(clamp(next));
      if (clamped !== current) {
        current = clamped;
        applyDomZoom(clamped, { interactive: true });
        persistZoom(clamped);
      }
      emitZoomFeedback(clamped);
    };

    const applyZoomCommand = (command: AppZoomCommand) => {
      switch (command) {
        case 'zoom_in':
          setZoom(resolveNextZoomStep(current, 'in'));
          break;
        case 'zoom_out':
          setZoom(resolveNextZoomStep(current, 'out'));
          break;
        case 'zoom_reset':
          setZoom(DEFAULT_ZOOM);
          break;
      }
    };

    const handler = (e: KeyboardEvent) => {
      if (!isZoomModifier(e, isMac)) return;

      const key = e.key;
      const code = e.code || '';
      // Cmd+= and Cmd++ (Shift+=) and numpad + all mean "zoom in".
      if (key === '=' || key === '+' || code === 'Equal' || code === 'NumpadAdd') {
        e.preventDefault();
        applyZoomCommand('zoom_in');
        return;
      }
      if (key === '-' || key === '_' || code === 'Minus' || code === 'NumpadSubtract') {
        e.preventDefault();
        applyZoomCommand('zoom_out');
        return;
      }
      if (key === '0' || code === 'Digit0' || code === 'Numpad0') {
        e.preventDefault();
        applyZoomCommand('zoom_reset');
        return;
      }
    };

    const handleZoomCommandEvent = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const command = (event.detail as { command?: unknown } | null)?.command;
      if (!isAppZoomCommand(command)) return;
      applyZoomCommand(command);
    };

    window.addEventListener('keydown', handler, { capture: true });
    window.addEventListener(CCEM_ZOOM_COMMAND_EVENT, handleZoomCommandEvent);
    return () => {
      clearTransitionFreezeTimers();
      if (typeof document !== 'undefined' && document.documentElement?.dataset) {
        delete document.documentElement.dataset.zoomTransitioning;
      }
      window.removeEventListener('keydown', handler, { capture: true });
      window.removeEventListener(CCEM_ZOOM_COMMAND_EVENT, handleZoomCommandEvent);
    };
  }, []);
}
