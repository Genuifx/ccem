// A window-sized grid of dots that carries a real 2D wave. The idle grid is a
// CSS background (see dot-scene in onboarding.css and the boot splash in
// index.html); this canvas only paints dots that are lit or moving, so a quiet
// scene costs nothing and the static splash hands over without a flash.

/** Paints a shape in grid cells. White lights a dot, DOT_ACCENT tints it. */
export type DotMask = (ctx: CanvasRenderingContext2D, cols: number, rows: number) => void;

export const DOT_ACCENT = '#ff0000';

export interface DotOrigin { x: number; y: number; speed?: number }

interface Front {
  id: number;
  x: number;
  y: number;
  r: number;
  speed: number;
  target: Float32Array;
  tinted: Uint8Array;
}

export interface DotField {
  readonly gap: number;
  readonly cols: number;
  readonly rows: number;
  /** Push the surface at a point given in CSS pixels. */
  poke(x: number, y: number, power: number, radius?: number): void;
  /** Reveal a shape behind a wavefront, or at once when no origin is given. */
  show(mask: DotMask, origin?: DotOrigin): void;
  resize(): void;
  destroy(): void;
}

const STEP = 1 / 60;
const LEVELS = 10;
const QUIET = 0.004;

/** Keeps the grid near 9500 dots at any window size. index.html mirrors this. */
export function dotGap(width: number, height: number) {
  return Math.min(20, Math.max(10, Math.round(Math.sqrt((width * height) / 9500))));
}

export function createDotField(canvas: HTMLCanvasElement, reduced: boolean): DotField | null {
  const ctx = canvas.getContext('2d');
  const scratch = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!ctx || !scratch) return null;

  let gap = 10, cols = 0, rows = 0, width = 0, height = 0;
  let wave = new Float32Array(0), speed = wave, lit = wave, litSpeed = wave, current = wave;
  let accent = new Uint8Array(0);
  // Fronts overlap when shapes change quickly. Each dot remembers the newest
  // front that reached it, so a late older one cannot undo what it shows.
  let reached = new Uint32Array(0);
  let fronts: Front[] = [];
  let frontId = 0;
  let mask: DotMask | null = null;
  let frame = 0, last = 0, pending = 0;
  let ink = '', tint = '';

  const rasterize = (shape: DotMask) => {
    scratch.canvas.width = cols;
    scratch.canvas.height = rows;
    scratch.fillStyle = '#fff';
    shape(scratch, cols, rows);
    const { data } = scratch.getImageData(0, 0, cols, rows);
    const target = new Float32Array(cols * rows);
    const tinted = new Uint8Array(cols * rows);
    for (let i = 0; i < target.length; i++) {
      target[i] = data[i * 4 + 3] / 255;
      if (target[i] > 0 && data[i * 4 + 2] < 100) tinted[i] = 1;
    }
    return { target, tinted };
  };

  const adopt = ({ target, tinted }: ReturnType<typeof rasterize>) => {
    fronts = [];
    current = target;
    accent = tinted;
    lit = Float32Array.from(target);
    litSpeed = new Float32Array(target.length);
  };

  const step = () => {
    let energy = 0;
    for (let y = 1; y < rows - 1; y++) {
      for (let x = 1, i = y * cols + 1; x < cols - 1; x++, i++) {
        speed[i] += (wave[i - 1] + wave[i + 1] + wave[i - cols] + wave[i + cols] - 4 * wave[i]) * 0.2;
      }
    }
    for (const front of fronts) {
      const inner = front.r;
      front.r += front.speed * STEP;
      for (let y = 0, i = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++, i++) {
          const d = Math.hypot(x - front.x, y - front.y);
          if (d < inner || d >= front.r || reached[i] > front.id) continue;
          if (current[i] !== front.target[i]) speed[i] += 0.12;
          current[i] = front.target[i];
          accent[i] = front.tinted[i];
          reached[i] = front.id;
        }
      }
      energy = 1;
    }
    fronts = fronts.filter((front) => front.r <= Math.hypot(cols, rows));
    for (let i = 0; i < wave.length; i++) {
      speed[i] *= 0.965;
      wave[i] = (wave[i] + speed[i]) * 0.995;
      litSpeed[i] += (current[i] - lit[i]) * 0.11 - litSpeed[i] * 0.42;
      lit[i] += litSpeed[i];
      energy = Math.max(energy, Math.abs(speed[i]), Math.abs(wave[i]) * 0.2, Math.abs(litSpeed[i]));
    }
    return energy;
  };

  const draw = () => {
    ctx.clearRect(0, 0, width, height);
    const paths = Array.from({ length: LEVELS * 2 }, () => new Path2D());
    for (let y = 0, i = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++, i++) {
        const motion = Math.min(1, Math.abs(speed[i]) * 3.2 + Math.abs(wave[i]) * 0.12);
        const shape = Math.min(1.2, Math.max(0, lit[i]));
        if (motion < 0.03 && shape < 0.03) continue;
        const alpha = Math.min(1, 0.08 + shape * 0.9 + motion * 0.5);
        const r = (0.75 + shape * 3.4 + motion * 1.7) * (gap / 10);
        const px = (x + 0.5) * gap;
        const py = (y + 0.5) * gap - wave[i] * gap * 0.25;
        const level = Math.min(LEVELS - 1, Math.floor(alpha * LEVELS));
        const path = paths[level + (accent[i] && shape > 0.15 ? LEVELS : 0)];
        path.moveTo(px + r, py);
        path.arc(px, py, r, 0, Math.PI * 2);
      }
    }
    paths.forEach((path, i) => {
      ctx.globalAlpha = ((i % LEVELS) + 0.8) / LEVELS;
      ctx.fillStyle = i >= LEVELS ? tint : ink;
      ctx.fill(path);
    });
  };

  const tick = (now: number) => {
    pending = Math.min(0.25, pending + (now - last) / 1000);
    last = now;
    let energy = 1;
    while (pending >= STEP) {
      pending -= STEP;
      energy = step();
    }
    draw();
    frame = energy > QUIET ? requestAnimationFrame(tick) : 0;
  };

  const wake = () => {
    if (frame) return;
    const style = getComputedStyle(canvas);
    ink = style.color;
    tint = `hsl(${style.getPropertyValue('--primary').trim() || '211 85% 52%'})`;
    if (reduced) {
      draw();
      return;
    }
    last = performance.now();
    pending = 0;
    frame = requestAnimationFrame(tick);
  };

  const field: DotField = {
    get gap() { return gap; },
    get cols() { return cols; },
    get rows() { return rows; },
    poke(x, y, power, radius = 2) {
      if (reduced) return;
      const cx = x / gap - 0.5, cy = y / gap - 0.5;
      for (let j = -radius; j <= radius; j++) {
        for (let i = -radius; i <= radius; i++) {
          const col = Math.round(cx + i), row = Math.round(cy + j), d = Math.hypot(i, j);
          if (d > radius || col < 1 || row < 1 || col >= cols - 1 || row >= rows - 1) continue;
          speed[row * cols + col] += power * (1 - d / (radius + 1));
        }
      }
      wake();
    },
    show(shape, origin) {
      mask = shape;
      const next = rasterize(shape);
      if (!origin || reduced) adopt(next);
      else fronts.push({ id: ++frontId, x: origin.x / gap, y: origin.y / gap, r: 0, speed: origin.speed ?? 120, ...next });
      wake();
    },
    resize() {
      width = canvas.clientWidth || window.innerWidth;
      height = canvas.clientHeight || window.innerHeight;
      gap = dotGap(width, height);
      cols = Math.ceil(width / gap);
      rows = Math.ceil(height / gap);
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      document.documentElement.style.setProperty('--dot-gap', `${gap}px`);
      const size = cols * rows;
      wave = new Float32Array(size);
      speed = new Float32Array(size);
      reached = new Uint32Array(size);
      adopt(rasterize(mask ?? (() => {})));
      wake();
    },
    destroy() {
      cancelAnimationFrame(frame);
      frame = 0;
    },
  };
  field.resize();
  return field;
}
