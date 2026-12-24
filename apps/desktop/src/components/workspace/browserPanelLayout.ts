export const SIDE_PANEL_WIDTH_STORAGE_KEY = 'ccem-side-panel-width';
export const SIDE_PANEL_DEFAULT_WIDTH = 460;
export const SIDE_PANEL_MIN_WIDTH = 360;
export const SIDE_PANEL_MAX_SHARE = 0.6;

/** The width the user asked for, independent of the current window. */
export function normalizeSidePanelWidth(value: unknown): number {
  const width = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  if (!Number.isFinite(width)) return SIDE_PANEL_DEFAULT_WIDTH;
  return Math.max(SIDE_PANEL_MIN_WIDTH, Math.round(width));
}

/** The width that request gets in a layout this wide. */
export function resolveSidePanelWidth(preferred: number, layoutWidth: number): number {
  const width = normalizeSidePanelWidth(preferred);
  if (!Number.isFinite(layoutWidth) || layoutWidth <= 0) return width;
  return Math.min(width, Math.max(SIDE_PANEL_MIN_WIDTH, Math.round(layoutWidth * SIDE_PANEL_MAX_SHARE)));
}

export function calculateSidePanelWidth({
  layoutWidth,
  layoutRight,
  pointerClientX,
}: {
  layoutWidth: number;
  layoutRight: number;
  pointerClientX: number;
}): number {
  return resolveSidePanelWidth(layoutRight - pointerClientX, layoutWidth);
}
