import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { readNativeWebviewZoom } from '@/hooks/useZoom';
import { resolveSidePanelWidth } from './browserPanelLayout';

interface SidePanelWindowLayout {
  grown: number;
  duration_ms: number;
  fullscreen: boolean;
}

/** Widths held while the window frame moves, so nothing inside it reflows. */
export interface SidePanelMotion {
  column: number;
  panel: number;
}

/** Horizontal margins of the workspace column (mx-3). */
const COLUMN_GUTTER = 24;
const FULLSCREEN_SETTLE_MS = 400;

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The web view follows the native frame a little late; wait for it, not for the clock. */
async function waitForInnerWidth(target: number, durationMs: number) {
  const deadline = performance.now() + durationMs + 500;
  while (Math.abs(window.innerWidth - target) >= 1 && performance.now() < deadline) {
    await new Promise((resolve) => { window.setTimeout(resolve, 16); });
  }
}

/**
 * Opening the side panel makes the window wider instead of the conversation
 * narrower. During the change the column and the panel keep fixed widths and the
 * moving window edge uncovers the panel like a drawer.
 *
 * Only opening and closing resize the window. Switching to a session whose panel
 * is closed leaves it alone, so browsing sessions never makes the window jump.
 */
export function useSidePanelWindow({ layoutRef, open, ownerKey, revision, width, close }: {
  layoutRef: RefObject<HTMLElement>;
  open: boolean;
  ownerKey: string;
  revision: number;
  width: number;
  close: () => void;
}) {
  const [motion, setMotion] = useState<SidePanelMotion | null>(null);
  const [closing, setClosing] = useState(false);
  const latest = useRef({ open, revision, width });
  latest.current = { open, revision, width };
  const previous = useRef<{ open: boolean; ownerKey: string } | null>(null);
  /** CSS pixels the window gained for the panel. */
  const grown = useRef(0);
  const closingRef = useRef(false);
  /** Asked from the native window: `screen` can describe another display. */
  const fullscreen = useRef(false);
  const retryAfterFullscreen = useRef(false);
  const queue = useRef<Promise<void>>(Promise.resolve());

  const enqueue = useCallback((step: () => Promise<void>) => {
    queue.current = queue.current.then(step).catch((error) => {
      // Without the native side the panel simply shares the window.
      console.debug('Side panel window resize unavailable:', error);
    }).finally(() => setMotion(null));
    return queue.current;
  }, []);

  const resizeWindow = useCallback(async (nextOpen: boolean, animate = true) => {
    const zoom = readNativeWebviewZoom();
    const layout = await invoke<SidePanelWindowLayout>('set_side_panel_window', {
      open: nextOpen,
      width: latest.current.width * zoom,
      animate: animate && !reducedMotion(),
    });
    fullscreen.current = layout.fullscreen;
    retryAfterFullscreen.current = layout.fullscreen;
    const before = grown.current;
    grown.current = layout.grown / zoom;
    return { change: layout.fullscreen ? 0 : grown.current - before, durationMs: layout.duration_ms };
  }, []);

  const layoutWidth = useCallback(() => layoutRef.current?.getBoundingClientRect().width ?? 0, [layoutRef]);

  /** The column keeps the width it has without the panel, which starts out past the window edge. */
  const holdForExpand = useCallback(() => {
    const total = layoutWidth();
    if (total <= 0 || fullscreen.current) return;
    const { width: preferred } = latest.current;
    setMotion({ column: total - COLUMN_GUTTER, panel: resolveSidePanelWidth(preferred, total + preferred) });
  }, [layoutWidth]);

  const expand = useCallback(() => enqueue(async () => {
    if (!latest.current.open || grown.current > 0) return;
    holdForExpand();
    const startWidth = layoutWidth();
    const startInner = window.innerWidth;
    const { change, durationMs } = await resizeWindow(true);
    if (change <= 0) return;
    if (startWidth > 0) {
      const total = startWidth + change;
      const panel = resolveSidePanelWidth(latest.current.width, total);
      setMotion({ column: total - panel - COLUMN_GUTTER, panel });
    }
    await waitForInnerWidth(startInner + change, durationMs);
  }), [enqueue, holdForExpand, layoutWidth, resizeWindow]);

  const holdForCollapse = useCallback(() => {
    const total = layoutWidth();
    if (total <= 0 || fullscreen.current) return;
    setMotion({
      column: total - grown.current - COLUMN_GUTTER,
      panel: resolveSidePanelWidth(latest.current.width, total),
    });
  }, [layoutWidth]);

  const collapse = useCallback(async () => {
    const startInner = window.innerWidth;
    const { change, durationMs } = await resizeWindow(false);
    // The native side keeps a window the user has maximized since.
    if (durationMs > 0) await waitForInnerWidth(startInner + change, durationMs);
  }, [resizeWindow]);

  // Before paint: the first frame with the panel must not squeeze the column.
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { open, ownerKey };
    if (!before) {
      // A reloaded page starts closed; return width an earlier page asked for.
      if (!open) void enqueue(async () => { await resizeWindow(false, false); });
      else void expand();
      return;
    }
    if (open && !before.open && grown.current === 0) {
      holdForExpand();
      void expand();
    } else if (!open && before.open && before.ownerKey === ownerKey && grown.current > 0) {
      holdForCollapse();
      void enqueue(async () => {
        if (!latest.current.open) await collapse();
      });
    }
  }, [open, ownerKey, collapse, enqueue, expand, holdForCollapse, holdForExpand, resizeWindow]);

  /** Close after the window edge has covered the panel, so it leaves with its content. */
  const requestClose = useCallback(() => {
    if (!latest.current.open || closingRef.current) return;
    if (grown.current === 0 || fullscreen.current) {
      close();
      return;
    }
    closingRef.current = true;
    setClosing(true);
    const requested = latest.current.revision;
    void enqueue(async () => {
      try {
        holdForCollapse();
        await collapse();
      } finally {
        closingRef.current = false;
        setClosing(false);
        // Something was opened in the panel meanwhile: bring it back instead.
        if (latest.current.revision === requested) close();
        else void expand();
      }
    });
  }, [close, collapse, enqueue, expand, holdForCollapse]);

  // A full-screen window has no width to give. Catch up once it is a window again.
  useEffect(() => {
    let timer = 0;
    let disposed = false;
    const readFullscreen = async () => {
      try {
        const value = await getCurrentWindow().isFullscreen();
        if (!disposed) fullscreen.current = value;
      } catch {
        // No native window (browser preview, tests).
      }
    };
    const onResize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(async () => {
        await readFullscreen();
        if (disposed || fullscreen.current || !retryAfterFullscreen.current) return;
        retryAfterFullscreen.current = false;
        if (latest.current.open) void expand();
        else {
          holdForCollapse();
          void enqueue(collapse);
        }
      }, FULLSCREEN_SETTLE_MS);
    };
    void readFullscreen();
    window.addEventListener('resize', onResize);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.removeEventListener('resize', onResize);
    };
  }, [collapse, enqueue, expand, holdForCollapse]);

  return { motion, closing, requestClose };
}
