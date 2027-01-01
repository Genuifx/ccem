import { memo, useMemo, useState, useCallback, useRef, useEffect, useLayoutEffect } from 'react';
import { nestSessionsByParent } from './sessionLineage';
import type { DragEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { Archive, Check, Clock, Columns2, Copy, FolderOpen, FolderTree, Link, Pin, RefreshCw, RotateCcw, X, Plus, ShieldAlert } from '@/lib/lucide-react';
import { cn, formatCompactRelativeTime } from '@/lib/utils';
import { ccemMotion, clearMotionProps, gsap, shouldReduceMotion } from '@/lib/gsapMotion';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { getHistorySessionDisplay } from '@/components/history/historySession';
import { useLocale } from '@/locales';
import type { Environment } from '@/store';
import type { HistorySessionItem, SessionStickerId, SessionTaskStage } from '@/features/conversations/types';
import { SessionTreeItemIcon, resolveSessionClient } from './sessionTreeIcons';
import { WorkspaceSessionTitle } from './WorkspaceSessionTitle';
import { buildCcemSessionLinkForHistorySession } from './sessionLinks';
import type { WorkspaceSessionDecoration } from './useWorkspaceSessionDecorations';
import {
  SESSION_STICKERS,
  SESSION_TASK_STAGES,
  getSessionStickerDefinition,
  getSessionTaskStageDefinition,
} from './sessionAnnotations';
import {
  PinnedSessionsSection,
  PROJECT_TREE_PAGE_SIZE,
  ProjectTreeContent,
  RECENT_BUCKET_PAGE_SIZE,
} from './ProjectTreeSections';
import {
  buildProjectNodes,
  buildProjectPrioritySessionKeys,
  bucketRecentSessions,
  computeDefaultExpandedProjects,
  isBackgroundSidebarGroup,
  reconcileProjectOrder,
  selectVisibleProjectSessions,
  shouldAutoCollapseOlderBucket,
  sortProjectNodesByOrder,
  stabilizeProjectNodeSessions,
  type ProjectNode,
  type RecentSessionBucketId,
  type SidebarGroupId,
} from './workspaceProjectTreeModel';
import {
  SIDEBAR_GROUP_LABEL_KEYS,
  canPromoteSessionOrigin,
  describeSessionOrigin,
  describeSessionOriginInNode,
  findProjectClassificationOverrideKey,
  groupSidebarSessions,
  partitionRecentSessions,
  resolveProjectPathOrigin,
  resolveProjectPathOrigins,
  resolveSessionOrigin,
  updateProjectClassificationOverride,
  type ProjectClassificationOverride,
  type SessionOrigin,
} from './workspaceSidebarGrouping';
import { selectBulkArchiveCandidates } from './sessionArchive';
import { ProjectSelectionBar, useProjectSelection } from './projectSelection';
import { WorkspaceArchivedSessions } from './WorkspaceArchivedSessions';

interface ProjectTreeProps {
  sessions: HistorySessionItem[];
  /** Fixed entry rendered under the toolbar, above pinned conversations (the lead). */
  headerEntry?: ReactNode;
  /** Working directory currently open in the main workspace view. */
  focusedProjectPath?: string | null;
  precomputedProjectNodes?: ProjectNode[];
  environmentByName?: Record<string, Environment>;
  decorationsBySessionKey?: Record<string, WorkspaceSessionDecoration>;
  canonicalKeyBySessionKey?: Readonly<Record<string, string | undefined>>;
  activeSessionKeys?: ReadonlySet<string>;
  /** child session key -> parent session key (model-proposed child sessions). */
  parentKeyBySessionKey?: ReadonlyMap<string, string>;
  /** Extra element at the end of a session's row, e.g. its team's progress. */
  renderSessionBadge?: (sessionKey: string) => ReactNode;
  isLoading: boolean;
  isRefreshing?: boolean;
  selectedKey: string | null;
  onSelect: (session: HistorySessionItem) => void;
  /** Session keys shown together in the workspace split view. */
  splitSessionKeys?: ReadonlySet<string>;
  /** Cmd/Ctrl+click: add the session to, or remove it from, the split view. */
  onToggleSplit?: (session: HistorySessionItem) => void;
  onRefresh: () => void;
  /** Save a title override. Returns a promise so callers can await it. */
  onSaveTitle?: (session: HistorySessionItem, title: string) => Promise<void>;
  onSaveAnnotation?: (
    session: HistorySessionItem,
    annotation: {
      stage?: SessionTaskStage;
      sticker?: SessionStickerId;
      label?: string;
    }
  ) => Promise<void>;
  onSessionsChanged?: () => Promise<void>;
  onArchiveSessions?: (sessions: HistorySessionItem[]) => Promise<void>;
  onLoadArchivedSessions?: () => Promise<HistorySessionItem[]>;
  onUnarchiveSession?: (session: HistorySessionItem) => Promise<void>;
  onOpenArchivedSession?: (session: HistorySessionItem) => void;
  onCreateForProject?: (projectPath: string) => void;
  onNewSession?: () => void;
  width?: number;
  collapsed?: boolean;
  onResizeStart?: (event: ReactPointerEvent<HTMLDivElement>) => void;
}

function toKey(session: Pick<HistorySessionItem, 'id' | 'source' | 'codexIsolated'>): string {
  return `${session.source}:${session.source === 'codex' && session.codexIsolated ? 'isolated:' : ''}${session.id}`;
}

const MAX_LABEL_LENGTH = 24;
const PINNED_SESSION_KEYS_STORAGE_KEY = 'ccem-workspace-pinned-sessions';
const PROJECT_ORDER_STORAGE_KEY = 'ccem-workspace-project-order';
const PROJECT_CLASSIFICATION_STORAGE_KEY = 'ccem-workspace-project-classification';
const SORT_MODE_STORAGE_KEY = 'ccem-workspace-project-tree-sort';
const EMPTY_CANONICAL_KEY_MAP: Readonly<Record<string, string | undefined>> = {};
const EMPTY_SESSION_KEY_SET: ReadonlySet<string> = new Set();

export type ProjectTreeSortMode = 'project' | 'recent';

function readSortMode(): ProjectTreeSortMode {
  try {
    return localStorage.getItem(SORT_MODE_STORAGE_KEY) === 'recent' ? 'recent' : 'project';
  } catch {
    return 'project';
  }
}

function readPinnedSessionKeys(): string[] {
  try {
    const rawValue = localStorage.getItem(PINNED_SESSION_KEYS_STORAGE_KEY);
    if (!rawValue) {
      return [];
    }

    const parsed = JSON.parse(rawValue);
    if (!Array.isArray(parsed)) {
      return [];
    }

    const seen = new Set<string>();
    const keys: string[] = [];
    for (const value of parsed) {
      if (typeof value !== 'string' || seen.has(value)) {
        continue;
      }
      seen.add(value);
      keys.push(value);
    }
    return keys;
  } catch {
    return [];
  }
}

function readStringArrayStorage(key: string): string[] {
  try {
    const rawValue = localStorage.getItem(key);
    if (!rawValue) {
      return [];
    }
    const parsed = JSON.parse(rawValue);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const seen = new Set<string>();
    const values: string[] = [];
    for (const value of parsed) {
      if (typeof value !== 'string' || seen.has(value)) {
        continue;
      }
      seen.add(value);
      values.push(value);
    }
    return values;
  } catch {
    return [];
  }
}

function readProjectOrder(): string[] {
  return readStringArrayStorage(PROJECT_ORDER_STORAGE_KEY);
}

function readProjectClassificationOverrides(): Record<string, ProjectClassificationOverride> {
  try {
    const rawValue = localStorage.getItem(PROJECT_CLASSIFICATION_STORAGE_KEY);
    if (!rawValue) {
      return {};
    }
    const parsed = JSON.parse(rawValue);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }

    const result: Record<string, ProjectClassificationOverride> = {};
    for (const [project, bucket] of Object.entries(parsed)) {
      if (typeof project !== 'string') {
        continue;
      }
      if (bucket === 'main' || bucket === 'temporary') {
        result[project] = bucket;
      }
    }
    return result;
  } catch {
    return {};
  }
}

function hasSessionAnnotation(session: HistorySessionItem) {
  return !!(session.taskStage || session.taskSticker || session.taskLabel?.trim());
}

function SessionStickerPreview({
  sticker,
  className,
  size = 'md',
}: {
  sticker?: SessionStickerId;
  className?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
}) {
  const definition = getSessionStickerDefinition(sticker);
  if (!definition) {
    return null;
  }

  const sizeClasses = {
    xs: { frame: 'h-3.5 w-3.5', image: 'h-3.5 w-3.5' },
    sm: { frame: 'h-[18px] w-[18px]', image: 'h-[18px] w-[18px]' },
    md: { frame: 'h-5 w-5', image: 'h-5 w-5' },
    lg: { frame: 'h-12 w-12', image: 'h-12 w-12' },
  };
  const previewSize = sizeClasses[size];

  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center',
        previewSize.frame,
        className
      )}
      aria-hidden="true"
    >
      <img
        src={definition.imageUrl}
        alt=""
        draggable={false}
        className={cn(previewSize.image, 'object-contain drop-shadow-sm')}
      />
    </span>
  );
}

// Radix mounts the portal on demand. Defer building its JSX as well, so
// closed rows don't allocate every sticker, action and callback on each render.
function RowOverlayContents({ children }: { children: () => ReactNode }) {
  return children();
}

const SessionAnnotationPopover = memo(function SessionAnnotationPopover({
  session,
  t,
  onSaveAnnotation,
  variant = 'badge',
}: {
  session: HistorySessionItem;
  t: (key: string) => string;
  onSaveAnnotation?: ProjectTreeProps['onSaveAnnotation'];
  variant?: 'badge' | 'inline';
}) {
  const [open, setOpen] = useState(false);
  const [draftStage, setDraftStage] = useState<SessionTaskStage | undefined>(session.taskStage);
  const [draftSticker, setDraftSticker] = useState<SessionStickerId | undefined>(session.taskSticker);
  const [draftLabel, setDraftLabel] = useState(session.taskLabel ?? '');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!open) {
      return;
    }
    setDraftStage(session.taskStage);
    setDraftSticker(session.taskSticker);
    setDraftLabel(session.taskLabel ?? '');
  }, [open, session.taskLabel, session.taskStage, session.taskSticker]);

  const save = useCallback(async () => {
    if (!onSaveAnnotation) {
      return;
    }
    setIsSaving(true);
    try {
      await onSaveAnnotation(session, {
        stage: draftStage,
        sticker: draftSticker,
        label: draftLabel.trim() || undefined,
      });
      setOpen(false);
    } catch (error) {
      console.error('Failed to save session annotation:', error);
    } finally {
      setIsSaving(false);
    }
  }, [draftLabel, draftStage, draftSticker, onSaveAnnotation, session]);

  const clear = useCallback(async () => {
    if (!onSaveAnnotation) {
      return;
    }
    setIsSaving(true);
    try {
      await onSaveAnnotation(session, {});
      setOpen(false);
    } catch (error) {
      console.error('Failed to clear session annotation:', error);
    } finally {
      setIsSaving(false);
    }
  }, [onSaveAnnotation, session]);

  if (!onSaveAnnotation) {
    return null;
  }

  const triggerSticker = session.taskSticker ?? 'confused';
  const stageDefinition = getSessionTaskStageDefinition(session.taskStage);
  const shouldShowAnnotationPeek = variant === 'inline' && !!(stageDefinition || session.taskLabel?.trim());
  const annotationPeekParts = [
    stageDefinition ? t(stageDefinition.labelKey) : null,
    session.taskLabel?.trim() || null,
  ].filter(Boolean);

  const triggerButton = (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
      }}
      aria-label={t('workspace.annotationOpen')}
      title={t('workspace.annotationOpen')}
      className={cn(
        variant === 'inline'
          ? cn(
              'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md',
              'transition-transform duration-150 hover:scale-105'
            )
          : cn(
              'absolute -bottom-0.5 -right-0.5 z-10 inline-flex h-3.5 w-3.5 items-center justify-center rounded-[5px]',
              'bg-surface-raised/95 shadow-sm ring-1 ring-border/70 transition-opacity duration-150',
              'hover:ring-primary/35',
              session.taskSticker
                ? 'opacity-100'
                : 'pointer-events-none opacity-0 focus:pointer-events-auto focus:opacity-100 group-hover/session:pointer-events-auto group-hover/session:opacity-100 data-[state=open]:pointer-events-auto data-[state=open]:opacity-100'
            )
      )}
    >
      <SessionStickerPreview
        sticker={triggerSticker}
        size={variant === 'inline' ? 'md' : 'xs'}
        className={cn(!session.taskSticker && 'opacity-50')}
      />
    </button>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {shouldShowAnnotationPeek ? (
        <span className="group/annotation relative inline-flex h-5 w-5 shrink-0 items-center justify-center">
          <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
          <span
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute left-full top-1/2 z-50 ml-2 hidden max-w-[240px] -translate-y-1/2',
              'whitespace-nowrap rounded-lg border border-border/60 bg-popover/98 px-2.5 py-1.5 text-left shadow-xl backdrop-blur-xl',
              'group-hover/annotation:block group-focus-within/annotation:block'
            )}
          >
            <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium leading-none text-foreground">
              <span className="min-w-0 truncate">{annotationPeekParts.join(' · ')}</span>
            </span>
          </span>
        </span>
      ) : (
        <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
      )}
      <PopoverContent
        align="start"
        side="right"
        sideOffset={8}
        className="frosted-panel glass-noise w-[320px] rounded-xl p-3 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <RowOverlayContents>{() => (<>
          {/* Header — compact, click outside dismisses */}
          <p className="mb-2.5 text-[12px] font-semibold tracking-tight text-foreground">
            {t('workspace.annotationTitle')}
          </p>

          {/* Stage pills — tight inline row */}
          <div className="mb-3 flex flex-wrap gap-1.5">
            {SESSION_TASK_STAGES.map((stage) => {
              const selected = draftStage === stage.id;
              return (
                <button
                  key={stage.id}
                  type="button"
                  onClick={() => setDraftStage(selected ? undefined : stage.id)}
                  className={cn(
                    'inline-flex h-[22px] items-center rounded-md px-2 text-[10px] font-medium',
                    'transition-all duration-[var(--duration-fast,150ms)]',
                    selected
                      ? cn(stage.className, 'shadow-sm')
                      : 'bg-muted/25 text-muted-foreground hover:bg-muted/50 hover:text-foreground'
                  )}
                >
                  {t(stage.labelKey)}
                </button>
              );
            })}
          </div>

          {/* Sticker grid — compact 4-col, tactile hover */}
          <div className="mb-3 grid grid-cols-4 gap-1.5">
            {SESSION_STICKERS.filter((sticker) => sticker.id !== 'archived').map((sticker) => {
              const selected = draftSticker === sticker.id;
              return (
                <button
                  key={sticker.id}
                  type="button"
                  onClick={() => setDraftSticker(selected ? undefined : sticker.id)}
                  aria-label={t(sticker.labelKey)}
                  title={t(sticker.labelKey)}
                  className={cn(
                    'group/sticker relative inline-flex h-[52px] items-center justify-center rounded-lg',
                    'transition-all duration-[var(--duration-fast,150ms)]',
                    selected
                      ? 'bg-primary/10 shadow-[inset_0_0_0_1.5px_hsl(var(--primary)/0.3)]'
                      : 'hover:bg-muted/30 hover:-translate-y-0.5 hover:shadow-md active:translate-y-0 active:shadow-none'
                  )}
                >
                  <SessionStickerPreview
                    sticker={sticker.id}
                    size="lg"
                    className={cn(
                      'transition-transform duration-[var(--duration-fast,150ms)]',
                      '!h-9 !w-9',
                      !selected && 'group-hover/sticker:scale-110'
                    )}
                  />
                  {selected && (
                    <span className="absolute -top-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm">
                      <Check className="h-2 w-2" strokeWidth={3} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Label input — inline, no section header */}
          <div className="relative mb-3">
            <input
              value={draftLabel}
              onChange={(event) => setDraftLabel(event.target.value.slice(0, MAX_LABEL_LENGTH))}
              placeholder={t('workspace.annotationLabelPlaceholder')}
              className={cn(
                'h-8 w-full rounded-lg border border-border/50 bg-surface-sunken/50 px-2.5 text-[12px] text-foreground outline-none',
                'transition-all duration-[var(--duration-fast,150ms)]',
                'placeholder:text-muted-foreground/50',
                'focus:border-primary/40 focus:ring-1 focus:ring-primary/15'
              )}
            />
            <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[9px] tabular-nums text-muted-foreground/40">
              {draftLabel.length}/{MAX_LABEL_LENGTH}
            </span>
          </div>

          {/* Footer — tight action row */}
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={clear}
              disabled={isSaving || !hasSessionAnnotation(session)}
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-muted-foreground',
                'transition-colors duration-[var(--duration-fast,150ms)]',
                'hover:bg-muted/40 hover:text-foreground',
                'disabled:pointer-events-none disabled:opacity-30'
              )}
            >
              <X className="h-3 w-3" />
              {t('workspace.annotationClear')}
            </button>
            <button
              type="button"
              onClick={save}
              disabled={isSaving}
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-md bg-primary px-3 text-[11px] font-medium text-primary-foreground',
                'transition-all duration-[var(--duration-fast,150ms)]',
                'hover:bg-primary/90 active:scale-[0.96]',
                'disabled:pointer-events-none disabled:opacity-50'
              )}
            >
              <Check className="h-3 w-3" />
              {isSaving ? t('workspace.annotationSaving') : t('workspace.annotationSave')}
            </button>
          </div>
        </>)}</RowOverlayContents>
      </PopoverContent>
    </Popover>
  );
});

const EMPTY_PARENT_KEY_MAP: ReadonlyMap<string, string> = new Map();

export const ProjectTree = memo(function ProjectTree({
  sessions,
  headerEntry,
  focusedProjectPath,
  precomputedProjectNodes,
  environmentByName = {},
  decorationsBySessionKey = {},
  canonicalKeyBySessionKey = EMPTY_CANONICAL_KEY_MAP,
  activeSessionKeys = EMPTY_SESSION_KEY_SET,
  parentKeyBySessionKey = EMPTY_PARENT_KEY_MAP,
  renderSessionBadge,
  isLoading,
  isRefreshing = false,
  selectedKey,
  onSelect,
  splitSessionKeys = EMPTY_SESSION_KEY_SET,
  onToggleSplit,
  onRefresh,
  onSaveTitle,
  onSaveAnnotation,
  onSessionsChanged,
  onArchiveSessions,
  onLoadArchivedSessions,
  onUnarchiveSession,
  onOpenArchivedSession,
  onCreateForProject,
  onNewSession,
  width,
  collapsed = false,
  onResizeStart,
}: ProjectTreeProps) {
  const { t } = useLocale();
  const formatRelativeTime = (timestamp: number) => formatCompactRelativeTime(timestamp, t);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const [pinnedSessionKeys, setPinnedSessionKeys] = useState(readPinnedSessionKeys);
  const [projectOrder, setProjectOrder] = useState(readProjectOrder);
  const [projectClassificationOverrides, setProjectClassificationOverrides] = useState(
    readProjectClassificationOverrides
  );
  const [sortMode, setSortMode] = useState<ProjectTreeSortMode>(readSortMode);

  const processingKeysRef = useRef<Set<string>>(new Set());
  const treeMotionRef = useRef<HTMLDivElement>(null);
  const sessionElementRef = useRef<Map<string, HTMLElement>>(new Map());
  const previousTreeRectsRef = useRef<Map<string, DOMRect>>(new Map());
  const stableProjectNodesRef = useRef<ProjectNode[]>([]);
  const lastRevealedSelectedKeyRef = useRef<string | null>(null);
  const [freshDotKeys, setFreshDotKeys] = useState<Set<string>>(new Set());

  const canonicalizeSessionKey = useMemo(() => {
    if (Object.keys(canonicalKeyBySessionKey).length === 0) {
      return (key: string) => key;
    }
    return (key: string) => canonicalKeyBySessionKey[key] ?? key;
  }, [canonicalKeyBySessionKey]);
  const canonicalSelectedKey = selectedKey ? canonicalizeSessionKey(selectedKey) : null;
  const canonicalSplitKeys = useMemo(
    () => new Set(Array.from(splitSessionKeys, canonicalizeSessionKey)),
    [canonicalizeSessionKey, splitSessionKeys],
  );

  useEffect(() => {
    setPinnedSessionKeys((previous) => {
      const seen = new Set<string>();
      const next: string[] = [];
      let changed = false;
      for (const key of previous) {
        const canonicalKey = canonicalizeSessionKey(key);
        changed ||= canonicalKey !== key || seen.has(canonicalKey);
        if (seen.has(canonicalKey)) {
          continue;
        }
        seen.add(canonicalKey);
        next.push(canonicalKey);
      }
      return changed ? next : previous;
    });
    setEditingKey((previous) => previous ? canonicalizeSessionKey(previous) : previous);
    setFreshDotKeys((previous) => {
      const next = new Set(Array.from(previous, canonicalizeSessionKey));
      return next.size === previous.size
        && [...next].every((key) => previous.has(key))
        ? previous
        : next;
    });

    const migratedProcessingKeys = new Set<string>();
    for (const key of processingKeysRef.current) {
      migratedProcessingKeys.add(canonicalizeSessionKey(key));
    }
    processingKeysRef.current = migratedProcessingKeys;
  }, [canonicalizeSessionKey]);

  useEffect(() => {
    localStorage.setItem(PINNED_SESSION_KEYS_STORAGE_KEY, JSON.stringify(pinnedSessionKeys));
  }, [pinnedSessionKeys]);

  useEffect(() => {
    localStorage.setItem(PROJECT_ORDER_STORAGE_KEY, JSON.stringify(projectOrder));
  }, [projectOrder]);

  useEffect(() => {
    localStorage.setItem(
      PROJECT_CLASSIFICATION_STORAGE_KEY,
      JSON.stringify(projectClassificationOverrides)
    );
  }, [projectClassificationOverrides]);

  useEffect(() => {
    localStorage.setItem(SORT_MODE_STORAGE_KEY, sortMode);
  }, [sortMode]);

  const toggleSortMode = useCallback(() => {
    setSortMode((previous) => (previous === 'project' ? 'recent' : 'project'));
  }, []);

  // Track which sessions just finished processing
  useEffect(() => {
    setFreshDotKeys((prev) => {
      let next: Set<string> | null = null;
      for (const session of sessions) {
        const rawKey = toKey(session);
        const key = canonicalizeSessionKey(rawKey);
        const decoration = decorationsBySessionKey[rawKey];
        if (decoration?.visualState === 'processing') {
          processingKeysRef.current.add(key);
        } else if (processingKeysRef.current.has(key)) {
          processingKeysRef.current.delete(key);
          if (!prev.has(key)) {
            next ??= new Set(prev);
            next.add(key);
          }
        }
      }
      return next ?? prev;
    });
  }, [canonicalizeSessionKey, sessions, decorationsBySessionKey]);

  // Dismiss fresh dot when user selects (reads) the session
  useEffect(() => {
    if (selectedKey) {
      setFreshDotKeys((prev) => {
        const canonicalKey = canonicalizeSessionKey(selectedKey);
        if (!prev.has(canonicalKey)) return prev;
        const next = new Set(prev);
        next.delete(canonicalKey);
        return next;
      });
    }
  }, [canonicalizeSessionKey, selectedKey]);

  const saveEdit = useCallback(async (session: HistorySessionItem, newTitle: string) => {
    try {
      if (onSaveTitle) {
        await onSaveTitle(session, newTitle.trim());
      }
      await onSessionsChanged?.();
    } catch (err) {
      console.error('Failed to save title:', err);
    }
  }, [onSaveTitle, onSessionsChanged]);

  const [expandedProjects, setExpandedProjects] = useState<Set<string> | null>(null);
  const [projectVisibleCount, setProjectVisibleCount] = useState<Record<string, number>>({});
  const [recentBucketVisibleCount, setRecentBucketVisibleCount] = useState<Record<string, number>>({});
  const [collapsedRecentBuckets, setCollapsedRecentBuckets] = useState<
    Partial<Record<RecentSessionBucketId, boolean>>
  >({});
  const [userBackgroundExpanded, setUserBackgroundExpanded] = useState<boolean | null>(null);

  const pinnedSessionKeySet = useMemo(
    () => new Set(pinnedSessionKeys.map(canonicalizeSessionKey)),
    [canonicalizeSessionKey, pinnedSessionKeys]
  );

  const sessionByKey = useMemo(() => {
    const map = new Map<string, HistorySessionItem>();
    for (const session of sessions) {
      map.set(canonicalizeSessionKey(toKey(session)), session);
    }
    return map;
  }, [canonicalizeSessionKey, sessions]);

  const pinnedSessions = useMemo(
    () => pinnedSessionKeys
      .map((key) => sessionByKey.get(canonicalizeSessionKey(key)))
      .filter((session): session is HistorySessionItem => !!session),
    [canonicalizeSessionKey, pinnedSessionKeys, sessionByKey]
  );

  const unpinnedSessions = useMemo(
    () => sessions.filter((session) => !pinnedSessionKeySet.has(canonicalizeSessionKey(toKey(session)))),
    [canonicalizeSessionKey, pinnedSessionKeySet, sessions]
  );

  // Flat time-sorted list for the "recent" sort mode. Deduped by canonical
  // session key (later entries win, mirroring sessionByKey resolution) while
  // keeping first-seen position, which is the newest-timestamp order.
  const recentSessions = useMemo(() => {
    const byKey = new Map<string, HistorySessionItem>();
    for (const session of [...unpinnedSessions].sort((left, right) => right.timestamp - left.timestamp)) {
      byKey.set(canonicalizeSessionKey(toKey(session)), session);
    }
    return Array.from(byKey.values());
  }, [canonicalizeSessionKey, unpinnedSessions]);

  const togglePinnedSession = useCallback((session: HistorySessionItem) => {
    const key = canonicalizeSessionKey(toKey(session));
    setPinnedSessionKeys((previous) => {
      if (previous.includes(key)) {
        return previous.filter((pinnedKey) => pinnedKey !== key);
      }
      return [key, ...previous.filter((pinnedKey) => pinnedKey !== key)];
    });
  }, [canonicalizeSessionKey]);

  const isSessionActive = useCallback((session: HistorySessionItem) => {
    const rawKey = toKey(session);
    return activeSessionKeys.has(rawKey) || activeSessionKeys.has(canonicalizeSessionKey(rawKey));
  }, [activeSessionKeys, canonicalizeSessionKey]);

  // Archiving drops the pin so a resurfaced session returns to its project.
  const archiveSessions = useCallback((targets: HistorySessionItem[]) => {
    if (!onArchiveSessions || targets.length === 0) return;
    const keys = new Set(targets.map((session) => canonicalizeSessionKey(toKey(session))));
    setPinnedSessionKeys((previous) => (
      previous.some((key) => keys.has(canonicalizeSessionKey(key)))
        ? previous.filter((key) => !keys.has(canonicalizeSessionKey(key)))
        : previous
    ));
    void onArchiveSessions(targets);
  }, [canonicalizeSessionKey, onArchiveSessions]);

  const copyText = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch (error) {
      console.error('Failed to copy workspace session value:', error);
    }
  }, []);

  // Drag-to-reorder state for pinned sessions
  const dragSourceKeyRef = useRef<string | null>(null);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const [dropPosition, setDropPosition] = useState<'before' | 'after'>('before');

  const clearDragState = useCallback(() => {
    dragSourceKeyRef.current = null;
    setDraggingKey(null);
    setDropTargetKey(null);
    setDropPosition('before');
  }, []);

  const handlePinnedDragStart = useCallback(
    (event: DragEvent<HTMLDivElement>, session: HistorySessionItem) => {
      const key = canonicalizeSessionKey(toKey(session));
      dragSourceKeyRef.current = key;
      setDraggingKey(key);
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', key);
    },
    [canonicalizeSessionKey]
  );

  const handlePinnedDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>, session: HistorySessionItem) => {
      if (!dragSourceKeyRef.current) return;
      const key = canonicalizeSessionKey(toKey(session));
      if (key === dragSourceKeyRef.current) {
        if (dropTargetKey) setDropTargetKey(null);
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const rect = event.currentTarget.getBoundingClientRect();
      const isTopHalf = event.clientY < rect.top + rect.height / 2;
      setDropTargetKey(key);
      setDropPosition(isTopHalf ? 'before' : 'after');
    },
    [canonicalizeSessionKey, dropTargetKey]
  );

  const handlePinnedDrop = useCallback(
    (event: DragEvent<HTMLDivElement>, session: HistorySessionItem) => {
      event.preventDefault();
      const sourceKey = dragSourceKeyRef.current;
      const targetKey = canonicalizeSessionKey(toKey(session));
      if (!sourceKey || sourceKey === targetKey) {
        clearDragState();
        return;
      }
      setPinnedSessionKeys((prev) => {
        const without = prev.filter((k) => k !== sourceKey);
        const targetIndex = without.indexOf(targetKey);
        if (targetIndex === -1) return prev;
        const insertAt = dropPosition === 'before' ? targetIndex : targetIndex + 1;
        const next = [...without];
        next.splice(insertAt, 0, sourceKey);
        return next;
      });
      clearDragState();
    },
    [canonicalizeSessionKey, clearDragState, dropPosition]
  );

  const activitySortedProjectNodes = useMemo(() => {
    if (precomputedProjectNodes?.length) {
      const nodesByProject = new Map<string, ProjectNode>();
      const seenSessionKeys = new Set<string>();

      for (const node of precomputedProjectNodes) {
        const unpinnedNodeSessions = node.sessions
          .map((session) => sessionByKey.get(canonicalizeSessionKey(toKey(session))) ?? session)
          .filter((session) => {
            const key = canonicalizeSessionKey(toKey(session));
            if (pinnedSessionKeySet.has(key) || seenSessionKeys.has(key)) {
              return false;
            }
            seenSessionKeys.add(key);
            return true;
          });

        if (unpinnedNodeSessions.length === 0) {
          continue;
        }

        nodesByProject.set(node.project, {
          ...node,
          sessions: unpinnedNodeSessions,
          latestTimestamp: unpinnedNodeSessions.reduce(
            (latest, session) => Math.max(latest, session.timestamp),
            0
          ),
        });
      }

      for (const session of unpinnedSessions) {
        const key = canonicalizeSessionKey(toKey(session));
        if (seenSessionKeys.has(key)) {
          continue;
        }

        let node = nodesByProject.get(session.project);
        if (!node) {
          node = {
            project: session.project,
            projectName: session.projectName,
            sessions: [],
            latestTimestamp: 0,
          };
          nodesByProject.set(session.project, node);
        }
        node.sessions.push(session);
        if (session.timestamp > node.latestTimestamp) {
          node.latestTimestamp = session.timestamp;
        }
      }

      const nodes = Array.from(nodesByProject.values());
      nodes.sort((a, b) => b.latestTimestamp - a.latestTimestamp);
      for (const node of nodes) {
        node.sessions.sort((a, b) => b.timestamp - a.timestamp);
      }
      return nodes;
    }

    return buildProjectNodes(unpinnedSessions);
  }, [canonicalizeSessionKey, pinnedSessionKeySet, precomputedProjectNodes, sessionByKey, unpinnedSessions]);

  // Classification sees every known directory: a shared worktree finds its
  // repository through the main checkout, a tool folder through its project.
  // The joined key keeps the list identity stable across unrelated updates.
  const sessionProjectPathsRef = useRef<{ key: string; paths: string[] }>({ key: '', paths: [] });
  const sessionProjectPaths = useMemo(() => {
    const unique = new Set<string>();
    for (const session of sessions) {
      unique.add(session.project);
    }
    for (const node of precomputedProjectNodes ?? []) {
      for (const session of node.sessions) {
        unique.add(session.project);
      }
    }
    const paths = Array.from(unique).sort();
    const key = paths.join('\u0000');
    if (key !== sessionProjectPathsRef.current.key) {
      sessionProjectPathsRef.current = { key, paths };
    }
    return sessionProjectPathsRef.current.paths;
  }, [precomputedProjectNodes, sessions]);

  const pathOrigins = useMemo(
    () => resolveProjectPathOrigins(sessionProjectPaths, projectClassificationOverrides),
    [projectClassificationOverrides, sessionProjectPaths]
  );

  const originOfSession = useMemo(() => {
    const cache = new Map<string, SessionOrigin>();
    return (session: HistorySessionItem): SessionOrigin => {
      const cacheKey = `${session.launchMode ?? ''}\u0000${session.project}`;
      const cached = cache.get(cacheKey);
      if (cached) {
        return cached;
      }
      const pathOrigin = pathOrigins.get(session.project)
        ?? resolveProjectPathOrigin(session.project, projectClassificationOverrides);
      const origin = resolveSessionOrigin(session, pathOrigin);
      cache.set(cacheKey, origin);
      return origin;
    };
  }, [pathOrigins, projectClassificationOverrides]);

  const groupLabel = useCallback(
    (groupId: SidebarGroupId) => t(SIDEBAR_GROUP_LABEL_KEYS[groupId]),
    [t]
  );

  const sidebarNodes = useMemo(
    () => groupSidebarSessions(
      activitySortedProjectNodes.flatMap((node) => node.sessions),
      originOfSession,
    ),
    [activitySortedProjectNodes, originOfSession]
  );

  const activityProjectOrder = useMemo(
    () => sidebarNodes.filter((node) => node.kind !== 'group').map((node) => node.project),
    [sidebarNodes]
  );

  const stableSidebarNodes = useMemo(() => {
    const stableNodes = stabilizeProjectNodeSessions(
      stableProjectNodesRef.current,
      sidebarNodes,
      { canonicalKeyBySessionKey },
    );
    stableProjectNodesRef.current = stableNodes;
    return stableNodes;
  }, [canonicalKeyBySessionKey, sidebarNodes]);

  const activityProjectOrderKey = activityProjectOrder.join('\u0000');

  useEffect(() => {
    setProjectOrder((previous) => {
      const next = reconcileProjectOrder(previous, activityProjectOrder);
      if (next.length === previous.length && next.every((project, index) => project === previous[index])) {
        return previous;
      }
      return next;
    });
  }, [activityProjectOrder, activityProjectOrderKey]);

  const projectNodes = useMemo(
    () => sortProjectNodesByOrder(
      stableSidebarNodes.filter((node) => node.kind !== 'group'),
      projectOrder,
    ),
    [projectOrder, stableSidebarNodes]
  );

  const projectSelection = useProjectSelection(projectNodes);
  const clearProjectSelection = projectSelection.clear;

  // Fixed groups always follow the projects in their canonical order.
  const groupNodes = useMemo(
    () => stableSidebarNodes.filter((node) => node.kind === 'group'),
    [stableSidebarNodes]
  );

  const activityPrioritySessionKeys = useMemo(
    () => buildProjectPrioritySessionKeys(
      activeSessionKeys,
      decorationsBySessionKey,
      canonicalKeyBySessionKey,
    ),
    [activeSessionKeys, canonicalKeyBySessionKey, decorationsBySessionKey]
  );

  const organizeSidebar = useCallback(() => {
    setProjectOrder(activityProjectOrder);
  }, [activityProjectOrder]);

  const setProjectClassification = useCallback((
    path: string,
    value: ProjectClassificationOverride | null,
  ) => {
    setProjectClassificationOverrides((previous) => (
      updateProjectClassificationOverride(previous, path, value)
    ));
  }, []);

  const projectActions = useMemo(() => ({
    onMarkTemporary: (project: string) => setProjectClassification(project, 'temporary'),
    onResetProjectClassification: (overrideKey: string) => setProjectClassification(overrideKey, null),
    onOrganizeSidebar: organizeSidebar,
    getArchiveCandidates: onArchiveSessions
      ? (sessions: HistorySessionItem[]) => selectBulkArchiveCandidates(
        sessions,
        (session) => isSessionActive(session)
          || pinnedSessionKeySet.has(canonicalizeSessionKey(toKey(session))),
      )
      : undefined,
    onArchiveSessions: archiveSessions,
  }), [
    archiveSessions,
    canonicalizeSessionKey,
    isSessionActive,
    onArchiveSessions,
    organizeSidebar,
    pinnedSessionKeySet,
    setProjectClassification,
  ]);

  const getProjectOverrideKey = useCallback(
    (project: string) => findProjectClassificationOverrideKey(projectClassificationOverrides, project),
    [projectClassificationOverrides]
  );

  const recentSessionKeyOf = useCallback(
    (session: HistorySessionItem) => canonicalizeSessionKey(toKey(session)),
    [canonicalizeSessionKey]
  );

  // Finished automated runs leave the timeline for their groups below it;
  // running ones stay on top with everything else that is active.
  const recentPartition = useMemo(
    () => partitionRecentSessions(
      recentSessions,
      originOfSession,
      activityPrioritySessionKeys,
      recentSessionKeyOf,
    ),
    [activityPrioritySessionKeys, originOfSession, recentSessionKeyOf, recentSessions]
  );

  const recentGroupNodes = useMemo(
    () => groupSidebarSessions(recentPartition.automated, originOfSession),
    [originOfSession, recentPartition]
  );

  const treeNodes = useMemo(
    () => (sortMode === 'recent' ? recentGroupNodes : [...projectNodes, ...groupNodes]),
    [groupNodes, projectNodes, recentGroupNodes, sortMode]
  );

  const activeProjectSet = useMemo(() => {
    const projects = new Set<string>();
    for (const node of treeNodes) {
      if (node.sessions.some((session) => (
        activityPrioritySessionKeys.has(canonicalizeSessionKey(toKey(session)))
      ))) {
        projects.add(node.project);
      }
    }
    return projects;
  }, [activityPrioritySessionKeys, canonicalizeSessionKey, treeNodes]);

  const selectedProject = useMemo(() => {
    if (!canonicalSelectedKey) {
      return null;
    }
    return treeNodes.find((node) => node.sessions.some((session) => (
      canonicalizeSessionKey(toKey(session)) === canonicalSelectedKey
    )))?.project ?? null;
  }, [canonicalSelectedKey, canonicalizeSessionKey, treeNodes]);

  const prioritySessionKeys = useMemo(() => {
    const keys = new Set(activityPrioritySessionKeys);
    if (canonicalSelectedKey) {
      keys.add(canonicalSelectedKey);
    }
    return keys;
  }, [activityPrioritySessionKeys, canonicalSelectedKey]);

  const recentBuckets = useMemo(
    () => bucketRecentSessions(recentPartition.timeline, activityPrioritySessionKeys, {
      keyOf: recentSessionKeyOf,
    }),
    [activityPrioritySessionKeys, recentPartition, recentSessionKeyOf]
  );

  // Per-bucket pagination keeps the flat view cheap to mount (and toggle into)
  // even when a bucket holds a hundred-plus old sessions.
  const visibleRecentBuckets = useMemo(
    () => recentBuckets.map((bucket) => ({
      ...bucket,
      totalCount: bucket.sessions.length,
      allSessions: bucket.sessions,
      sessions: selectVisibleProjectSessions(
        bucket.sessions,
        recentBucketVisibleCount[bucket.id] ?? RECENT_BUCKET_PAGE_SIZE,
        prioritySessionKeys,
        canonicalKeyBySessionKey,
      ),
    })),
    [
      canonicalKeyBySessionKey,
      prioritySessionKeys,
      recentBucketVisibleCount,
      recentBuckets,
    ]
  );

  const loadMoreRecentBucket = useCallback((bucketId: string) => {
    setRecentBucketVisibleCount((previous) => ({
      ...previous,
      [bucketId]: (previous[bucketId] ?? RECENT_BUCKET_PAGE_SIZE) + RECENT_BUCKET_PAGE_SIZE,
    }));
  }, []);

  const collapseRecentBucket = useCallback((bucketId: string) => {
    setRecentBucketVisibleCount((previous) => {
      if (!previous[bucketId]) {
        return previous;
      }
      const next = { ...previous };
      delete next[bucketId];
      return next;
    });
  }, []);

  const collapsedRecentBucketIds = useMemo(() => {
    const autoCollapseOlder = shouldAutoCollapseOlderBucket(
      recentBuckets,
      canonicalSelectedKey,
      recentSessionKeyOf,
    );
    const ids = new Set<RecentSessionBucketId>();
    for (const bucket of recentBuckets) {
      const isCollapsed = collapsedRecentBuckets[bucket.id]
        ?? (bucket.id === 'older' ? autoCollapseOlder : false);
      if (isCollapsed) {
        ids.add(bucket.id);
      }
    }
    return ids;
  }, [canonicalSelectedKey, collapsedRecentBuckets, recentBuckets, recentSessionKeyOf]);

  const toggleRecentBucket = useCallback((bucketId: RecentSessionBucketId) => {
    setCollapsedRecentBuckets((previous) => {
      const currentlyCollapsed = collapsedRecentBucketIds.has(bucketId);
      return {
        ...previous,
        [bucketId]: !currentlyCollapsed,
      };
    });
  }, [collapsedRecentBucketIds]);

  useEffect(() => {
    if (!canonicalSelectedKey) {
      return;
    }
    const matchingBucket = recentBuckets.find((bucket) => (
      bucket.sessions.some((session) => recentSessionKeyOf(session) === canonicalSelectedKey)
    ));
    if (!matchingBucket) {
      return;
    }
    setCollapsedRecentBuckets((previous) => {
      if (previous[matchingBucket.id] !== true) {
        return previous;
      }
      return {
        ...previous,
        [matchingBucket.id]: false,
      };
    });
  }, [canonicalSelectedKey, recentBuckets, recentSessionKeyOf]);

  const focusedProject = useMemo(() => {
    if (!focusedProjectPath) {
      return null;
    }
    const origin = pathOrigins.get(focusedProjectPath)
      ?? resolveProjectPathOrigin(focusedProjectPath, projectClassificationOverrides);
    if (origin.kind === 'group') {
      return null;
    }
    return projectNodes.find((node) => node.project === origin.nodeKey)?.project ?? null;
  }, [focusedProjectPath, pathOrigins, projectClassificationOverrides, projectNodes]);

  const activeGroupNodes = sortMode === 'recent' ? recentGroupNodes : groupNodes;
  const hasActiveOrSelectedBackgroundGroup = useMemo(
    () => activeGroupNodes.some((node) => (
      isBackgroundSidebarGroup(node.groupId)
      && (activeProjectSet.has(node.project) || selectedProject === node.project)
    )),
    [activeGroupNodes, activeProjectSet, selectedProject],
  );
  const selectedInBackgroundGroup = useMemo(
    () => activeGroupNodes.some((node) => (
      isBackgroundSidebarGroup(node.groupId) && selectedProject === node.project
    )),
    [activeGroupNodes, selectedProject],
  );
  useEffect(() => {
    if (selectedInBackgroundGroup) {
      setUserBackgroundExpanded(true);
    }
  }, [selectedInBackgroundGroup]);

  const backgroundGroupsExpanded = userBackgroundExpanded ?? hasActiveOrSelectedBackgroundGroup;
  const toggleBackgroundGroups = useCallback(() => {
    setUserBackgroundExpanded((previous) => {
      const current = previous ?? hasActiveOrSelectedBackgroundGroup;
      return !current;
    });
  }, [hasActiveOrSelectedBackgroundGroup]);

  // Expand only the focused workspace (or warm active repos) by default;
  // cold projects stay compact with their session count until clicked.
  const defaultExpandedProjects = useMemo(
    () => computeDefaultExpandedProjects({
      projectNodes,
      focusedProject,
      selectedProject,
    }),
    [focusedProject, projectNodes, selectedProject],
  );

  // A per-row origin line only helps when rows of one node ran in different
  // places (worktrees of a project, several sources in a group).
  const nodesWithMixedOrigins = useMemo(() => {
    const keys = new Set<string>();
    for (const node of treeNodes) {
      const first = node.sessions[0];
      if (!first) {
        continue;
      }
      const firstOrigin = describeSessionOriginInNode(originOfSession(first)) ?? '';
      if (node.sessions.some((session) => (
        (describeSessionOriginInNode(originOfSession(session)) ?? '') !== firstOrigin
      ))) {
        keys.add(node.project);
      }
    }
    return keys;
  }, [originOfSession, treeNodes]);

  // Switching the active workspace focus reveals that project once without
  // overriding manual collapse afterwards.
  const lastRevealedFocusedProjectRef = useRef<string | null>(null);
  useEffect(() => {
    if (!focusedProject) {
      lastRevealedFocusedProjectRef.current = null;
      return;
    }
    if (lastRevealedFocusedProjectRef.current === focusedProject) {
      return;
    }
    lastRevealedFocusedProjectRef.current = focusedProject;
    setExpandedProjects((previous) => {
      const expanded = new Set(previous ?? defaultExpandedProjects);
      if (expanded.has(focusedProject)) {
        return previous;
      }
      expanded.add(focusedProject);
      return expanded;
    });
  }, [defaultExpandedProjects, focusedProject]);

  // Selecting a hidden row reveals its project once. A later explicit collapse
  // remains respected until the user selects another row.
  useEffect(() => {
    if (!selectedProject) {
      return;
    }
    setExpandedProjects((previous) => {
      const expanded = new Set(previous ?? defaultExpandedProjects);
      if (expanded.has(selectedProject)) {
        return previous;
      }
      expanded.add(selectedProject);
      return expanded;
    });
  }, [canonicalSelectedKey, defaultExpandedProjects, selectedProject]);

  // Active projects stay open while their activity signal is present, but only
  // until the user explicitly interacts with the tree. After the first toggle,
  // user intent wins and active projects can be collapsed like any other.
  const [hasUserToggled, setHasUserToggled] = useState(false);
  const effectiveExpanded = useMemo(() => {
    if (hasUserToggled && expandedProjects !== null) {
      return expandedProjects;
    }
    const expanded = new Set(expandedProjects ?? defaultExpandedProjects);
    for (const project of activeProjectSet) {
      expanded.add(project);
    }
    return expanded;
  }, [
    activeProjectSet,
    defaultExpandedProjects,
    expandedProjects,
    hasUserToggled,
  ]);

  // Per-project visible count helper
  const getVisibleCount = useCallback(
    (project: string) => projectVisibleCount[project] ?? PROJECT_TREE_PAGE_SIZE,
    [projectVisibleCount]
  );
  // Rows rendered indented under their parent; written by getVisibleSessions,
  // read by renderSessionRow in the same render pass.
  const nestedSessionRowsRef = useRef(new WeakSet<HistorySessionItem>());
  const getVisibleSessions = useCallback(
    (node: ProjectNode) => {
      const visible = selectVisibleProjectSessions(
        node.sessions,
        getVisibleCount(node.project),
        prioritySessionKeys,
        canonicalKeyBySessionKey,
      );
      if (parentKeyBySessionKey.size === 0) return visible;
      const canonical = (key: string) => canonicalKeyBySessionKey[key] ?? key;
      const parentOf = (session: HistorySessionItem) => {
        const rawKey = toKey(session);
        const parentKey = parentKeyBySessionKey.get(rawKey)
          ?? parentKeyBySessionKey.get(canonical(rawKey));
        return parentKey ? canonical(parentKey) : null;
      };
      // Children follow a visible parent even when they fall past the page.
      const visibleSet = new Set(visible);
      const visibleKeys = new Set(visible.map((session) => canonical(toKey(session))));
      const pulled = node.sessions.filter((session) => {
        if (visibleSet.has(session)) return false;
        const parentKey = parentOf(session);
        return parentKey != null && visibleKeys.has(parentKey);
      });
      const rows = nestSessionsByParent(
        pulled.length > 0 ? [...visible, ...pulled] : visible,
        (session) => canonical(toKey(session)),
        parentOf,
      );
      for (const row of rows) {
        if (row.depth === 1) nestedSessionRowsRef.current.add(row.session);
        else nestedSessionRowsRef.current.delete(row.session);
      }
      return rows.map((row) => row.session);
    },
    [canonicalKeyBySessionKey, getVisibleCount, parentKeyBySessionKey, prioritySessionKeys]
  );
  const loadMore = useCallback(
    (project: string) =>
      setProjectVisibleCount((prev) => ({
        ...prev,
        [project]: (prev[project] ?? PROJECT_TREE_PAGE_SIZE) + PROJECT_TREE_PAGE_SIZE,
      })),
    []
  );
  const collapseList = useCallback(
    (project: string) =>
      setProjectVisibleCount((prev) => {
        if (!prev[project]) return prev;
        const next = { ...prev };
        delete next[project];
        return next;
      }),
    []
  );

  const toggleProject = useCallback(
    (project: string) => {
      setHasUserToggled(true);
      setExpandedProjects((prev) => {
        const next = new Set(prev ?? effectiveExpanded);
        if (next.has(project)) {
          next.delete(project);
        } else {
          next.add(project);
        }
        return next;
      });
    },
    [effectiveExpanded]
  );

  const treeMotionKey = useMemo(() => {
    const serializeProjectNode = (section: string, node: ProjectNode) => {
      const isExpanded = effectiveExpanded.has(node.project);
      if (!isExpanded) {
        return `${section}:${node.project}:collapsed`;
      }
      const visibleSessionKeys = getVisibleSessions(node)
        .map((session) => canonicalizeSessionKey(toKey(session)))
        .join(',');
      return `${section}:${node.project}:expanded:${visibleSessionKeys}`;
    };

    return [
      `loading:${isLoading}`,
      `mode:${sortMode}`,
      `bg:${backgroundGroupsExpanded}`,
      `pinned:${pinnedSessions.map((session) => canonicalizeSessionKey(toKey(session))).join(',')}`,
      ...(sortMode === 'recent'
        ? [
            `collapsedBuckets:${Array.from(collapsedRecentBucketIds).sort().join(',')}`,
            ...visibleRecentBuckets.map((bucket) => (
              `recent:${bucket.id}:${bucket.sessions.map((session) => canonicalizeSessionKey(toKey(session))).join(',')}`
            )),
            ...recentGroupNodes.map((node) => serializeProjectNode('group', node)),
          ]
        : [
            ...projectNodes.map((node) => serializeProjectNode('main', node)),
            ...groupNodes.map((node) => serializeProjectNode('group', node)),
          ]),
    ].join('\n');
  }, [
    backgroundGroupsExpanded,
    canonicalizeSessionKey,
    collapsedRecentBucketIds,
    effectiveExpanded,
    getVisibleSessions,
    groupNodes,
    isLoading,
    pinnedSessions,
    projectNodes,
    recentGroupNodes,
    sortMode,
    visibleRecentBuckets,
  ]);

  useLayoutEffect(() => {
    const root = treeMotionRef.current;
    // The loading placeholder isn't a previous layout. The first real rows
    // must be readable on their first frame, even if the ticker is suspended.
    if (!root || isLoading) {
      previousTreeRectsRef.current.clear();
      return;
    }

    const targets = gsap.utils.toArray<HTMLElement>('[data-project-motion-key]', root);
    const nextRects = new Map<string, DOMRect>();
    const previousRects = previousTreeRectsRef.current;
    const reduceMotion = shouldReduceMotion();

    for (const target of targets) {
      const key = target.dataset.projectMotionKey;
      if (!key) {
        continue;
      }
      nextRects.set(key, target.getBoundingClientRect());
    }

    if (!reduceMotion && previousRects.size > 0 && !document.hidden) {
      for (const target of targets) {
        const key = target.dataset.projectMotionKey;
        if (!key) {
          continue;
        }
        const previous = previousRects.get(key);
        const current = nextRects.get(key);
        if (!current) {
          continue;
        }
        if (!previous) {
          gsap.fromTo(
            target,
            { autoAlpha: 0, y: 6, scale: 0.985 },
            {
              autoAlpha: 1,
              y: 0,
              scale: 1,
              duration: ccemMotion.duration.base,
              ease: ccemMotion.ease.standard,
              overwrite: 'auto',
              onComplete: () => clearMotionProps(target),
            }
          );
          continue;
        }

        const deltaY = previous.top - current.top;
        if (Math.abs(deltaY) > 1) {
          gsap.fromTo(
            target,
            { y: deltaY },
            {
              y: 0,
              duration: ccemMotion.duration.base,
              ease: ccemMotion.ease.standard,
              overwrite: 'auto',
              onComplete: () => clearMotionProps(target),
            }
          );
        }
      }
    }

    previousTreeRectsRef.current = nextRects;
  }, [treeMotionKey, isLoading]);

  useLayoutEffect(() => {
    if (!canonicalSelectedKey) {
      lastRevealedSelectedKeyRef.current = null;
      return;
    }
    if (lastRevealedSelectedKeyRef.current === canonicalSelectedKey) {
      return;
    }

    const target = sessionElementRef.current.get(canonicalSelectedKey);
    if (!target) {
      return;
    }

    const root = treeMotionRef.current;
    if (root) {
      const rootRect = root.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const isVisible = targetRect.top >= rootRect.top
        && targetRect.bottom <= rootRect.bottom;
      if (!isVisible) {
        target.scrollIntoView({ block: 'nearest' });
      }
    } else {
      target.scrollIntoView({ block: 'nearest' });
    }
    lastRevealedSelectedKeyRef.current = canonicalSelectedKey;
  }, [canonicalSelectedKey, treeMotionKey]);

  const totalProjects = projectNodes.length;
  const totalSessions = sessions.length;

  const resolveEnvironment = useCallback((session: HistorySessionItem) => {
    const decoration = decorationsBySessionKey[toKey(session)];
    const environmentName = session.envName ?? decoration?.envName;
    return environmentName ? environmentByName[environmentName] : undefined;
  }, [decorationsBySessionKey, environmentByName]);

  const getIconTitle = useCallback((session: HistorySessionItem) => {
    const decoration = decorationsBySessionKey[toKey(session)];
    const client = resolveSessionClient(session, decoration);
    const clientLabel = client === 'codex'
      ? t('workspace.newSessionCodex')
      : client === 'opencode'
        ? t('workspace.newSessionOpenCode')
        : client === 'agy'
          ? t('workspace.newSessionAgy')
          : t('workspace.newSessionClaude');

    if (decoration?.attentionKind === 'plan_review') {
      return t('workspace.sessionClientLabel').replace('{client}', clientLabel)
        + ` · ${t('workspace.sessionStatePlanReview')}`;
    }
    if (decoration?.attentionKind === 'input_required') {
      return t('workspace.sessionClientLabel').replace('{client}', clientLabel)
        + ` · ${t('workspace.sessionStateInputRequired')}`;
    }
    if (decoration?.attentionKind === 'permission_required') {
      return t('workspace.sessionClientLabel').replace('{client}', clientLabel)
        + ` · ${t('workspace.sessionStateApprovalRequired')}`;
    }
    if (decoration?.visualState === 'processing') {
      return t('workspace.sessionClientLabel').replace('{client}', clientLabel)
        + ` · ${t('workspace.sessionStateGenerating')}`;
    }

    const environment = resolveEnvironment(session);
    return environment?.name || clientLabel;
  }, [decorationsBySessionKey, resolveEnvironment, t]);

  const promoteSessionProject = useCallback(
    (project: string) => setProjectClassification(project, 'main'),
    [setProjectClassification]
  );

  const renderSessionRow = useCallback((
    session: HistorySessionItem,
    options: {
      pinnedSection?: boolean;
      recentSection?: boolean;
    } = {},
  ) => {
    const rawKey = toKey(session);
    const key = canonicalizeSessionKey(rawKey);
    const isSelected = key === canonicalSelectedKey;
    const isInSplit = canonicalSplitKeys.has(key);
    const isEditing = editingKey === key;
    const isPinned = pinnedSessionKeySet.has(key);
    const pinLabel = isPinned ? t('workspace.unpinSession') : t('workspace.pinSession');
    const isSessionLive = isSessionActive(session);
    const canArchive = !!onArchiveSessions && !isSessionLive;
    const decoration = decorationsBySessionKey[rawKey];
    const approvalRequired = decoration?.attentionKind === 'permission_required';
    const hasUnreadOrLiveSignal = approvalRequired
      || decoration?.visualState === 'attention'
      || decoration?.visualState === 'processing'
      || freshDotKeys.has(key);
    const flatSection = options.pinnedSection || options.recentSection;
    const isNestedRow = !flatSection && nestedSessionRowsRef.current.has(session);
    const rowChrome = flatSection
      ? 'mx-1'
      : isNestedRow
        ? 'ml-[40px] mr-1.5'
        : 'ml-[27px] mr-1.5';
    const rowPadding = 'px-2';
    const editPadding = 'pl-2 pr-2.5';

    if (isEditing) {
      return (
        <div
          key={key}
          ref={(element) => {
            if (element) {
              sessionElementRef.current.set(key, element);
            } else {
              sessionElementRef.current.delete(key);
            }
          }}
          data-project-motion-key={`session:${key}`}
          data-workspace-session-key={key}
          className={cn(
            'flex items-center gap-2 py-1.5 rounded-md bg-surface-raised',
            rowChrome,
            editPadding
          )}
        >
          <span
            className="relative inline-flex h-5 w-5 shrink-0 items-center justify-center"
            title={getIconTitle(session)}
          >
            <SessionTreeItemIcon
              session={session}
              environment={resolveEnvironment(session)}
              decoration={decoration}
              isSelected
              isActive={isSessionLive}
            />
          </span>
          <input
            autoFocus
            value={editValue}
            onChange={(e) => setEditValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                setEditingKey(null);
                void saveEdit(session, editValue);
              }
              if (e.key === 'Escape') setEditingKey(null);
            }}
            onBlur={() => setEditingKey(null)}
            className="h-5 select-text text-[12px] bg-transparent outline-none border-b border-primary/40 flex-1 min-w-0"
          />
        </div>
      );
    }

    const sessionLink = buildCcemSessionLinkForHistorySession(session);
    const sessionTitle = getHistorySessionDisplay(session, t('history.untitledSession'));
    const titleHint = `${sessionTitle}\n${session.project}`;
    const origin = originOfSession(session);
    const originInNode = !options.pinnedSection && !options.recentSection
      && nodesWithMixedOrigins.has(origin.nodeKey)
      ? describeSessionOriginInNode(origin)
      : undefined;
    // Untitled sessions already fall back to the project name as their title.
    const nodeOriginLabel = originInNode !== sessionTitle ? originInNode : undefined;
    const canPromote = canPromoteSessionOrigin(origin);
    const resetOverrideKey = origin.kind === 'group' && !origin.byLauncher ? origin.overrideKey : undefined;
    const iconContent = session.taskSticker ? (
      <SessionAnnotationPopover
        session={session}
        t={t}
        onSaveAnnotation={onSaveAnnotation}
        variant="inline"
      />
    ) : (
      <>
        <SessionTreeItemIcon
          session={session}
          environment={resolveEnvironment(session)}
          decoration={decoration}
          isSelected={isSelected}
          isActive={isSessionLive}
        />
        <SessionAnnotationPopover
          session={session}
          t={t}
          onSaveAnnotation={onSaveAnnotation}
          variant="badge"
        />
      </>
    );
    const titleTypographyClass = cn(
      'text-[13px] leading-[1.35]',
      isSelected
        ? 'font-medium text-primary'
        : hasUnreadOrLiveSignal
          ? 'font-medium text-foreground'
          : 'font-normal text-foreground/85 group-hover/session:text-foreground',
    );
    const row = (
      <div
        key={key}
        ref={(element) => {
          if (element) {
            sessionElementRef.current.set(key, element);
          } else {
            sessionElementRef.current.delete(key);
          }
        }}
        data-project-motion-key={`session:${key}`}
        data-workspace-session-key={key}
        role="button"
        tabIndex={0}
        draggable={options.pinnedSection === true}
        onDragStart={options.pinnedSection ? (event) => handlePinnedDragStart(event, session) : undefined}
        onDragOver={options.pinnedSection ? (event) => handlePinnedDragOver(event, session) : undefined}
        onDrop={options.pinnedSection ? (event) => handlePinnedDrop(event, session) : undefined}
        onDragEnd={options.pinnedSection ? clearDragState : undefined}
        onClick={(event) => {
          if ((event.metaKey || event.ctrlKey) && onToggleSplit) {
            onToggleSplit(session);
            return;
          }
          onSelect(session);
        }}
        onDoubleClick={() => {
          setEditingKey(key);
          setEditValue(getHistorySessionDisplay(session, ''));
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onSelect(session);
          }
        }}
        className={cn(
          'group/session relative rounded-md text-left transition-colors duration-150 outline-none',
          options.recentSection ? 'py-1.5' : 'py-1',
          rowChrome,
          rowPadding,
          'focus-visible:ring-1 focus-visible:ring-primary/30',
          isSelected
            ? 'bg-primary/[0.08] text-primary'
            : 'hover:bg-muted/45 text-muted-foreground hover:text-foreground',
          isInSplit && !isSelected && 'bg-primary/[0.04] text-foreground',
          options.pinnedSection && 'hover:bg-primary/[0.07]',
          options.pinnedSection && draggingKey !== key && 'cursor-grab active:cursor-grabbing',
          draggingKey === key && 'opacity-40'
        )}
      >
        {options.pinnedSection && dropTargetKey === key && dropPosition === 'before' && (
          <div className="pointer-events-none absolute inset-x-1 top-0 z-20 h-0.5 rounded-full bg-primary shadow-[0_0_4px_hsl(var(--primary)/0.5)]" />
        )}
        {options.pinnedSection && dropTargetKey === key && dropPosition === 'after' && (
          <div className="pointer-events-none absolute inset-x-1 bottom-0 z-20 h-0.5 rounded-full bg-primary shadow-[0_0_4px_hsl(var(--primary)/0.5)]" />
        )}
        {isNestedRow && (
          <span
            aria-hidden="true"
            data-child-session-connector="true"
            className="pointer-events-none absolute -top-1 left-[-9px] h-[calc(50%+5px)] w-2 rounded-bl-[5px] border-b border-l border-border/60"
          />
        )}
        <div className="flex min-w-0 items-center gap-1.5">
          {options.recentSection ? (
            // Recent rows lead with the title alone; the (shrunken) client icon
            // sits on the second line next to where the session ran.
            <span
              className="flex min-w-0 flex-1 flex-col"
              title={titleHint}
            >
              <WorkspaceSessionTitle
                className={titleTypographyClass}
                title={sessionTitle}
              />
              <span className="mt-0.5 flex min-w-0 items-center gap-1">
                <span
                  className={cn(
                    'relative inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center',
                    '[&_span]:h-3.5 [&_span]:w-3.5 [&_svg]:h-3 [&_svg]:w-3'
                  )}
                  title={getIconTitle(session)}
                >
                  {iconContent}
                </span>
                <span className="min-w-0 truncate text-[11px] leading-tight text-muted-foreground/55">
                  {describeSessionOrigin(origin, groupLabel)}
                </span>
              </span>
            </span>
          ) : (
            <>
              <span
                className="relative inline-flex h-5 w-5 shrink-0 items-center justify-center"
                title={getIconTitle(session)}
              >
                {iconContent}
              </span>
              {nodeOriginLabel ? (
                <span className="flex min-w-0 flex-1 flex-col">
                  <WorkspaceSessionTitle
                    className={titleTypographyClass}
                    title={sessionTitle}
                    hint={titleHint}
                  />
                  <span className="mt-0.5 min-w-0 truncate text-[11px] leading-tight text-muted-foreground/55">
                    {nodeOriginLabel}
                  </span>
                </span>
              ) : (
                <WorkspaceSessionTitle
                  className={cn('flex-1', titleTypographyClass)}
                  title={sessionTitle}
                  hint={titleHint}
                />
              )}
            </>
          )}
          {renderSessionBadge?.(rawKey)}
          <span className="inline-flex w-10 shrink-0 items-center justify-end gap-1.5 whitespace-nowrap text-[10px] tabular-nums transition-opacity duration-150 group-hover/session:opacity-0">
            {approvalRequired ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    className={cn(
                      'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md',
                      'bg-amber-500/12 text-amber-700 ring-1 ring-amber-500/20 dark:text-amber-300'
                    )}
                    aria-label={t('workspace.sessionStateApprovalRequired')}
                  >
                    <ShieldAlert className="h-3.5 w-3.5" />
                  </span>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={6} className="whitespace-nowrap">
                  {t('workspace.sessionStateApprovalRequired')}
                </TooltipContent>
              </Tooltip>
            ) : freshDotKeys.has(key) ? (
              <span className="relative inline-flex h-3.5 w-5 shrink-0 items-center justify-center">
                <span className="absolute inline-flex h-2.5 w-2.5 animate-ping rounded-full bg-amber-500/25 opacity-75" />
                <span className="relative h-1.5 w-1.5 rounded-full bg-amber-500" />
              </span>
            ) : (
              <span className="text-muted-foreground/55">
                {formatRelativeTime(session.timestamp)}
              </span>
            )}
          </span>
        </div>
        {canArchive && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                draggable={false}
                data-testid="workspace-session-archive"
                onClick={(event) => {
                  event.stopPropagation();
                  archiveSessions([session]);
                }}
                onDoubleClick={(event) => event.stopPropagation()}
                aria-label={t('workspace.archiveSession')}
                className={cn(
                  'absolute right-8 top-1/2 z-10 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md',
                  'pointer-events-none text-foreground/70 opacity-0 transition-opacity duration-150',
                  'hover:text-foreground focus:text-foreground',
                  'focus:pointer-events-auto focus:opacity-100 focus-visible:ring-1 focus-visible:ring-foreground/25',
                  'group-hover/session:pointer-events-auto group-hover/session:opacity-100'
                )}
              >
                <Archive className="h-3.5 w-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={6} className="whitespace-nowrap">
              {t('workspace.archiveSession')}
            </TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              draggable={false}
              onClick={(event) => {
                event.stopPropagation();
                togglePinnedSession(session);
              }}
              onDoubleClick={(event) => event.stopPropagation()}
              aria-label={pinLabel}
              className={cn(
                'absolute right-2 top-1/2 z-10 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md',
                'pointer-events-none text-foreground/70 opacity-0 transition-opacity duration-150',
                'hover:text-foreground focus:text-foreground',
                'focus:pointer-events-auto focus:opacity-100 focus-visible:ring-1 focus-visible:ring-foreground/25',
                'group-hover/session:pointer-events-auto group-hover/session:opacity-100'
              )}
            >
              <Pin className="h-3.5 w-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={6} className="whitespace-nowrap">
            {pinLabel}
          </TooltipContent>
        </Tooltip>
      </div>
    );

    return (
      <ContextMenu key={key}>
        <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
        <ContextMenuContent className="w-52">
          <RowOverlayContents>{() => (<>
            {onToggleSplit && (
              <>
                <ContextMenuItem onClick={() => onToggleSplit(session)}>
                  <Columns2 className="mr-2 h-3.5 w-3.5" />
                  {isInSplit ? t('workspace.splitRemove') : t('workspace.splitAdd')}
                  <ContextMenuShortcut>{t('workspace.splitShortcut')}</ContextMenuShortcut>
                </ContextMenuItem>
                <ContextMenuSeparator />
              </>
            )}
            <ContextMenuItem
              onClick={() => {
                void copyText(session.id);
              }}
            >
              <Copy className="mr-2 h-3.5 w-3.5" />
              {t('workspace.copySessionId')}
            </ContextMenuItem>
            <ContextMenuSeparator />
            {sessionLink && (
            <ContextMenuItem
              onClick={() => {
                void copyText(sessionLink);
              }}
            >
              <Link className="mr-2 h-3.5 w-3.5" />
              {t('workspace.copySessionLink')}
            </ContextMenuItem>
            )}
            {sessionLink && (canPromote || resetOverrideKey) && <ContextMenuSeparator />}
            {canPromote && (
              <ContextMenuItem onClick={() => promoteSessionProject(session.project)}>
                <FolderOpen className="mr-2 h-3.5 w-3.5" />
                {t('workspace.showAsSeparateProject')}
              </ContextMenuItem>
            )}
            {resetOverrideKey && (
              <ContextMenuItem onClick={() => projectActions.onResetProjectClassification(resetOverrideKey)}>
                <RotateCcw className="mr-2 h-3.5 w-3.5" />
                {t('workspace.resetProjectClassification')}
              </ContextMenuItem>
            )}
            {canArchive && (
              <>
                <ContextMenuSeparator />
                <ContextMenuItem onClick={() => archiveSessions([session])}>
                  <Archive className="mr-2 h-3.5 w-3.5" />
                  {t('workspace.archiveSession')}
                </ContextMenuItem>
              </>
            )}
          </>)}</RowOverlayContents>
        </ContextMenuContent>
      </ContextMenu>
    );
  }, [
    archiveSessions,
    canonicalSelectedKey,
    canonicalSplitKeys,
    canonicalizeSessionKey,
    clearDragState,
    copyText,
    decorationsBySessionKey,
    draggingKey,
    dropPosition,
    dropTargetKey,
    editValue,
    editingKey,
    freshDotKeys,
    getIconTitle,
    groupLabel,
    handlePinnedDragOver,
    handlePinnedDragStart,
    handlePinnedDrop,
    isSessionActive,
    nodesWithMixedOrigins,
    onArchiveSessions,
    onSaveAnnotation,
    onSelect,
    onToggleSplit,
    originOfSession,
    pinnedSessionKeySet,
    projectActions,
    promoteSessionProject,
    resolveEnvironment,
    saveEdit,
    t,
    togglePinnedSession,
  ]);

  const selectedArchivable = projectSelection.isActive
    ? projectActions.getArchiveCandidates?.(projectSelection.nodes.flatMap((node) => node.sessions)).all ?? []
    : [];

  // Collapsed hides the list entirely; the toggle lives in the workspace top bar.
  // Returning after the hooks keeps expanded projects and scroll state mounted.
  if (collapsed) return null;

  return (
    <div
      ref={treeMotionRef}
      style={width ? { width } : undefined}
      className="relative flex w-[clamp(220px,30vw,280px)] shrink-0 select-none flex-col bg-sidebar"
    >
      <div
        data-ccem-workspace-sidebar-resize-handle="true"
        className="absolute inset-y-0 right-0 z-20 w-1.5 cursor-col-resize touch-none"
        onPointerDown={onResizeStart}
      />
      {/* Header: unified toolbar (new session / sort / refresh / collapse) + pinned conversations */}
      <div className="shrink-0 p-2 flex flex-col gap-2">
        <div className="flex items-center gap-0.5 rounded-xl bg-surface-raised/75 p-1">
          <button
            type="button"
            onClick={onNewSession}
            className={cn(
              'group flex h-7 flex-1 items-center justify-start gap-1.5 rounded-lg px-2.5',
              'text-xs font-medium text-primary',
              'hover:bg-primary/10',
              'active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25',
              'transition-all',
              'disabled:pointer-events-none disabled:opacity-50'
            )}
          >
            <Plus className="h-3.5 w-3.5 transition-transform duration-200 group-hover:scale-110" />
            {t('workspace.newSession')}
          </button>
          <div className="mx-0.5 h-4 w-px shrink-0 bg-foreground/10" aria-hidden="true" />
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => {
                  clearProjectSelection();
                  toggleSortMode();
                }}
                aria-label={sortMode === 'project' ? t('workspace.sortByTime') : t('workspace.sortByProject')}
                aria-pressed={sortMode === 'recent'}
                className={cn(
                  'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg',
                  'active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25',
                  'transition-all',
                  sortMode === 'recent'
                    ? 'bg-primary/10 text-primary'
                    : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                )}
              >
                {sortMode === 'project' ? (
                  <Clock className="w-3.5 h-3.5" />
                ) : (
                  <FolderTree className="w-3.5 h-3.5" />
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6} className="whitespace-nowrap">
              {sortMode === 'project' ? t('workspace.sortByTime') : t('workspace.sortByProject')}
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={onRefresh}
                disabled={isRefreshing}
                aria-label={isRefreshing ? t('workspace.refreshing') : t('workspace.refresh')}
                className={cn(
                  'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg',
                  'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                  'active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25',
                  'disabled:cursor-default disabled:opacity-60',
                  'transition-all'
                )}
              >
                <RefreshCw className={cn('w-3.5 h-3.5', isRefreshing && 'animate-spin')} />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6} className="whitespace-nowrap">
              {isRefreshing ? t('workspace.refreshing') : t('workspace.refresh')}
            </TooltipContent>
          </Tooltip>
        </div>

        {headerEntry}

        <PinnedSessionsSection
          pinnedSessions={pinnedSessions}
          renderSessionRow={renderSessionRow}
          t={t}
        />
      </div>

      {/* Tree content */}
      <ProjectTreeContent
        effectiveExpanded={effectiveExpanded}
        focusedProject={focusedProject}
        getProjectOverrideKey={getProjectOverrideKey}
        getVisibleCount={getVisibleCount}
        getVisibleSessions={getVisibleSessions}
        groupLabel={groupLabel}
        groupNodes={sortMode === 'recent' ? recentGroupNodes : groupNodes}
        isLoading={isLoading}
        onCreateForProject={onCreateForProject}
        pinnedSessionsCount={pinnedSessions.length}
        projectActions={projectActions}
        projectNodes={projectNodes}
        projectSelection={projectSelection}
        recentBuckets={sortMode === 'recent' ? visibleRecentBuckets : undefined}
        recentTotalCount={sortMode === 'recent' ? recentPartition.timeline.length : undefined}
        collapsedRecentBucketIds={sortMode === 'recent' ? collapsedRecentBucketIds : undefined}
        onToggleRecentBucket={toggleRecentBucket}
        onLoadMoreRecentBucket={loadMoreRecentBucket}
        onCollapseRecentBucket={collapseRecentBucket}
        backgroundGroupsExpanded={backgroundGroupsExpanded}
        onToggleBackgroundGroups={toggleBackgroundGroups}
        renderSessionRow={renderSessionRow}
        toggleProject={toggleProject}
        collapseList={collapseList}
        loadMore={loadMore}
        t={t}
      />

      {/* Footer: bulk actions while selecting, otherwise stats + archived sessions */}
      {projectSelection.isActive ? (
        <ProjectSelectionBar
          projectCount={projectSelection.nodes.length}
          sessionCount={selectedArchivable.length}
          onArchive={onArchiveSessions ? () => {
            archiveSessions(selectedArchivable);
            clearProjectSelection();
          } : undefined}
          onClear={clearProjectSelection}
          t={t}
        />
      ) : (
      <div className="shrink-0 flex items-center gap-1 border-t border-border-subtle/30 px-2 py-1.5">
        {totalSessions > 0 && (
          <span className="min-w-0 flex-1 truncate px-1 text-2xs tabular-nums text-muted-foreground/60">
            {totalProjects} {t('history.allProjects').toLowerCase()} · {totalSessions}{' '}
            {t('workspace.projectSessions')}
          </span>
        )}
        {!totalSessions && <span className="flex-1" />}
        {onLoadArchivedSessions && onUnarchiveSession && (
          <WorkspaceArchivedSessions
            loadArchivedSessions={onLoadArchivedSessions}
            onUnarchive={onUnarchiveSession}
            onOpen={onOpenArchivedSession ?? onSelect}
            formatRelativeTime={formatRelativeTime}
            t={t}
          />
        )}
      </div>
      )}
    </div>
  );
});
