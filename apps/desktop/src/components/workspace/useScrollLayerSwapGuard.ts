import { useLayoutEffect, type RefObject } from 'react';

/** WebKit backs a layer longer than this (CSS px) with tiles, a shorter one with one surface. */
export const WEBKIT_TILED_LAYER_THRESHOLD = 2048;
export const SCROLL_LAYER_SWAP_ATTRIBUTE = 'data-scroll-layer-swap';

const pausedFrames = new WeakMap<HTMLElement, number>();

function resumeNativeScroll(viewport: HTMLElement): void {
  const frame = pausedFrames.get(viewport);
  if (frame !== undefined) cancelAnimationFrame(frame);
  pausedFrames.delete(viewport);
  viewport.removeAttribute(SCROLL_LAYER_SWAP_ATTRIBUTE);
}

/**
 * Drop native scrolling until `frames` animation frames from now (see
 * index.css). The next commit must still see it: one frame is enough from a
 * scroll or resize callback, code that runs before the frame starts needs two.
 *
 * Also needed around a scrollTop correction: during a wheel or trackpad gesture
 * WebKit's scrolling thread otherwise overwrites it with its own old position.
 */
export function pauseNativeScroll(viewport: HTMLElement, frames = 1): void {
  resumeNativeScroll(viewport);
  viewport.setAttribute(SCROLL_LAYER_SWAP_ATTRIBUTE, '');
  const wait = (left: number) => {
    pausedFrames.set(viewport, requestAnimationFrame(() => {
      if (left > 1) wait(left - 1);
      else resumeNativeScroll(viewport);
    }));
  };
  wait(frames);
}

/**
 * WebKit leaks the old full-size surface (tens of MB) each time a scroller's
 * content crosses the tiling threshold, in either direction. Expanding earlier
 * history does that once per visit. Dropping native scrolling for the one frame
 * that crosses it (see index.css) tears the old layer down first instead of
 * swapping it in place; content and scroll position are unaffected.
 *
 * ResizeObserver runs after layout but before that frame is committed, which is
 * what makes a single frame enough.
 */
export function useScrollLayerSwapGuard(
  viewportRef: RefObject<HTMLElement>,
  contentRef: RefObject<HTMLElement>,
): void {
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (!viewport || !content || typeof ResizeObserver === 'undefined') return;

    const isTiled = () => viewport.scrollHeight > WEBKIT_TILED_LAYER_THRESHOLD;
    let tiled = isTiled();
    const observer = new ResizeObserver(() => {
      // A hidden (display:none) view has no layer and reports zero geometry.
      if (viewport.clientHeight === 0 || isTiled() === tiled) return;
      tiled = !tiled;
      pauseNativeScroll(viewport);
    });
    observer.observe(content);
    return () => {
      observer.disconnect();
      resumeNativeScroll(viewport);
    };
  }, [contentRef, viewportRef]);
}
