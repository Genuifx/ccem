import { buildPetDisplayFromEvents, type PetNotificationSourceSession } from './petNotifications';
import type { NativeSessionSummary, ReplayBatch } from './tauri-ipc';

export interface PetPoint {
  x: number;
  y: number;
}

export interface PetRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width?: number;
  height?: number;
}

export interface PetDisplayCacheEntry {
  signature: string;
  title: string | null;
  latestModelOutput: string | null;
}

export interface ElementHitStyle {
  pointerEvents?: string;
  visibility?: string;
  display?: string;
  opacity?: string;
}

export function isPointInRect(point: PetPoint, rect: PetRect): boolean {
  return (
    point.x >= rect.left
    && point.x <= rect.right
    && point.y >= rect.top
    && point.y <= rect.bottom
  );
}

/**
 * Matches `.pet-overlay-cat__hit-area` (`border-radius: 999px`) using its
 * inscribed ellipse so transparent corners outside the rounded cat silhouette
 * remain natively click-through.
 */
export function isPointInEllipse(point: PetPoint, rect: PetRect): boolean {
  const width = rect.width ?? (rect.right - rect.left);
  const height = rect.height ?? (rect.bottom - rect.top);
  if (width <= 0 || height <= 0) {
    return false;
  }
  const rx = width / 2;
  const ry = height / 2;
  const cx = rect.left + rx;
  const cy = rect.top + ry;
  const dx = (point.x - cx) / rx;
  const dy = (point.y - cy) / ry;
  return dx * dx + dy * dy <= 1;
}

export function intersectRects(a: PetRect, b: PetRect): PetRect | null {
  const left = Math.max(a.left, b.left);
  const right = Math.min(a.right, b.right);
  const top = Math.max(a.top, b.top);
  const bottom = Math.min(a.bottom, b.bottom);
  if (right <= left || bottom <= top) {
    return null;
  }
  return { left, right, top, bottom };
}

/**
 * Filters out non-interactive / invisible elements (`pointer-events: none`,
 * `opacity: 0`, `visibility: hidden`, `display: none`) and clips the element's
 * rect against all clipping ancestor boxes (e.g. `overflow: hidden`).
 */
export function clipInteractiveRect(
  rect: PetRect,
  style: ElementHitStyle,
  clipAncestors: readonly PetRect[],
): PetRect | null {
  if (
    style.pointerEvents === 'none'
    || style.visibility === 'hidden'
    || style.display === 'none'
  ) {
    return null;
  }
  if (style.opacity !== undefined) {
    const parsedOpacity = Number.parseFloat(style.opacity);
    if (Number.isFinite(parsedOpacity) && parsedOpacity <= 0.01) {
      return null;
    }
  }
  if (rect.right <= rect.left || rect.bottom <= rect.top) {
    return null;
  }

  let visible: PetRect = {
    left: rect.left,
    right: rect.right,
    top: rect.top,
    bottom: rect.bottom,
  };
  for (const clipBox of clipAncestors) {
    const clipped = intersectRects(visible, clipBox);
    if (!clipped) {
      return null;
    }
    visible = clipped;
  }
  return visible;
}

function isClippingOverflow(value: string): boolean {
  return value === 'hidden' || value === 'clip' || value === 'scroll' || value === 'auto';
}

export function collectVisibleInteractiveRect(el: HTMLElement): PetRect | null {
  const computed = window.getComputedStyle(el);
  const clipAncestors: PetRect[] = [];
  let ancestor = el.parentElement;
  while (ancestor) {
    const ancestorStyle = window.getComputedStyle(ancestor);
    if (
      isClippingOverflow(ancestorStyle.overflow)
      || isClippingOverflow(ancestorStyle.overflowX)
      || isClippingOverflow(ancestorStyle.overflowY)
    ) {
      const box = ancestor.getBoundingClientRect();
      clipAncestors.push({
        left: box.left,
        right: box.right,
        top: box.top,
        bottom: box.bottom,
      });
    }
    ancestor = ancestor.parentElement;
  }

  const raw = el.getBoundingClientRect();
  return clipInteractiveRect(
    { left: raw.left, right: raw.right, top: raw.top, bottom: raw.bottom },
    {
      pointerEvents: computed.pointerEvents,
      visibility: computed.visibility,
      display: computed.display,
      opacity: computed.opacity,
    },
    clipAncestors,
  );
}

export function hitTestPetOverlay(params: {
  point: PetPoint | null;
  catRect: PetRect | null;
  bubbleRects: readonly PetRect[];
  dismissRects: readonly PetRect[];
  isDragging: boolean;
}): { hoveringCat: boolean; hoveringInteractive: boolean } {
  const { point, catRect, bubbleRects, dismissRects, isDragging } = params;
  if (!point) {
    return {
      hoveringCat: false,
      hoveringInteractive: isDragging,
    };
  }

  const hoveringCat = Boolean(catRect && isPointInEllipse(point, catRect));
  if (hoveringCat || isDragging) {
    return {
      hoveringCat,
      hoveringInteractive: true,
    };
  }

  for (const rect of bubbleRects) {
    if (isPointInRect(point, rect)) {
      return { hoveringCat: false, hoveringInteractive: true };
    }
  }

  for (const rect of dismissRects) {
    if (isPointInRect(point, rect)) {
      return { hoveringCat: false, hoveringInteractive: true };
    }
  }

  return { hoveringCat: false, hoveringInteractive: false };
}

export function didWindowMove(
  before: PetPoint | null,
  after: PetPoint | null,
  thresholdPx = 2,
): boolean {
  if (!before || !after) {
    return false;
  }
  return Math.hypot(after.x - before.x, after.y - before.y) >= thresholdPx;
}

/**
 * Runs single-flight refresh iterations with generation fencing. When an older
 * generation aborts mid-flight because of a rapid disable -> re-enable cycle,
 * any newly queued refresh for the active generation runs immediately instead
 * of being dropped until the next 10s poll.
 */
export function createSingleFlightRefreshRunner(params: {
  isEnabled: () => boolean;
  getGeneration: () => number;
  runIteration: (shouldContinue: () => boolean) => Promise<void>;
}) {
  let inFlight = false;
  let queued = false;

  const trigger = async (): Promise<void> => {
    if (!params.isEnabled()) {
      return;
    }
    if (inFlight) {
      queued = true;
      return;
    }

    inFlight = true;
    try {
      do {
        queued = false;
        const generation = params.getGeneration();
        const shouldContinue = () => (
          params.isEnabled() && params.getGeneration() === generation
        );
        if (!shouldContinue()) {
          continue;
        }
        await params.runIteration(shouldContinue);
      } while (queued && params.isEnabled());
    } finally {
      inFlight = false;
    }
  };

  const clearQueue = () => {
    queued = false;
  };

  return { trigger, clearQueue };
}

/**
 * Synchronously processes `pet-window-enabled-changed` so rapid `false -> true`
 * events batched by React within a single render frame still clear stale state
 * on disable and immediately enqueue a fresh generation refresh on re-enable
 * without relying on React state diffing to re-fire effects.
 */
export function applyPetEnabledTransition(params: {
  nextEnabled: boolean;
  listenersReady: boolean;
  onEnabledRefChange: (enabled: boolean) => void;
  onBumpGeneration: () => void;
  onDisableCleanup: () => void;
  onTriggerRefresh: () => void;
  onReenableSyncSize?: () => void;
  onScheduleReactState: (enabled: boolean) => void;
}): void {
  const {
    nextEnabled,
    listenersReady,
    onEnabledRefChange,
    onBumpGeneration,
    onDisableCleanup,
    onTriggerRefresh,
    onReenableSyncSize,
    onScheduleReactState,
  } = params;

  onEnabledRefChange(nextEnabled);
  onBumpGeneration();
  if (!nextEnabled) {
    onDisableCleanup();
  } else if (listenersReady) {
    onTriggerRefresh();
    onReenableSyncSize?.();
  }
  onScheduleReactState(nextEnabled);
}

/**
 * Deduplicates initial refresh triggers per visibility generation so a normal
 * `false -> true` toggle (where both the event listener and React effect fire)
 * issues only ONE refresh while a React-batched `false -> true` toggle still
 * triggers immediately.
 */
export function createGenerationDedupedTrigger(params: {
  getGeneration: () => number;
  trigger: () => void;
}) {
  let lastTriggeredGeneration = -1;

  const triggerOnceForCurrentGeneration = () => {
    const generation = params.getGeneration();
    if (lastTriggeredGeneration === generation) {
      return false;
    }
    lastTriggeredGeneration = generation;
    params.trigger();
    return true;
  };

  const reset = () => {
    lastTriggeredGeneration = -1;
  };

  return { triggerOnceForCurrentGeneration, reset };
}

/**
 * Schedules single-slot `requestAnimationFrame` callbacks guarded by component
 * mount state so late Promise `.then()` resolutions after unmount can never
 * register an orphan animation frame or emit stale IPC.
 */
export function createMountedRafScheduler(params: {
  isMounted: () => boolean;
  canRun: () => boolean;
  run: (force: boolean) => void;
  requestFrame?: (callback: () => void) => number;
  cancelFrame?: (id: number) => void;
}) {
  let rafId: number | null = null;
  const requestFrame = params.requestFrame ?? ((callback: () => void) => window.requestAnimationFrame(callback));
  const cancelFrame = params.cancelFrame ?? ((id: number) => window.cancelAnimationFrame(id));

  const schedule = (force = true): boolean => {
    if (!params.isMounted() || !params.canRun()) {
      return false;
    }
    if (rafId !== null) {
      cancelFrame(rafId);
    }
    rafId = requestFrame(() => {
      rafId = null;
      if (!params.isMounted() || !params.canRun()) {
        return;
      }
      params.run(force);
    });
    return true;
  };

  const cancel = () => {
    if (rafId !== null) {
      cancelFrame(rafId);
      rafId = null;
    }
  };

  return { schedule, cancel };
}

export async function hydrateNativeSessionDisplayWithGuard(params: {
  session: NativeSessionSummary;
  displayCache: Map<string, PetDisplayCacheEntry>;
  shouldContinue: () => boolean;
  fetchPreview: (runtimeId: string) => Promise<ReplayBatch>;
  fetchSummary: (runtimeId: string) => Promise<NativeSessionSummary | null>;
}): Promise<PetNotificationSourceSession> {
  const { session, displayCache, shouldContinue, fetchPreview, fetchSummary } = params;
  if (!shouldContinue()) {
    return session;
  }

  const cacheKey = `native:${session.runtime_id}`;
  const signature = `${session.updated_at || session.created_at}:${session.last_event_seq ?? 'none'}:${session.status}`;
  const cached = displayCache.get(cacheKey);
  if (cached?.signature === signature) {
    return {
      ...session,
      title: cached.title,
      latestModelOutput: cached.latestModelOutput,
    };
  }

  try {
    const batch = await fetchPreview(session.runtime_id);
    if (!shouldContinue()) {
      return session;
    }
    const display = buildPetDisplayFromEvents(batch.events);
    let resolvedTitle = display.title;
    if (!resolvedTitle && !session.display_title && !session.initial_user_prompt) {
      if (!shouldContinue()) {
        return session;
      }
      try {
        const detailed = await fetchSummary(session.runtime_id);
        if (!shouldContinue()) {
          return session;
        }
        resolvedTitle = detailed?.display_title ?? detailed?.initial_user_prompt ?? null;
      } catch (summaryError) {
        console.debug('Desktop pet summary fallback skipped:', summaryError);
      }
    }
    if (!shouldContinue()) {
      return session;
    }
    displayCache.set(cacheKey, {
      signature,
      title: resolvedTitle,
      latestModelOutput: display.latestModelOutput,
    });
    return {
      ...session,
      title: resolvedTitle,
      latestModelOutput: display.latestModelOutput,
    };
  } catch (error) {
    console.debug('Desktop pet event preview skipped:', error);
    return session;
  }
}
