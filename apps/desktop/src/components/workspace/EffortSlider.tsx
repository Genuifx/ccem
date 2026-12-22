import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import {
  barCountFor,
  createEffortWave,
  magnetize,
  paintEffortWave,
  sendRipple,
  settleEffortWave,
  stepEffortWave,
  type EffortWave,
} from '@/components/workspace/effortWave';

const WAVE_HEIGHT = 44;
/** Side room so the end labels stay centered under their stops. */
const LABEL_INSET = 14;
/** The canvas bleeds past the slider so the needle's glow fades out uncut. */
const BLEED = 8;
const INSET = LABEL_INSET + BLEED;

/**
 * Discrete effort slider drawn as a thought waveform (see `effortWave`).
 * Drag, click, label click and arrow keys all work; the canvas is decoration,
 * the root element carries the slider semantics.
 */
export function EffortSlider<Level extends string>({
  levels,
  labels,
  value,
  onChange,
  ariaLabel,
}: {
  levels: Level[];
  /** Translated short label per level, aligned with `levels`. */
  labels: string[];
  value: Level;
  onChange: (level: Level) => void;
  ariaLabel: string;
}) {
  const lastIndex = levels.length - 1;
  const activeIndex = Math.max(0, levels.indexOf(value));
  const stopFraction = (index: number) => (lastIndex <= 0 ? 0 : index / lastIndex);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const waveRef = useRef<EffortWave | null>(null);
  const [dragFraction, setDragFraction] = useState<number | null>(null);
  const isDragging = dragFraction !== null;
  /** Pointer focus keeps the arrow keys working without drawing a focus box. */
  const [pointerFocus, setPointerFocus] = useState(false);

  const stopCount = levels.length;
  const target = dragFraction === null
    ? stopFraction(activeIndex)
    : magnetize(dragFraction, stopCount);
  // The frame loop outlives renders, so it reads the latest input from a ref.
  const inputRef = useRef({ target, dragging: isDragging });
  inputRef.current = { target, dragging: isDragging };

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const styles = getComputedStyle(canvas);
    const primary = styles.getPropertyValue('--primary').trim();
    const foreground = styles.getPropertyValue('--foreground').trim();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let previous = performance.now();

    const render = (now: number) => {
      frame = requestAnimationFrame(render);
      // Layout size, not the bounding rect: the menu scales while it opens.
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width === 0) return;
      const ratio = window.devicePixelRatio || 1;
      const pixelWidth = Math.round(width * ratio);
      const pixelHeight = Math.round(height * ratio);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      const barCount = barCountFor(width - INSET * 2, stopCount);
      if (waveRef.current?.bars.length !== barCount) {
        waveRef.current = createEffortWave(barCount);
      }
      const wave = waveRef.current;
      if (reducedMotion.matches) settleEffortWave(wave, inputRef.current);
      else stepEffortWave(wave, inputRef.current, Math.max(0, now - previous) / 1000);
      previous = now;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      paintEffortWave(ctx, wave, { width, height, inset: INSET, primary, foreground });
    };
    frame = requestAnimationFrame(render);
    return () => cancelAnimationFrame(frame);
  }, [stopCount]);

  // Every level change, whatever caused it, rings out from the new stop.
  const previousIndexRef = useRef(activeIndex);
  useEffect(() => {
    if (previousIndexRef.current === activeIndex) return;
    previousIndexRef.current = activeIndex;
    const origin = lastIndex <= 0 ? 0 : activeIndex / lastIndex;
    if (waveRef.current) sendRipple(waveRef.current, origin, 0.22 + 0.3 * origin);
  }, [activeIndex, lastIndex]);

  const fractionFromPointer = (clientX: number): number => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || lastIndex <= 0) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left - INSET) / (rect.width - INSET * 2)));
  };

  const dragTo = (clientX: number) => {
    const fraction = fractionFromPointer(clientX);
    setDragFraction(fraction);
    const next = levels[Math.round(fraction * lastIndex)];
    if (next !== undefined && next !== value) onChange(next);
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    setPointerFocus(true);
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    dragTo(event.clientX);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const targets: Record<string, number> = {
      ArrowLeft: activeIndex - 1,
      ArrowDown: activeIndex - 1,
      ArrowRight: activeIndex + 1,
      ArrowUp: activeIndex + 1,
      Home: 0,
      End: lastIndex,
    };
    // Let Escape / Tab reach the menu; keep its typeahead and arrow
    // navigation from hijacking everything else.
    if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation();
    const target = targets[event.key];
    if (target === undefined) return;
    event.preventDefault();
    setPointerFocus(false);
    const next = Math.min(lastIndex, Math.max(0, target));
    if (next !== activeIndex) onChange(levels[next]);
  };

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={lastIndex}
      aria-valuenow={activeIndex}
      aria-valuetext={labels[activeIndex] ?? levels[activeIndex]}
      onPointerDown={handlePointerDown}
      onPointerMove={(event) => isDragging && dragTo(event.clientX)}
      onPointerUp={() => setDragFraction(null)}
      onPointerCancel={() => setDragFraction(null)}
      onLostPointerCapture={() => setDragFraction(null)}
      onKeyDown={handleKeyDown}
      onBlur={() => setPointerFocus(false)}
      className={cn(
        'w-full cursor-grab touch-none select-none rounded-lg outline-none active:cursor-grabbing',
        !pointerFocus && 'focus-visible:ring-2 focus-visible:ring-primary/30',
      )}
    >
      <canvas
        ref={canvasRef}
        aria-hidden
        className="block"
        style={{ height: WAVE_HEIGHT, width: `calc(100% + ${BLEED * 2}px)`, marginInline: -BLEED }}
      />
      <div className="relative h-4" style={{ marginInline: LABEL_INSET }}>
        {levels.map((level, index) => (
          <span
            key={level}
            className={cn(
              'absolute top-0 -translate-x-1/2 whitespace-nowrap text-[10px] leading-4 transition-colors duration-200',
              index === activeIndex ? 'font-medium text-primary' : 'text-muted-foreground/70',
            )}
            style={{ left: `${stopFraction(index) * 100}%` }}
          >
            {labels[index] ?? level}
          </span>
        ))}
      </div>
    </div>
  );
}
