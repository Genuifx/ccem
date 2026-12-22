import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronRight, Lock, Search } from '@/lib/lucide-react';
import { ModelIcon } from '@/components/history/ModelIcon';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { ScrollArea } from '@/components/ui/scroll-area';
import { resolveEnvironmentIconHint } from '@/components/workspace/sessionTreeIcons';
import {
  environmentModelLineup,
  environmentOpusModelLabel,
  filterEnvironments,
  groupEnvironments,
} from '@/components/workspace/environmentGroups';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import type { Environment } from '@/store';

/** Below this many environments the list is faster to read than to search. */
const SEARCH_THRESHOLD = 8;
const GLIDE = '220ms cubic-bezier(0.22, 1, 0.36, 1)';
const EDGE_FADE = 18;

/** Emphasizes the parts of `text` that matched the search. */
function Matched({ text, query }: { text: string; query: string }) {
  const words = query.split(/\s+/).filter(Boolean)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (words.length === 0) return <>{text}</>;
  return (
    <>
      {text.split(new RegExp(`(${words.join('|')})`, 'gi')).map((part, index) => (
        index % 2 === 1
          ? <span key={index} className="font-semibold text-primary">{part}</span>
          : part
      ))}
    </>
  );
}

/**
 * Environment half of the composer menu: a searchable list of main models,
 * plus one shared side panel that slides to the hovered model and swaps its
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
      && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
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
        <label className="flex h-8 shrink-0 cursor-text items-center gap-2.5 px-3.5">
          <span className="flex w-5 shrink-0 justify-center text-muted-foreground/60">
            <Search className="h-3.5 w-3.5" />
          </span>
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
            className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-[12.5px] text-foreground caret-primary outline-none placeholder:text-muted-foreground/60"
          />
        </label>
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
          !edges.top && !edges.bottom && '[&_.ccem-scroll-area-thumb]:opacity-0',
        )}
        viewportClassName="min-h-0 flex-1"
        viewportRef={scrollRef}
        style={{
          minHeight: heldHeight,
          maskImage: `linear-gradient(to bottom, transparent, #000 ${edges.top ? EDGE_FADE : 0}px, #000 calc(100% - ${edges.bottom ? EDGE_FADE : 0}px), transparent)`,
        }}
        onScrollCapture={() => {
          measureEdges();
          // The anchored panel can't follow a scrolling row; drop it instead.
          if (panel) closePanel();
        }}
      >
        <div ref={listRef} className="relative px-1.5 pb-1.5">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-1.5 top-0 rounded-lg bg-foreground/[0.055]"
            style={{
              height: glow.height,
              opacity: glow.visible ? 1 : 0,
              transform: `translateY(${glow.top}px)`,
              transition: glow.glide ? `transform ${GLIDE}, opacity 120ms ease` : 'opacity 120ms ease',
            }}
          />
          {groups.map((group, index) => {
            const isCurrent = currentModel === group.model;
            const active = group.envs.find((environment) => environment.name === envName);
            const only = group.envs.length === 1 ? group.envs[0] : null;
            const shownName = (only ?? active)?.name;
            // "deepseek-flash · DeepSeek-Flash" says the same thing twice.
            const isEcho = !!shownName && group.model.toLowerCase().startsWith(shownName.toLowerCase());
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
                  } else if (event.key === 'ArrowUp' && index === 0 && canSearch) {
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
                  'h-8 gap-2.5 px-2 text-[12.5px] leading-none text-foreground/85',
                  'hover:bg-transparent focus:bg-transparent',
                  isCurrent && 'bg-primary/[0.07] hover:bg-primary/[0.07] focus:bg-primary/[0.07]',
                  group.startsFamily && 'mt-2',
                  isLocked && 'opacity-70',
                )}
              >
                <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                  <ModelIcon
                    model={resolveEnvironmentIconHint(active ?? group.envs[0])}
                    size={16}
                    className="shrink-0"
                    disableContrastBg
                  />
                </span>
                <span className={cn('min-w-0 flex-1 truncate leading-5', isCurrent && 'font-medium text-primary')}>
                  <Matched text={group.model} query={query} />
                </span>
                {shownName && !isEcho && (
                  <span
                    className={cn(
                      'max-w-[112px] shrink-0 truncate text-[11px] leading-5',
                      active ? 'text-primary/70' : 'text-muted-foreground/70',
                    )}
                  >
                    <Matched text={shownName} query={query} />
                  </span>
                )}
                {!only && (
                  <span className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-foreground/[0.06] px-1 text-[10px] font-medium tabular-nums text-muted-foreground">
                    {group.envs.length}
                  </span>
                )}
                <span className="flex w-3.5 shrink-0 justify-center">
                  {!only ? (
                    <ChevronRight
                      className={cn(
                        'h-3.5 w-3.5 transition-[transform,color] duration-200',
                        isPanelOpen ? 'translate-x-0.5 text-foreground/70' : 'text-muted-foreground/40',
                      )}
                    />
                  ) : active && <Check className="h-3.5 w-3.5 text-primary" />}
                </span>
              </DropdownMenuItem>
            );
          })}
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
              {panelGroup.envs.map((environment) => {
                const lineup = environmentModelLineup(environment);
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
