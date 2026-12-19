import type { NavigationDirection } from './navigationHistory';

const BROWSER_PANEL_SELECTOR = '[data-ccem-browser-panel], [data-ccem-browser-panel-owner]';

export function isMacOSPlatform(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }
  return /mac/i.test(navigator.userAgent) || /mac/i.test(navigator.platform);
}

function closestBrowserPanel(node: unknown): boolean {
  if (!node || typeof node !== 'object') {
    return false;
  }
  const el = node as Partial<Element>;
  if (typeof el.closest === 'function') {
    return Boolean(el.closest(BROWSER_PANEL_SELECTOR));
  }
  const parent = (node as Partial<Node>).parentElement;
  if (parent && typeof parent.closest === 'function') {
    return Boolean(parent.closest(BROWSER_PANEL_SELECTOR));
  }
  return false;
}

export function isEventInsideBrowserPanel(
  target: EventTarget | null,
  activeElement: Element | null,
): boolean {
  return closestBrowserPanel(target) || closestBrowserPanel(activeElement);
}

export function isEditableInputTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const el = target as Partial<HTMLElement>;
  const tagName = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') {
    return true;
  }
  if (el.isContentEditable) {
    return true;
  }
  if (typeof el.closest === 'function' && el.closest('[contenteditable="true"], [contenteditable=""]')) {
    return true;
  }
  return false;
}

export function resolveNavigationKeyDirection(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'defaultPrevented' | 'isComposing' | 'target'>,
  options: {
    isMac: boolean;
    activeElement?: Element | null;
  },
): NavigationDirection | null {
  if (event.defaultPrevented || event.isComposing) {
    return null;
  }
  if (isEditableInputTarget(event.target)) {
    return null;
  }
  if (isEventInsideBrowserPanel(event.target, options.activeElement ?? null)) {
    return null;
  }

  if (options.isMac) {
    if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
      return null;
    }
    if (event.key === '[' || event.code === 'BracketLeft') {
      return 'back';
    }
    if (event.key === ']' || event.code === 'BracketRight') {
      return 'forward';
    }
    return null;
  }

  if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) {
    return null;
  }
  if (event.key === 'ArrowLeft') {
    return 'back';
  }
  if (event.key === 'ArrowRight') {
    return 'forward';
  }
  return null;
}

export type SideMouseButton = 3 | 4;

export function sideButtonToDirection(button: number): NavigationDirection | null {
  if (button === 3) return 'back';
  if (button === 4) return 'forward';
  return null;
}

/**
 * Physical press-pairing deduplicator for mouse side buttons (3 = back, 4 = forward).
 *
 * Some browsers/WebViews emit `mousedown -> mouseup -> auxclick` for a single
 * physical press, while others emit only `mousedown -> mouseup`, only `mouseup`,
 * or only `auxclick`. Pairing by physical press rather than a short timer
 * avoids both double-triggering on a single click AND dropping rapid double clicks.
 */
export interface MouseSideButtonTracker {
  handleMouseDown: (button: number, insideBrowserPanel: boolean) => boolean;
  handleMouseUp: (button: number, insideBrowserPanel: boolean) => NavigationDirection | null;
  handleAuxClick: (button: number, insideBrowserPanel: boolean) => NavigationDirection | null;
  reset: () => void;
}

export function createMouseSideButtonTracker(): MouseSideButtonTracker {
  let pressedButton: SideMouseButton | null = null;
  let pressedInsideBrowser = false;
  let activePressConsumed = false;
  let suppressNextAuxClickForButton: SideMouseButton | null = null;

  return {
    handleMouseDown(button, insideBrowserPanel) {
      if (button !== 3 && button !== 4) {
        return false;
      }
      // A new physical press always clears any stale auxclick suppression from the prior press.
      suppressNextAuxClickForButton = null;
      pressedButton = button;
      pressedInsideBrowser = insideBrowserPanel;
      activePressConsumed = false;
      return !insideBrowserPanel;
    },
    handleMouseUp(button, insideBrowserPanel) {
      if (button !== 3 && button !== 4) {
        return null;
      }
      const startedInBrowser = pressedButton === button && pressedInsideBrowser;
      const alreadyConsumed = pressedButton === button && activePressConsumed;

      if (pressedButton === button) {
        activePressConsumed = true;
        pressedButton = null;
        pressedInsideBrowser = false;
      }

      if (insideBrowserPanel || startedInBrowser) {
        suppressNextAuxClickForButton = button;
        return null;
      }
      if (alreadyConsumed) {
        return null;
      }

      // Suppress the trailing `auxclick` belonging to this same physical press.
      suppressNextAuxClickForButton = button;
      return sideButtonToDirection(button);
    },
    handleAuxClick(button, insideBrowserPanel) {
      if (button !== 3 && button !== 4) {
        return null;
      }
      if (suppressNextAuxClickForButton === button) {
        suppressNextAuxClickForButton = null;
        return null;
      }
      const startedInBrowser = pressedButton === button && pressedInsideBrowser;
      if (pressedButton === button) {
        activePressConsumed = true;
        pressedButton = null;
        pressedInsideBrowser = false;
      }
      if (insideBrowserPanel || startedInBrowser) {
        return null;
      }
      return sideButtonToDirection(button);
    },
    reset() {
      pressedButton = null;
      pressedInsideBrowser = false;
      activePressConsumed = false;
      suppressNextAuxClickForButton = null;
    },
  };
}
