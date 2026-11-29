import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale } from '@/locales';

const ZOOM_FEEDBACK_EVENT = 'ccem-zoom-feedback';
const ZOOM_COMMAND_EVENT = 'ccem-zoom-command';
const HUD_VISIBLE_MS = 1100;
const HUD_EXIT_MS = 160;

/**
 * Lightweight native-style zoom percentage pill (e.g. "120% · 重置").
 * Sized with inline logical pixels so the HUD itself stays compact and
 * unscaled even when the document underneath is zoomed to 50% or 200%.
 */
export function AppZoomHud() {
  const { t } = useLocale();
  const [zoom, setZoom] = useState<number | null>(null);
  const [visible, setVisible] = useState(false);
  const hoveredRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);
  const unmountTimerRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (unmountTimerRef.current !== null) {
      window.clearTimeout(unmountTimerRef.current);
      unmountTimerRef.current = null;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    clearTimers();
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      if (hoveredRef.current) return;
      setVisible(false);
      unmountTimerRef.current = window.setTimeout(() => {
        unmountTimerRef.current = null;
        setZoom(null);
      }, HUD_EXIT_MS);
    }, HUD_VISIBLE_MS);
  }, [clearTimers]);

  useEffect(() => {
    const handleFeedback = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const next = (event.detail as { zoom?: unknown } | null)?.zoom;
      if (typeof next !== 'number' || !Number.isFinite(next)) return;
      setZoom(next);
      setVisible(true);
      scheduleHide();
    };

    window.addEventListener(ZOOM_FEEDBACK_EVENT, handleFeedback);
    return () => {
      clearTimers();
      window.removeEventListener(ZOOM_FEEDBACK_EVENT, handleFeedback);
    };
  }, [clearTimers, scheduleHide]);

  if (zoom === null) {
    return null;
  }

  const percent = Math.round(zoom * 100);
  const isDefault = percent === 100;

  return (
    <div
      role="status"
      aria-live="polite"
      data-zoom-hud="true"
      data-testid="app-zoom-hud"
      data-ccem-native-overlay=""
      onMouseEnter={() => {
        hoveredRef.current = true;
        clearTimers();
      }}
      onMouseLeave={() => {
        hoveredRef.current = false;
        scheduleHide();
      }}
      className="fixed z-[140] flex select-none items-center border border-border/65 bg-popover/90 text-popover-foreground shadow-lg backdrop-blur-xl"
      style={{
        top: 'max(50px, calc(3rem + 6px))',
        right: '16px',
        height: '30px',
        padding: isDefault ? '0 11px' : '0 5px 0 11px',
        gap: '6px',
        borderRadius: '999px',
        fontSize: '12px',
        lineHeight: '16px',
        opacity: visible ? 1 : 0,
        transform: visible ? 'translateY(0px) scale(1)' : 'translateY(-4px) scale(0.96)',
        transition: 'opacity 150ms cubic-bezier(0.22, 1, 0.36, 1), transform 150ms cubic-bezier(0.22, 1, 0.36, 1)',
        pointerEvents: visible ? 'auto' : 'none',
      }}
    >
      <span className="font-medium tabular-nums tracking-tight">{percent}%</span>
      {!isDefault && (
        <button
          type="button"
          data-testid="app-zoom-hud-reset"
          onClick={() => {
            window.dispatchEvent(new CustomEvent(ZOOM_COMMAND_EVENT, {
              detail: { command: 'zoom_reset' },
            }));
          }}
          className="cursor-pointer border-none bg-foreground/[0.07] font-medium text-muted-foreground hover:bg-foreground/[0.13] hover:text-foreground"
          style={{
            height: '20px',
            padding: '0 8px',
            borderRadius: '999px',
            fontSize: '11px',
            lineHeight: '20px',
          }}
        >
          {t('common.zoomReset')}
        </button>
      )}
    </div>
  );
}
