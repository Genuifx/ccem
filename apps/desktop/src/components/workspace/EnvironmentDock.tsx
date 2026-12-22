import { useEffect, useImperativeHandle, useLayoutEffect, useRef, forwardRef } from 'react';
import { Bot } from '@/lib/lucide-react';
import { resolveIcon } from '@/components/history/ModelIcon';

export interface DockFamily {
  key: string;
  label: string;
  /** Model or provider hint the brand mark is resolved from. */
  hint: string | undefined;
}

export interface EnvironmentDockHandle {
  /** Position along the families, fractional while between two of them. */
  setPosition: (position: number) => void;
}

/** Brand glyph that stays visible in both themes: black marks take the text color. */
export function BrandMark({ hint, size = 16 }: { hint: string | undefined; size?: number }) {
  const entry = resolveIcon(hint);
  const box = `${size / 16}rem`;
  if (!entry) return <Bot style={{ width: box, height: box }} />;
  const Icon = entry.icon;
  if (entry.variant === 'avatar') return <Icon size={size} shape="square" />;
  return (
    <Icon
      size={box}
      style={entry.variant || entry.needsContrastBg ? undefined : { color: entry.color }}
    />
  );
}

const REACH = 58;
const MAGNIFY = 0.42;

/**
 * One brand mark per model family. Doubles as the list's scroll indicator: the
 * lit mark and the needle under it follow the scroll position continuously.
 * Press a mark, or press and slide across them, to travel.
 *
 * Painted imperatively: it changes on every scroll and pointer frame.
 */
export const EnvironmentDock = forwardRef<EnvironmentDockHandle, {
  families: DockFamily[];
  onTravel: (family: string) => void;
  onRelease: () => void;
}>(function EnvironmentDock({ families, onTravel, onRelease }, ref) {
  const rootRef = useRef<HTMLDivElement>(null);
  const needleRef = useRef<HTMLSpanElement>(null);
  const positionRef = useRef(0);
  const pointerRef = useRef<number | null>(null);
  const travelledRef = useRef<string | null>(null);

  const paint = () => {
    const root = rootRef.current;
    if (!root) return;
    const tile = root.clientWidth / families.length;
    const position = positionRef.current;
    root.querySelectorAll<HTMLElement>('[data-dock-mark]').forEach((mark, index) => {
      const lit = Math.max(0, 1 - Math.abs(position - index));
      const distance = pointerRef.current === null
        ? REACH
        : Math.min(REACH, Math.abs(pointerRef.current - (index + 0.5) * tile));
      // Cosine falloff: neighbours swell with the mark under the pointer.
      const near = (Math.cos((distance / REACH) * Math.PI) + 1) / 2;
      const glow = Math.max(lit, near);
      mark.style.transform = `translateY(${-3.5 * near}px) scale(${1 + 0.12 * lit + MAGNIFY * near})`;
      mark.style.filter = `grayscale(${1 - glow})`;
      mark.style.opacity = String(0.5 + 0.5 * glow);
    });
    if (needleRef.current) {
      // Stretches while crossing from one mark to the next.
      const between = 1 - Math.abs((position % 1) * 2 - 1);
      needleRef.current.style.transform =
        `translateX(${(position + 0.5) * tile - 6}px) scaleX(${1 + between * 1.1})`;
    }
  };

  useImperativeHandle(ref, () => ({
    setPosition: (position) => {
      positionRef.current = position;
      paint();
    },
  }));
  useLayoutEffect(paint);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const observer = new ResizeObserver(paint);
    observer.observe(root);
    return () => observer.disconnect();
  });

  const track = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    pointerRef.current = event.clientX - box.left;
    paint();
    if (!(event.buttons & 1)) return;
    const index = Math.floor((pointerRef.current / box.width) * families.length);
    const family = families[Math.max(0, Math.min(families.length - 1, index))].key;
    if (travelledRef.current === family) return;
    travelledRef.current = family;
    onTravel(family);
  };
  const release = () => {
    if (travelledRef.current === null) return;
    travelledRef.current = null;
    onRelease();
  };

  return (
    <div
      ref={rootRef}
      data-env-dock
      className="relative flex h-full min-w-0 flex-1 touch-none select-none items-stretch"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // Focus stays in the search field, so typing still searches.
        event.preventDefault();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        track(event);
      }}
      onPointerMove={track}
      onPointerUp={release}
      onPointerCancel={release}
      onPointerLeave={() => {
        pointerRef.current = null;
        paint();
      }}
    >
      {families.map((family, index) => (
        <button
          key={family.key}
          type="button"
          tabIndex={-1}
          aria-label={family.label}
          data-dock-family={family.key}
          // Pointer presses are handled above; this serves assistive tech.
          onClick={(event) => {
            if (event.detail !== 0) return;
            onTravel(family.key);
            onRelease();
          }}
          className="flex min-w-0 flex-1 cursor-pointer items-center justify-center outline-none animate-in fade-in-0 slide-in-from-bottom-2 duration-300 motion-reduce:animate-none"
          style={{ animationDelay: `${index * 22}ms`, animationFillMode: 'backwards' }}
        >
          <span
            data-dock-mark
            className="flex origin-bottom items-center justify-center text-foreground transition-[transform,filter,opacity] duration-150 ease-out will-change-transform motion-reduce:transition-none"
          >
            <BrandMark hint={family.hint} size={17} />
          </span>
        </button>
      ))}
      <span
        ref={needleRef}
        aria-hidden
        className="pointer-events-none absolute bottom-[3px] left-0 h-[2.5px] w-3 rounded-full bg-primary shadow-[0_0_8px_hsl(var(--primary)/0.55)]"
      />
    </div>
  );
});
