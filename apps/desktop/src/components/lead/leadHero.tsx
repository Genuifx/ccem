import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';
import { cn } from '@/lib/utils';

/** The parts of a lead's row that fly into its popover's header. */
export type HeroKind = 'avatar' | 'name';

const EASE = 'cubic-bezier(0.2, 0.9, 0.1, 1)';
const REVEAL_MS = 420;
const FLIGHT_MS = 460;

interface HeroScene {
  register: (kind: HeroKind, el: HTMLElement) => void;
}

const HeroContext = createContext<HeroScene | null>(null);

/** Ref for a header element that should fly in from the row; outside a stage it does nothing. */
export function useLeadHero(kind: HeroKind) {
  const scene = useContext(HeroContext);
  return useCallback((el: HTMLElement | null) => {
    if (el) scene?.register(kind, el);
  }, [scene, kind]);
}

function reducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** FLIP: start the target where the source is drawn, then let it settle into its own place. */
function fly(kind: HeroKind, source: HTMLElement, target: HTMLElement): Animation | null {
  const from = source.getBoundingClientRect();
  const to = target.getBoundingClientRect();
  if (!from.width || !to.width) return null;
  let first: string;
  let origin: string;
  if (kind === 'avatar') {
    origin = '0 0';
    first = `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width})`;
  } else {
    // Text boxes stretch with their flex rows: scale by font size, line up left edges and centers.
    const scale = parseFloat(getComputedStyle(source).fontSize) / parseFloat(getComputedStyle(target).fontSize);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    origin = '0 50%';
    first = `translate(${from.left - to.left}px, ${dy}px) scale(${scale})`;
  }
  return target.animate(
    [{ transform: first, transformOrigin: origin }, { transform: 'none', transformOrigin: origin }],
    { duration: FLIGHT_MS, easing: EASE },
  );
}

/** Grows the popover out of the row: a clip that starts on the row's box and opens to the card and its shadow. */
function reveal(content: HTMLElement, row: HTMLElement) {
  const from = row.getBoundingClientRect();
  const box = content.getBoundingClientRect();
  const inset = [
    from.top - box.top,
    Math.max(0, box.right - from.right),
    Math.max(0, box.bottom - from.bottom),
    Math.max(0, from.left - box.left),
  ].map((value) => `${Math.round(value)}px`).join(' ');
  content.animate(
    [
      { clipPath: `inset(${inset} round 8px)` },
      // Past the edges, so the shadow is uncovered too.
      { clipPath: 'inset(-48px round 12px)' },
    ],
    { duration: REVEAL_MS, easing: EASE },
  );
}

interface LeadHeroStageProps {
  /** The row the popover grows out of. */
  rowRef: RefObject<HTMLElement>;
  sources: Record<HeroKind, RefObject<HTMLElement>>;
  /** Changes slide the new view in; the first one arrives with the reveal. */
  view: string;
  children: ReactNode;
}

/**
 * Lives inside a PopoverContent and plays once per opening: the card grows out
 * of the row and the header's avatar and name fly in from the row's.
 */
export function LeadHeroStage({ rowRef, sources, view, children }: LeadHeroStageProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const firstView = useRef(view);
  const placed = useRef(false);
  const played = useRef(new Set<HeroKind>());
  const pending = useRef(new Map<HeroKind, HTMLElement>());
  const flights = useRef(new Map<HeroKind, { target: HTMLElement; animation: Animation }>());

  const scene = useMemo<HeroScene>(() => ({
    register(kind, el) {
      if (reducedMotion()) return;
      const source = sources[kind].current;
      if (played.current.has(kind)) {
        // A header that re-renders as new elements (loading -> loaded) takes over the
        // flight where it stands, instead of snapping to the end.
        const flight = flights.current.get(kind);
        if (!source || !flight || flight.target === el || flight.animation.playState !== 'running') return;
        const resumed = fly(kind, source, el);
        if (!resumed) return;
        resumed.currentTime = flight.animation.currentTime;
        flight.animation.cancel();
        flights.current.set(kind, { target: el, animation: resumed });
        return;
      }
      if (!placed.current) {
        pending.current.set(kind, el);
        return;
      }
      played.current.add(kind);
      const animation = source ? fly(kind, source, el) : null;
      if (animation) flights.current.set(kind, { target: el, animation });
    },
  }), [sources]);

  useLayoutEffect(() => {
    const content = stageRef.current?.parentElement;
    const wrapper = content?.parentElement;
    if (!content || !wrapper) return;
    // Radix parks the popover off screen at translate(0, -200%) until it is positioned.
    const isPlaced = () => !wrapper.style.transform.includes('-200%');
    const start = () => {
      placed.current = true;
      if (reducedMotion()) return;
      if (rowRef.current) reveal(content, rowRef.current);
      for (const [kind, el] of pending.current) {
        if (el.isConnected) scene.register(kind, el);
      }
      pending.current.clear();
    };
    if (isPlaced()) {
      start();
      return;
    }
    // Mutation callbacks run before the next paint: the card never shows a frame at full size.
    const observer = new MutationObserver(() => {
      if (!isPlaced()) return;
      observer.disconnect();
      start();
    });
    observer.observe(wrapper, { attributes: true, attributeFilter: ['style'] });
    return () => observer.disconnect();
  }, [rowRef, scene]);

  return (
    <HeroContext.Provider value={scene}>
      <div ref={stageRef}>
        <div
          key={view}
          className={cn(
            view !== firstView.current && 'animate-in fade-in-0 slide-in-from-top-1 duration-200 motion-reduce:animate-none',
          )}
        >
          {children}
        </div>
      </div>
    </HeroContext.Provider>
  );
}
