import { useEffect } from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';

// Whole-app zoom shortcuts for the desktop shell:
//   Cmd+= / Cmd++ / Cmd+- / Cmd+0 on macOS
//   Ctrl+= / Ctrl++ / Ctrl+- / Ctrl+0 elsewhere
//
// Why root `rem` scaling instead of `webview.setZoom()` / CSS `zoom`:
//   1. `WKWebView.setPageZoom` and WebKit CSS `zoom` share WebKit's internal
//      `effectiveZoom` path, which fails to scale `em` padding on inherited
//      font sizes (clipping ordered list markers) and mutates
//      `window.devicePixelRatio` to fractional values (`2.2`, `2.6`, `3.2`),
//      blurring GPU-composited layers (`contain: layout paint`, glass cards,
//      transforms, and canvases) on Retina displays.
//   2. Scaling `:root` font-size (`16px * zoom`) paired with build-time
//      `postcss-zoom-rem` keeps `devicePixelRatio` at exact native hardware
//      scale for razor-sharp vector text/SVG rasterization up to 2.0x, keeps
//      `100vh`/`100vw` exact, and keeps `getBoundingClientRect()` 1:1 with
//      host-window logical coordinates.

export const CCEM_ZOOM_STORAGE_KEY = 'ccem-zoom-level';
export const CCEM_ZOOM_CHANGE_EVENT = 'ccem-zoom-change';
export const CCEM_ZOOM_COMMAND_EVENT = 'ccem-zoom-command';
export type AppZoomCommand = 'zoom_in' | 'zoom_out' | 'zoom_reset';

export const MIN_APP_ZOOM = 0.5;
export const MAX_APP_ZOOM = 2.0;
const STEP = 0.1;
const DEFAULT_ZOOM = 1.0;
const BASE_ROOT_FONT_SIZE_PX = 16;

let appliedZoom = DEFAULT_ZOOM;
let nativeWebviewZoom = DEFAULT_ZOOM;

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
  // Avoid floating-point drift when stepping by 0.1.
  return Math.round(value * 100) / 100;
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

function applyDomZoom(value: number): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    const root = document.documentElement;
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

    // Restore the persisted UI zoom on mount.
    const initial = readStoredZoom();
    applyDomZoom(initial);
    persistZoom(initial);

    let current = initial;
    const isMac = isMacPlatform();

    const setZoom = (next: number) => {
      const clamped = roundZoom(clamp(next));
      if (clamped === current) return;
      current = clamped;
      applyDomZoom(clamped);
      persistZoom(clamped);
    };

    const applyZoomCommand = (command: AppZoomCommand) => {
      switch (command) {
        case 'zoom_in':
          setZoom(current + STEP);
          break;
        case 'zoom_out':
          setZoom(current - STEP);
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
      window.removeEventListener('keydown', handler, { capture: true });
      window.removeEventListener(CCEM_ZOOM_COMMAND_EVENT, handleZoomCommandEvent);
    };
  }, []);
}
