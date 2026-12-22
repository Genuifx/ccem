import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, Lock, Search, X } from '@/lib/lucide-react';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { resolveIcon } from '@/components/history/ModelIcon';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  BrandMark,
  EnvironmentDock,
  type EnvironmentDockHandle,
} from '@/components/workspace/EnvironmentDock';
import { resolveEnvironmentIconHint } from '@/components/workspace/sessionTreeIcons';
import {
  environmentModelLineup,
  environmentOpusModelLabel,
  familyDisplayName,
  filterEnvironments,
  groupEnvironments,
  modelDisplayName,
  type EnvironmentGroup,
} from '@/components/workspace/environmentGroups';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import type { Environment } from '@/store';

/** Below this many environments the list is faster to read than to search. */
const SEARCH_THRESHOLD = 8;
const GLIDE = '220ms cubic-bezier(0.22, 1, 0.36, 1)';
const EDGE_FADE = 18;
/** Half the distance over which the dock needle crosses between families. */
const SEAM = 20;
const prefersReducedMotion = () =>
  !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Emphasizes the parts of `text` that matched the search. */
function Matched({ text, query }: { text: string; query: string }) {
  const words = query.split(/\s+/).filter(Boolean)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (words.length === 0) return <>{text}</>;
  return (
    <>
      {text.split(new RegExp(`(${words.join('|')})`, 'gi')).map((part, index) => (
        index % 2 === 1
          ? <span key={index} className="font-semibold">{part}</span>
          : part
      ))}
    </>
  );
}

/**
 * Environment half of the composer menu: a dock of brand marks that travels a
 * list of main models (type anywhere to turn it into a search field), plus one shared side panel that slides to the hovered model and swaps its
 * environments. A model with a single environment is picked straight from the
 * list; the panel then only previews its lineup.
 *
 * Must be rendered inside a DropdownMenuContent whose element is `menuRef`.
 */
export function EnvironmentPicker({
  environments,
  envName,
  lockedBadge,
  lockedHint,
  menuRef,
  onEnvChange,
}: {
  environments: Environment[];
  envName: string;
  /** Set when the environment can't be changed here. */
  lockedBadge: string | null;
  lockedHint: string;
  menuRef: React.RefObject<HTMLDivElement>;
  onEnvChange: (envName: string) => void;
}) {
  const { t } = useLocale();
  const isLocked = lockedBadge !== null;
  const canSearch = !isLocked && environments.length >= SEARCH_THRESHOLD;
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const groups = useMemo(
    () => groupEnvironments(filterEnvironments(environments, query)),
    [environments, query],
  );
  const sections = useMemo(() => {
    const byFamily = new Map<string, EnvironmentGroup[]>();
    for (const group of groups) {
      byFamily.set(group.family, [...(byFamily.get(group.family) ?? []), group]);
    }
    return [...byFamily].map(([family, models]) => ({
      family,
      models,
      // A model of no known brand can still be recognized by its environment.
      hint: [resolveEnvironmentIconHint(models[0].envs[0]), models[0].envs[0].name]
        .find((hint) => resolveIcon(hint)),
    }));
  }, [groups]);
  const currentEnvironment = environments.find((environment) => environment.name === envName);
  const currentModel = currentEnvironment && environmentOpusModelLabel(currentEnvironment);

  // --- Shared second-level panel -------------------------------------------
  const [panel, setPanel] = useState<{ model: string; row: HTMLElement } | null>(null);
  const [panelBox, setPanelBox] = useState<{ top: number; height: number } | null>(null);
  const panelInnerRef = useRef<HTMLDivElement>(null);
  const panelTimerRef = useRef<number | null>(null);
  const panelWasOpenRef = useRef(false);
  const panelGroup = panel && groups.find((group) => group.model === panel.model);

  const clearPanelTimer = () => {
    if (panelTimerRef.current !== null) window.clearTimeout(panelTimerRef.current);
    panelTimerRef.current = null;
  };
  const closePanel = () => {
    clearPanelTimer();
    setPanel(null);
  };
  // Hover intent: once the panel is open, give a diagonal pointer path toward
  // it a beat before a row it crosses retargets the panel.
  const schedulePanel = (next: { model: string; row: HTMLElement }) => {
    clearPanelTimer();
    if (!panel || next.model === panel.model) {
      setPanel(next);
      return;
    }
    panelTimerRef.current = window.setTimeout(() => {
      panelTimerRef.current = null;
      setPanel(next);
    }, 90);
  };
  const enterPanel = (next: { model: string; row: HTMLElement }) => {
    clearPanelTimer();
    setPanel(next);
    requestAnimationFrame(() => {
      menuRef.current
        ?.querySelector<HTMLElement>('[data-env-panel] [role="menuitem"]:not([data-disabled])')
        ?.focus();
    });
  };

  useLayoutEffect(() => {
    const inner = panelInnerRef.current;
    // Not `menuRef`: Radix re-attaches that ref on every menu render, so it can
    // be null while a child's layout effect runs.
    const menu = inner?.closest('[role="menu"]');
    if (!panel || !menu || !inner) {
      panelWasOpenRef.current = false;
      setPanelBox(null);
      return;
    }
    const menuTop = menu.getBoundingClientRect().top;
    // The panel is border-box with its own padding + border; size it to the
    // list plus that chrome, or `overflow: hidden` clips the last row.
    const style = getComputedStyle(inner.parentElement!);
    const chrome = [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth]
      .reduce((sum, value) => sum + (parseFloat(value) || 0), 0);
    const height = inner.offsetHeight + chrome;
    const rowTop = panel.row.getBoundingClientRect().top - menuTop - 4;
    const maxTop = window.innerHeight - 12 - menuTop - height;
    setPanelBox({ top: Math.max(12 - menuTop, Math.min(rowTop, maxTop)), height });
  }, [panel]);
  useEffect(() => {
    if (panelBox) panelWasOpenRef.current = true;
  }, [panelBox]);
  useEffect(() => clearPanelTimer, []);

  // --- Gliding highlight ----------------------------------------------------
  const [glow, setGlow] = useState({ top: 0, height: 0, visible: false, glide: false });
  const moveGlow = (row: HTMLElement) => {
    setGlow((previous) => ({
      top: row.offsetTop,
      height: row.offsetHeight,
      visible: true,
      // Appear in place; only travel when already on another row.
      glide: previous.visible,
    }));
  };
  const hideGlow = () => setGlow((previous) => ({ ...previous, visible: false }));

  // --- Travelling between families --------------------------------------------
  const [searchOpen, setSearchOpen] = useState(false);
  const hasDock = canSearch && (sections.length >= 3 || !!query);
  const isSearching = !hasDock || searchOpen || !!query;
  const dockRef = useRef<EnvironmentDockHandle>(null);
  const glideRef = useRef(0);
  /** Family just travelled to; the others step back until the pointer returns. */
  const [spotlight, setSpotlight] = useState<string | null>(null);
  const spotlightTimerRef = useRef<number | null>(null);

  // The reading line moves from the top of the viewport to its bottom as the
  // list scrolls, so even the last short families get their turn on it.
  const measureTravel = () => {
    const viewport = scrollRef.current;
    if (!viewport) return null;
    const range = viewport.scrollHeight - viewport.clientHeight;
    const spans = Array.from(
      listRef.current?.querySelectorAll<HTMLElement>('[data-env-family]') ?? [],
      (section) => ({ top: section.offsetTop, bottom: section.offsetTop + section.offsetHeight }),
    );
    return { viewport, range, spans, pace: range > 0 ? 1 + viewport.clientHeight / range : 1 };
  };
  /** Rests on a family while the line is inside it, crosses over at the seams. */
  const dockPosition = () => {
    const travel = measureTravel();
    if (!travel || travel.range <= 0) return null;
    const line = travel.viewport.scrollTop * travel.pace;
    return travel.spans.slice(1).reduce((position, span, index) => {
      const seam = (travel.spans[index].bottom + span.top) / 2;
      const crossed = Math.max(0, Math.min(1, (line - seam) / (2 * SEAM) + 0.5));
      return position + crossed * crossed * (3 - 2 * crossed);
    }, 0);
  };
  const syncDock = () => {
    const position = dockPosition();
    if (position !== null) dockRef.current?.setPosition(position);
  };
  const stopGlide = () => {
    cancelAnimationFrame(glideRef.current);
    glideRef.current = 0;
  };
  const releaseSpotlight = (delay: number) => {
    if (spotlightTimerRef.current !== null) window.clearTimeout(spotlightTimerRef.current);
    spotlightTimerRef.current = window.setTimeout(() => setSpotlight(null), delay);
  };
  const travelTo = (family: string) => {
    const travel = measureTravel();
    const index = sections.findIndex((section) => section.family === family);
    if (!travel || index < 0) return;
    const { viewport, range, spans, pace } = travel;
    if (spotlightTimerRef.current !== null) window.clearTimeout(spotlightTimerRef.current);
    closePanel();
    hideGlow();
    setSpotlight(family);
    stopGlide();
    if (range <= 0) {
      dockRef.current?.setPosition(index);
      return;
    }
    // Family's first model on top, nudged as needed to keep the line inside it.
    const { top, bottom } = spans[index];
    const inset = Math.min(SEAM, (bottom - top) / 2);
    const nudged = Math.max((top + inset) / pace, Math.min((bottom - inset) / pace, top - 8));
    const target = index === 0
      ? 0
      : index === spans.length - 1 ? range : Math.max(0, Math.min(range, nudged));
    if (prefersReducedMotion()) {
      viewport.scrollTop = target;
      return;
    }
    // Critically damped spring: leaves at once, lands without a bounce.
    let position = viewport.scrollTop;
    let velocity = 0;
    let last = performance.now();
    const step = (now: number) => {
      const elapsed = Math.min(0.032, Math.max(0.001, (now - last) / 1000));
      last = now;
      const stiffness = 17;
      velocity += ((target - position) * stiffness * stiffness - 2 * stiffness * velocity) * elapsed;
      position += velocity * elapsed;
      const settled = Math.abs(target - position) < 0.4 && Math.abs(velocity) < 8;
      viewport.scrollTop = settled ? target : position;
      glideRef.current = settled ? 0 : requestAnimationFrame(step);
    };
    glideRef.current = requestAnimationFrame(step);
  };
  const travelBy = (direction: number) => {
    const from = spotlight
      ? sections.findIndex((section) => section.family === spotlight)
      : Math.round(dockPosition() ?? 0);
    travelTo(sections[Math.max(0, Math.min(sections.length - 1, from + direction))].family);
    releaseSpotlight(900);
  };
  useEffect(() => () => {
    cancelAnimationFrame(glideRef.current);
    if (spotlightTimerRef.current !== null) window.clearTimeout(spotlightTimerRef.current);
  }, []);

  // --- Scroll edges ----------------------------------------------------------
  const [edges, setEdges] = useState({ top: false, bottom: false });
  const measureEdges = () => {
    const viewport = scrollRef.current;
    if (!viewport) return;
    const top = viewport.scrollTop > 2;
    const bottom = viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - 2;
    setEdges((previous) => (
      previous.top === top && previous.bottom === bottom ? previous : { top, bottom }
    ));
  };

  // --- Search -----------------------------------------------------------------
  /** Freezes the list height while filtering so the menu doesn't jump about. */
  const [heldHeight, setHeldHeight] = useState<number | undefined>(undefined);
  const search = (next: string) => {
    if (!query && next) setHeldHeight(scrollRef.current?.offsetHeight);
    if (!next) setHeldHeight(undefined);
    closePanel();
    stopGlide();
    setSpotlight(null);
    setQuery(next);
  };

  // Rows that survive a filter change slide to their new place.
  const rowTopsRef = useRef(new Map<string, number>());
  const animatedQueryRef = useRef(query);
  useLayoutEffect(() => {
    const queryChanged = animatedQueryRef.current !== query;
    animatedQueryRef.current = query;
    if (queryChanged) {
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
      // Light up the row Enter would pick.
      const first = listRef.current?.querySelector<HTMLElement>('[data-env-group-row]');
      if (query.trim() && first) moveGlow(first);
      else hideGlow();
    }
    const animate = queryChanged
      && !prefersReducedMotion();
    const tops = new Map<string, number>();
    listRef.current?.querySelectorAll<HTMLElement>('[data-env-group-row]').forEach((row) => {
      const model = row.dataset.envGroupRow!;
      const before = rowTopsRef.current.get(model);
      tops.set(model, row.offsetTop);
      if (!animate || before === row.offsetTop || !row.animate) return;
      row.animate(
        before === undefined
          ? [{ opacity: 0 }, { opacity: 1 }]
          // Capped: a row from far down the list should settle, not fly in.
          : [
              { transform: `translateY(${Math.max(-48, Math.min(48, before - row.offsetTop))}px)`, opacity: 0.4 },
              { transform: 'none', opacity: 1 },
            ],
        { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      );
    });
    rowTopsRef.current = tops;
    measureEdges();
    syncDock();
  }, [groups, query]);

  // The menu is ready to type into as soon as it opens, and stays so while the
  // pointer moves focus across the rows.
  useEffect(() => {
    const menu = menuRef.current;
    if (!canSearch || !menu) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    const redirectTyping = (event: KeyboardEvent) => {
      const input = inputRef.current;
      if (!input || event.target === input || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== 'Backspace' && (event.key.length !== 1 || event.key === ' ')) return;
      // Not prevented: the character lands in the field we just focused.
      event.stopPropagation();
      input.focus({ preventScroll: true });
    };
    menu.addEventListener('keydown', redirectTyping, true);
    return () => {
      cancelAnimationFrame(frame);
      menu.removeEventListener('keydown', redirectTyping, true);
    };
  }, [canSearch, menuRef]);

  const rows = () => Array.from(
    listRef.current?.querySelectorAll<HTMLElement>('[data-env-group-row]') ?? [],
  );
  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape' && !query) return;
    // The menu would treat these as typeahead and row navigation.
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      search('');
      setSearchOpen(false);
    } else if (!query && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      if (hasDock) travelBy(event.key === 'ArrowRight' ? 1 : -1);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      const current = !query && rows().find((row) => row.dataset.currentEnvGroup);
      (current || rows()[0])?.focus();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (query.trim()) rows()[0]?.click();
    }
  };

  return (
    <>
      {canSearch ? (
        <div className="relative flex h-11 shrink-0 items-center pl-1.5 pr-3">
          <button
            type="button"
            tabIndex={-1}
            aria-label={t('workspace.environmentSearch')}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => {
              if (query) search('');
              setSearchOpen(hasDock && !isSearching);
              inputRef.current?.focus({ preventScroll: true });
            }}
            className="group/search flex h-8 w-9 shrink-0 cursor-pointer items-center justify-center text-muted-foreground/70 outline-none transition-colors duration-150 hover:text-foreground"
          >
            <span key={String(hasDock && isSearching)} className="animate-in fade-in-0 zoom-in-50 duration-200">
              {hasDock && isSearching ? <X className="h-3.5 w-3.5" /> : <Search className="h-3.5 w-3.5" />}
            </span>
          </button>
          <div
            className={cn(
              'flex h-full min-w-0 flex-1 transition-[opacity,transform] duration-200 ease-out',
              isSearching && 'pointer-events-none -translate-y-2 opacity-0',
            )}
          >
            {hasDock && (
              <EnvironmentDock
                ref={dockRef}
                families={sections.map((section) => ({
                  key: section.family,
                  label: familyDisplayName(section.family),
                  hint: section.hint,
                }))}
                onTravel={travelTo}
                onRelease={() => releaseSpotlight(900)}
              />
            )}
          </div>
          {/* Always focusable, so typing works while the dock is showing. */}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(event) => search(event.target.value)}
            onKeyDown={handleSearchKeyDown}
            onFocus={closePanel}
            placeholder={t('workspace.environmentSearch')}
            aria-label={t('workspace.environmentSearch')}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            className={cn(
              'absolute inset-y-0 left-[50px] right-3 border-0 bg-transparent p-0 text-[13px] text-foreground caret-primary outline-none transition-[opacity,transform] duration-200 ease-out placeholder:text-muted-foreground/60',
              !isSearching && 'pointer-events-none translate-y-2 opacity-0',
            )}
          />
        </div>
      ) : (
        <div className="flex shrink-0 items-center justify-between gap-3 px-3 py-1.5 text-2xs font-medium uppercase tracking-wider text-muted-foreground/70">
          <span>{t('workspace.environmentLabel')}</span>
          {isLocked && (
            <span className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-muted/35 px-1.5 py-0.5 normal-case tracking-normal text-muted-foreground">
              <Lock className="h-2.5 w-2.5" />
              {lockedBadge}
            </span>
          )}
        </div>
      )}
      {isLocked && (
        <p className="mx-2.5 mb-1.5 shrink-0 rounded-lg border border-border/60 bg-muted/25 px-2.5 py-2 text-[11px] leading-4 text-muted-foreground">
          {lockedHint}
        </p>
      )}
      <ScrollArea
        type="always"
        data-ccem-composer-environment-scroll
        // Flex chain (content → root → viewport) lets the list shrink to
        // whatever height the effort header leaves, then scroll.
        className={cn(
          'ccem-overlay-scroll flex min-h-0 max-h-[320px] flex-1 flex-col',
          // The dock already shows, and moves, the scroll position.
          (hasDock || (!edges.top && !edges.bottom)) && '[&_.ccem-scroll-area-thumb]:opacity-0',
        )}
        viewportClassName="min-h-0 flex-1"
        viewportRef={scrollRef}
        style={{
          minHeight: heldHeight,
          maskImage: `linear-gradient(to bottom, transparent, #000 ${edges.top ? EDGE_FADE : 0}px, #000 calc(100% - ${edges.bottom ? EDGE_FADE : 0}px), transparent)`,
        }}
        onWheelCapture={() => {
          stopGlide();
          setSpotlight(null);
        }}
        onPointerMoveCapture={() => {
          if (spotlight && !glideRef.current) setSpotlight(null);
        }}
        onScrollCapture={() => {
          measureEdges();
          syncDock();
          // The anchored panel can't follow a scrolling row; drop it instead.
          if (panel) closePanel();
        }}
      >
        <div ref={listRef} className="relative px-1.5 pb-2 pt-2">
          <div
            aria-hidden
            className="pointer-events-none absolute left-[42px] right-1.5 top-0 rounded-lg bg-foreground/[0.055]"
            style={{
              height: glow.height,
              opacity: glow.visible ? 1 : 0,
              transform: `translateY(${glow.top}px)`,
              transition: glow.glide ? `transform ${GLIDE}, opacity 120ms ease` : 'opacity 120ms ease',
            }}
          />
          {sections.map((section, index) => (
            <div
              key={section.family}
              data-env-family={section.family}
              className={cn(
                'flex transition-opacity duration-200',
                index > 0 && 'mt-2',
                spotlight && spotlight !== section.family && 'opacity-25',
              )}
            >
              <div className="w-9 shrink-0">
                {/* One mark per family, riding along while its models scroll by. */}
                <span className="sticky top-2 flex h-8 items-center justify-center text-foreground">
                  <BrandMark hint={section.hint} />
                </span>
              </div>
              <div className="min-w-0 flex-1">
                {section.models.map((group) => {
                  const isCurrent = currentModel === group.model;
                  const active = group.envs.find((environment) => environment.name === envName);
                  const only = group.envs.length === 1 ? group.envs[0] : null;
                  const { name, tags } = modelDisplayName(group.model);
                  const shownName = (active ?? group.envs[0]).name;
                  // "deepseek-flash · DeepSeek-Flash" says the same thing twice.
                  const isEcho = !!only && group.model.toLowerCase().startsWith(shownName.toLowerCase());
                  const isPanelOpen = panel?.model === group.model;
                  return (
                    <DropdownMenuItem
                      key={group.model}
                      data-current-env-group={isCurrent || undefined}
                      data-env-group-row={group.model}
                      aria-haspopup={only ? undefined : 'menu'}
                      aria-expanded={only ? undefined : isPanelOpen}
                      onFocus={(event) => {
                        moveGlow(event.currentTarget);
                        schedulePanel({ model: group.model, row: event.currentTarget });
                      }}
                      onBlur={(event) => {
                        // Keep the origin row lit while the pointer is in its panel.
                        const next = event.relatedTarget as HTMLElement | null;
                        if (!next?.closest('[data-env-panel]')) hideGlow();
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'ArrowRight') {
                          event.preventDefault();
                          enterPanel({ model: group.model, row: event.currentTarget });
                        } else if (event.key === 'ArrowUp' && group === groups[0] && canSearch) {
                          event.preventDefault();
                          event.stopPropagation();
                          inputRef.current?.focus();
                        }
                      }}
                      onSelect={(event) => {
                        if (only && !isLocked) {
                          onEnvChange(only.name);
                          return;
                        }
                        event.preventDefault();
                        enterPanel({ model: group.model, row: event.currentTarget as HTMLElement });
                      }}
                      className={cn(
                        'h-8 gap-1.5 px-2 text-[13px] leading-none text-foreground/90',
                        'hover:bg-transparent focus:bg-transparent',
                        isCurrent && 'bg-primary/[0.07] hover:bg-primary/[0.07] focus:bg-primary/[0.07]',
                        isLocked && 'opacity-70',
                      )}
                    >
                      <span className={cn('min-w-0 truncate leading-5', isCurrent && 'font-medium text-primary')}>
                        <Matched text={name} query={query} />
                      </span>
                      {tags.map((tag) => (
                        <span
                          key={tag}
                          className={cn(
                            'shrink-0 text-[10px] font-medium leading-5 tracking-wide',
                            isCurrent ? 'text-primary/60' : 'text-muted-foreground/60',
                          )}
                        >
                          {tag}
                        </span>
                      ))}
                      {isCurrent && (
                        <span aria-hidden className="ccem-mini-wave ml-0.5"><i /><i /><i /></span>
                      )}
                      {!isEcho && (
                        <span
                          className={cn(
                            'ml-auto flex max-w-[128px] shrink-0 pl-3 text-[11px] leading-5',
                            active ? 'text-primary/70' : 'text-muted-foreground/75',
                          )}
                        >
                          <span className="truncate"><Matched text={shownName} query={query} /></span>
                        {!only && (
                          <span className="shrink-0 pl-1.5 tabular-nums opacity-70">+{group.envs.length - 1}</span>
                        )}
                        </span>
                      )}
                    </DropdownMenuItem>
                  );
                })}
              </div>
            </div>
          ))}
          {groups.length === 0 && (
            <p className="px-2 py-8 text-center text-[12px] text-muted-foreground">
              {t('workspace.environmentSearchEmpty')}
            </p>
          )}
        </div>
      </ScrollArea>
      {panelGroup && (
        <div
          data-env-panel
          role="group"
          aria-label={panelGroup.model}
          onPointerEnter={clearPanelTimer}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') {
              event.preventDefault();
              event.stopPropagation();
              panel?.row.focus();
            }
          }}
          className={cn(
            'absolute left-[calc(100%+6px)] z-10 w-[248px] overflow-hidden rounded-xl p-1',
            // Phones have no room beside the menu: float over the list.
            'max-sm:left-3 max-sm:right-3 max-sm:w-auto',
            'frosted-panel glass-noise shadow-dialog',
            'animate-in fade-in-0 slide-in-from-left-1 duration-150',
            !panelBox && 'invisible',
          )}
          style={{
            // Inline: `.frosted-panel` declares position: relative.
            position: 'absolute',
            top: panelBox?.top ?? 0,
            height: panelBox?.height,
            // Slide/resize between groups only. The first placement must be
            // `none`, not unset: `.frosted-panel` transitions `all`, which
            // would animate `top` from 0 and flash in from the menu top.
            transition: panelWasOpenRef.current ? `top ${GLIDE}, height ${GLIDE}` : 'none',
          }}
        >
          <div ref={panelInnerRef}>
            <div key={panelGroup.model} className="animate-in fade-in-0 duration-200">
              <p className="truncate px-2 pb-1 pt-1 font-mono text-[10px] leading-4 text-muted-foreground/70">
                {panelGroup.model}
              </p>
              {panelGroup.envs.map((environment) => {
                const lineup = environmentModelLineup(environment, panelGroup.model);
                const isActive = environment.name === envName;
                return (
                  <DropdownMenuItem
                    key={environment.name}
                    disabled={isLocked}
                    onSelect={() => onEnvChange(environment.name)}
                    className={cn(
                      'h-auto gap-2 px-2 py-1.5 text-[12px]',
                      'hover:bg-foreground/[0.05] focus:bg-foreground/[0.05]',
                      isActive && 'bg-primary/[0.07] hover:bg-primary/[0.1] focus:bg-primary/[0.1]',
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className={cn('block truncate leading-4', isActive ? 'font-medium text-primary' : 'text-foreground/85')}>
                        {environment.name}
                      </span>
                      {lineup && (
                        <span className={cn('mt-0.5 block truncate text-[10px] leading-3', isActive ? 'text-primary/60' : 'text-muted-foreground/70')}>
                          {lineup}
                        </span>
                      )}
                    </span>
                    <span className="flex w-3.5 shrink-0 justify-center">
                      {isActive && <Check className="h-3.5 w-3.5 text-primary" />}
                    </span>
                  </DropdownMenuItem>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
