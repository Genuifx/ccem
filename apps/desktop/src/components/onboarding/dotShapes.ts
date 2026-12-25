import { DOT_ACCENT, type DotMask } from '@/lib/dotField';

const FONT = 'Inter, -apple-system, "PingFang SC", sans-serif';
const DIM = 'rgba(255, 255, 255, 0.35)';
const BRAND = 'CCEM';

/** The row every scene is centred on, leaving the lower third for controls. */
export const focusRow = (rows: number) => Math.round(rows * 0.41);

export type ToolState = 'checking' | 'found' | 'missing';
export const TOOL_PITCH = 8;

export function toolMarkOrigin(index: number, count: number, cols: number, rows: number) {
  return {
    col: Math.round(cols / 2) - 14,
    row: focusRow(rows) - Math.round((count * TOOL_PITCH) / 2) + index * TOOL_PITCH,
  };
}

function setWordFont(ctx: CanvasRenderingContext2D, text: string, cols: number, rows: number) {
  let size = rows * 0.38;
  ctx.font = `700 ${size}px ${FONT}`;
  const width = ctx.measureText(text).width;
  const limit = cols * 0.76;
  if (width > limit) {
    size *= limit / width;
    ctx.font = `700 ${size}px ${FONT}`;
  }
  ctx.textBaseline = 'middle';
  return size;
}

export const wordMask = (text: string): DotMask => (ctx, cols, rows) => {
  setWordFont(ctx, text, cols, rows);
  ctx.textAlign = 'center';
  ctx.fillText(text, cols / 2, focusRow(rows));
};

/** The brand spelled up to `count` letters, with a caret where the next one goes. */
export const typedMask = (count: number): DotMask => (ctx, cols, rows) => {
  const size = setWordFont(ctx, BRAND, cols, rows);
  const left = (cols - ctx.measureText(BRAND).width) / 2;
  ctx.textAlign = 'left';
  ctx.fillText(BRAND.slice(0, count), left, focusRow(rows));
  if (count >= BRAND.length) return;
  const caretHeight = Math.round(size * 0.72);
  ctx.fillStyle = DOT_ACCENT;
  ctx.fillRect(
    Math.round(left + ctx.measureText(BRAND.slice(0, count)).width) + 1,
    focusRow(rows) - Math.round(caretHeight / 2),
    2,
    caretHeight,
  );
};

export const BRAND_LENGTH = BRAND.length;

export const providerMask = (name: string, index: number, count: number): DotMask => (ctx, cols, rows) => {
  wordMask(name)(ctx, cols, rows);
  const left = Math.round(cols / 2 - ((count - 1) * 3) / 2);
  const row = Math.round(rows * 0.68);
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = i === index ? DOT_ACCENT : DIM;
    ctx.fillRect(left + i * 3, row, 1, 1);
  }
};

const MARKS: Record<ToolState, Array<[number, number]>> = {
  checking: [[1, 0], [2, 0], [3, 0], [0, 1], [4, 1], [0, 2], [4, 2], [0, 3], [4, 3], [1, 4], [2, 4], [3, 4]],
  found: [[0, 2], [1, 3], [2, 4], [3, 3], [4, 2], [5, 1]],
  missing: [[1, 2], [2, 2], [3, 2]],
};

export const toolsMask = (states: ToolState[]): DotMask => (ctx, cols, rows) => {
  states.forEach((state, index) => {
    const { col, row } = toolMarkOrigin(index, states.length, cols, rows);
    ctx.fillStyle = state === 'found' ? DOT_ACCENT : DIM;
    for (const [x, y] of MARKS[state]) ctx.fillRect(col + x, row + y, 1, 1);
  });
};

/** Outlines the real sidebar edge and composer so the dots land on the app. */
export function workspaceMask(gap: number): DotMask {
  const visible = (selector: string) => {
    const rect = document.querySelector(selector)?.getBoundingClientRect();
    return rect && rect.height > 0 ? rect : null;
  };
  const divider = visible('[data-ccem-workspace-sidebar-resize-handle]');
  const composer = visible('[data-composer-shell-card]');
  return (ctx, _cols, rows) => {
    const cell = (value: number) => Math.round(value / gap - 0.5);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
    if (divider) ctx.fillRect(cell(divider.left + divider.width / 2), 0, 1, rows);
    if (composer) {
      const left = cell(composer.left), top = cell(composer.top);
      const width = cell(composer.right) - left, height = cell(composer.bottom) - top;
      ctx.fillRect(left + 1, top, width - 1, 1);
      ctx.fillRect(left + 1, top + height, width - 1, 1);
      ctx.fillRect(left, top + 1, 1, height - 1);
      ctx.fillRect(left + width, top + 1, 1, height - 1);
    }
  };
}
