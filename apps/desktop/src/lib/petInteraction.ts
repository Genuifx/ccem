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
