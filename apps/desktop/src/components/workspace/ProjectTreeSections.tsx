import { memo, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Archive,
  Bot,
  CheckCircle2,
  ChevronRight,
  ChevronsUp,
  Circle,
  FlaskConical,
  FolderClosed,
  FolderOpen,
  Layers3,
  ListChecks,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  SquarePen,
  Timer,
  X,
  type LucideIcon,
} from '@/lib/lucide-react';
import { cn } from '@/lib/utils';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import type { HistorySessionItem } from '@/features/conversations/types';
import {
  isBackgroundSidebarGroup,
  type ProjectNode,
  type RecentSessionBucket,
  type SidebarGroupId,
} from './workspaceProjectTreeModel';
import type { ProjectSelection } from './projectSelection';
import type { BulkArchiveCandidates } from './sessionArchive';

export const PROJECT_TREE_PAGE_SIZE = 6;
export const RECENT_BUCKET_PAGE_SIZE = 15;

type RenderSessionRow = (
  session: HistorySessionItem,
  options?: {
    pinnedSection?: boolean;
    recentSection?: boolean;
  },
) => ReactNode;

type ProjectActionCallbacks = {
  onMarkTemporary: (project: string) => void;
  onResetProjectClassification: (overrideKey: string) => void;
  onOrganizeSidebar: () => void;
  getArchiveCandidates?: (sessions: HistorySessionItem[]) => BulkArchiveCandidates;
  onArchiveSessions: (sessions: HistorySessionItem[]) => void;
};

function ArchiveMenuItems({
  actions,
  sessions,
  t,
}: {
  actions: ProjectActionCallbacks;
  sessions: HistorySessionItem[];
  t: (key: string) => string;
}) {
  // Rendered only while the context menu is open, so candidates are fresh.
  const candidates = actions.getArchiveCandidates?.(sessions);
  if (!candidates) return null;
  const { all, stale, done } = candidates;
  const item = (labelKey: string, targets: HistorySessionItem[]) => (
    <ContextMenuItem
      disabled={targets.length === 0}
      onClick={() => actions.onArchiveSessions(targets)}
    >
      <Archive className="mr-2 h-3.5 w-3.5" />
      {t(labelKey).replace('{count}', String(targets.length))}
    </ContextMenuItem>
  );
  // The narrower choices only appear when they would archive something else.
  return (
    <>
      {item('workspace.archiveAllSessions', all)}
      {stale.length > 0 && stale.length < all.length && item('workspace.archiveStaleSessions', stale)}
      {done.length > 0 && done.length < all.length && item('workspace.archiveDoneSessions', done)}
    </>
  );
}

/** Menu for a header whose only actions are bulk archiving. */
function ArchiveContextMenu({
  actions,
  sessions,
  t,
  children,
}: {
  actions: ProjectActionCallbacks;
  sessions: HistorySessionItem[];
  t: (key: string) => string;
  children: ReactNode;
}) {
  if (!actions.getArchiveCandidates) return children;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        <ArchiveMenuItems actions={actions} sessions={sessions} t={t} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * Mounted once per menu opening. Keeping the selection it opened with stops the
 * items from swapping under the closing animation when an action changes it.
 */
function ProjectMenuItems({
  selection,
  children,
  ...rest
}: {
  actions: ProjectActionCallbacks;
  /** Set when the header belongs to the current multi-selection. */
  selection: ProjectSelection | null;
  t: (key: string) => string;
  children: ReactNode;
}) {
  const [openedWith] = useState(selection);
  return openedWith ? <SelectionMenuItems selection={openedWith} {...rest} /> : children;
}

/** Menu for a header inside the current multi-selection: acts on all of it. */
function SelectionMenuItems({
  actions,
  selection,
  t,
}: {
  actions: ProjectActionCallbacks;
  selection: ProjectSelection;
  t: (key: string) => string;
}) {
  const sessions = selection.nodes.flatMap((node) => node.sessions);
  const archiveActions: ProjectActionCallbacks = {
    ...actions,
    onArchiveSessions: (targets) => {
      actions.onArchiveSessions(targets);
      selection.clear();
    },
  };
  return (
    <>
      <ContextMenuLabel className="text-xs font-medium text-muted-foreground">
        {t('workspace.selectedProjects').replace('{count}', String(selection.nodes.length))}
      </ContextMenuLabel>
      <ArchiveMenuItems actions={archiveActions} sessions={sessions} t={t} />
      <ContextMenuSeparator />
      <ContextMenuItem
        onClick={() => {
          for (const node of selection.nodes) actions.onMarkTemporary(node.project);
          selection.clear();
        }}
      >
        <FlaskConical className="mr-2 h-3.5 w-3.5" />
        {t('workspace.markProjectTemporary')}
      </ContextMenuItem>
      <ContextMenuItem onClick={selection.clear}>
        <X className="mr-2 h-3.5 w-3.5" />
        {t('workspace.clearSelection')}
      </ContextMenuItem>
    </>
  );
}

type ProjectNodeSectionKind = 'main' | 'group';

const GROUP_ICONS: Readonly<Record<SidebarGroupId, LucideIcon>> = {
  chat: MessageSquare,
  agent: Bot,
  scheduled: Timer,
  temporary: FlaskConical,
};

export const PinnedSessionsSection = memo(function PinnedSessionsSection({
  pinnedSessions,
  renderSessionRow,
  t,
}: {
  pinnedSessions: HistorySessionItem[];
  renderSessionRow: RenderSessionRow;
  t: (key: string) => string;
}) {
  // No pinned sessions, no section — keep the sidebar free of empty placeholders.
  if (pinnedSessions.length === 0) {
    return null;
  }

  return (
    <div className="px-1 pt-0.5">
      <div className="flex h-6 items-center justify-between px-2">
        <span className="text-[11px] font-semibold text-muted-foreground/85">
          {t('workspace.pinnedSessions')}
        </span>
        <span className="text-[10px] tabular-nums text-muted-foreground/55">
          {pinnedSessions.length}
        </span>
      </div>
      <div className="mt-0.5 pr-0.5">
        {pinnedSessions.map((session) => renderSessionRow(session, { pinnedSection: true }))}
      </div>
    </div>
  );
});

const RECENT_BUCKET_LABEL_KEYS = {
  running: 'workspace.recentRunning',
  today: 'workspace.recentToday',
  yesterday: 'workspace.recentYesterday',
  week: 'workspace.recentWeek',
  older: 'workspace.recentOlder',
} as const;

/** `sessions` is the visible page; `allSessions` is the whole bucket. */
type PagedRecentBucket = RecentSessionBucket & { totalCount: number; allSessions: HistorySessionItem[] };

export const RecentSessionsSection = memo(function RecentSessionsSection({
  actions,
  buckets,
  collapsedBucketIds,
  onToggleBucket,
  onLoadMoreBucket,
  onCollapseBucket,
  renderSessionRow,
  t,
}: {
  actions: ProjectActionCallbacks;
  buckets: PagedRecentBucket[];
  collapsedBucketIds?: ReadonlySet<RecentSessionBucket['id']>;
  onToggleBucket?: (bucketId: RecentSessionBucket['id']) => void;
  onLoadMoreBucket: (bucketId: RecentSessionBucket['id']) => void;
  onCollapseBucket: (bucketId: RecentSessionBucket['id']) => void;
  renderSessionRow: RenderSessionRow;
  t: (key: string) => string;
}) {
  return (
    <div>
      {buckets.map((bucket) => {
        const isCollapsed = collapsedBucketIds?.has(bucket.id) ?? false;
        const hasMore = bucket.totalCount > bucket.sessions.length;
        const canCollapse = bucket.sessions.length > RECENT_BUCKET_PAGE_SIZE;
        return (
          <div key={bucket.id} data-recent-bucket={bucket.id} className="mt-3.5 first:mt-0.5 px-1">
            <ArchiveContextMenu actions={actions} sessions={bucket.allSessions} t={t}>
              <button
                type="button"
                onClick={() => onToggleBucket?.(bucket.id)}
                aria-expanded={!isCollapsed}
                className="group/bucket flex h-6 w-full items-center gap-1.5 rounded-md px-2 text-left transition-colors duration-150 hover:bg-muted/45"
              >
                <ChevronRight
                  className={cn(
                    'h-3 w-3 shrink-0 text-muted-foreground/50 transition-transform duration-150 group-hover/bucket:text-foreground/75',
                    !isCollapsed && 'rotate-90',
                  )}
                />
                <span className="text-[11px] font-semibold text-muted-foreground/85 group-hover/bucket:text-foreground">
                  {t(RECENT_BUCKET_LABEL_KEYS[bucket.id])}
                </span>
                <span className="ml-auto text-[10px] tabular-nums text-muted-foreground/55">
                  {bucket.totalCount}
                </span>
              </button>
            </ArchiveContextMenu>
            {!isCollapsed && (
              <>
                <div className="mt-0.5 pr-0.5">
                  {bucket.sessions.map((session) => renderSessionRow(session, { recentSection: true }))}
                </div>
                {(hasMore || canCollapse) && (
                  <div className="flex items-center gap-3 pl-2.5 pr-2 py-1.5 text-[11px]">
                    {canCollapse && (
                      <button
                        type="button"
                        onClick={() => onCollapseBucket(bucket.id)}
                        className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors"
                      >
                        <ChevronsUp className="h-3 w-3" />
                        {t('workspace.collapseList')}
                      </button>
                    )}
                    {hasMore && (
                      <>
                        <button
                          type="button"
                          onClick={() => onLoadMoreBucket(bucket.id)}
                          className="inline-flex items-center text-muted-foreground hover:text-foreground transition-colors"
                        >
                          {t('workspace.loadMore')}
                        </button>
                        <span className="ml-auto text-[10px] tabular-nums text-muted-foreground/50">
                          {bucket.sessions.length}/{bucket.totalCount}
                        </span>
                      </>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
});

export const ProjectTreeContent = memo(function ProjectTreeContent({
  effectiveExpanded,
  focusedProject,
  getProjectOverrideKey,
  getVisibleCount,
  getVisibleSessions,
  groupLabel,
  groupNodes,
  isLoading,
  onCreateForProject,
  pinnedSessionsCount,
  projectActions,
  projectNodes,
  projectSelection,
  recentBuckets,
  recentTotalCount,
  collapsedRecentBucketIds,
  onToggleRecentBucket,
  onLoadMoreRecentBucket,
  onCollapseRecentBucket,
  backgroundGroupsExpanded,
  onToggleBackgroundGroups,
  renderSessionRow,
  toggleProject,
  collapseList,
  loadMore,
  t,
}: {
  effectiveExpanded: Set<string>;
  focusedProject?: string | null;
  getProjectOverrideKey: (project: string) => string | undefined;
  getVisibleCount: (project: string) => number;
  getVisibleSessions: (node: ProjectNode) => HistorySessionItem[];
  groupLabel: (groupId: SidebarGroupId) => string;
  /** Fixed groups (projectless, agent, scheduled, temporary) listed below the main content. */
  groupNodes: ProjectNode[];
  isLoading: boolean;
  onCreateForProject?: (projectPath: string) => void;
  pinnedSessionsCount: number;
  projectActions: ProjectActionCallbacks;
  projectNodes: ProjectNode[];
  projectSelection: ProjectSelection;
  /** When defined, the tree renders time-bucketed flat groups instead of project groups. */
  recentBuckets?: PagedRecentBucket[];
  recentTotalCount?: number;
  collapsedRecentBucketIds?: ReadonlySet<RecentSessionBucket['id']>;
  onToggleRecentBucket?: (bucketId: RecentSessionBucket['id']) => void;
  onLoadMoreRecentBucket?: (bucketId: RecentSessionBucket['id']) => void;
  onCollapseRecentBucket?: (bucketId: RecentSessionBucket['id']) => void;
  backgroundGroupsExpanded: boolean;
  onToggleBackgroundGroups: () => void;
  renderSessionRow: RenderSessionRow;
  toggleProject: (project: string) => void;
  collapseList: (project: string) => void;
  loadMore: (project: string) => void;
  t: (key: string) => string;
}) {
  const isRecentMode = recentBuckets !== undefined;
  const hasPrimaryContent = isRecentMode ? (recentTotalCount ?? 0) > 0 : projectNodes.length > 0;
  const hasContent = hasPrimaryContent || groupNodes.length > 0;
  const directGroupNodes = groupNodes.filter((node) => !isBackgroundSidebarGroup(node.groupId));
  const backgroundGroupNodes = groupNodes.filter((node) => isBackgroundSidebarGroup(node.groupId));
  const backgroundTotalCount = backgroundGroupNodes.reduce((sum, node) => sum + node.sessions.length, 0);

  const renderProjectNode = (
    node: ProjectNode,
    section: ProjectNodeSectionKind,
  ) => {
    const isExpanded = effectiveExpanded.has(node.project);
    const visibleCount = getVisibleCount(node.project);
    const visible = getVisibleSessions(node);
    const hasMore = node.sessions.length > visible.length;
    const canCollapse = visibleCount > PROJECT_TREE_PAGE_SIZE;
    const groupId = node.kind === 'group' ? node.groupId : undefined;
    const GroupIcon = groupId ? GROUP_ICONS[groupId] : null;
    const overrideKey = groupId ? undefined : getProjectOverrideKey(node.project);
    const createPath = groupId ? undefined : node.createPath;
    const isFocused = !groupId && focusedProject === node.project;
    const isInSelection = !groupId && projectSelection.has(node.project);
    const isSelectable = !groupId && projectSelection.isActive;
    const showHeaderCount = Boolean(groupId) || !isExpanded;

    // Projects and groups share one header vocabulary; the icon and the
    // divider above the groups carry the difference. Side-stripe borders and
    // ghost-cards are explicit bans; do not reintroduce them.
    const header = (
      <div
        className={cn(
          'group/project relative mx-1.5 flex items-center gap-2 rounded-md px-2 py-1.5 transition-colors duration-150',
          isInSelection ? 'bg-primary/[0.08]' : 'hover:bg-muted/50',
        )}
      >
        <button
          type="button"
          data-project-toggle="true"
          onClick={(event) => {
            if (!groupId && event.shiftKey) {
              projectSelection.extendTo(node.project);
            } else if (!groupId && (projectSelection.isActive || event.metaKey || event.ctrlKey)) {
              projectSelection.toggle(node.project);
            } else {
              toggleProject(node.project);
            }
          }}
          aria-expanded={isExpanded}
          aria-pressed={isSelectable ? isInSelection : undefined}
          title={createPath}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {GroupIcon ? (
            <GroupIcon className="h-4 w-4 shrink-0 text-muted-foreground/80" />
          ) : isInSelection ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-primary" />
          ) : isSelectable ? (
            <Circle className="h-4 w-4 shrink-0 text-muted-foreground/50" />
          ) : isExpanded ? (
            <FolderOpen className={cn('h-4 w-4 shrink-0', isFocused ? 'text-primary' : 'text-foreground/80')} />
          ) : (
            <FolderClosed className={cn('h-4 w-4 shrink-0', isFocused ? 'text-primary/85' : 'text-muted-foreground/75 group-hover/project:text-foreground/85')} />
          )}
          <span
            className={cn(
              'min-w-0 flex-1 truncate text-[13px] font-semibold tracking-[-0.01em] transition-colors duration-150',
              isExpanded || isFocused
                ? 'text-foreground'
                : 'text-foreground/80 group-hover/project:text-foreground',
            )}
          >
            {groupId ? groupLabel(groupId) : node.projectName}
          </span>
          {showHeaderCount && (
            <span
              className={cn(
                'shrink-0 text-[10px] tabular-nums text-muted-foreground/55 transition-opacity duration-150',
                createPath && onCreateForProject && !isSelectable && 'group-hover/project:opacity-0',
              )}
            >
              {node.sessions.length}
            </span>
          )}
        </button>
        {createPath && onCreateForProject && !isSelectable && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onCreateForProject(createPath);
                }}
                aria-label={t('workspace.createInProject')}
                className={cn(
                  'absolute right-1.5 top-1/2 z-10 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md',
                  'pointer-events-none text-foreground/70 opacity-0 transition-opacity duration-150',
                  'hover:text-foreground focus:text-foreground',
                  'focus:pointer-events-auto focus:opacity-100 focus-visible:ring-1 focus-visible:ring-foreground/25',
                  'group-hover/project:pointer-events-auto group-hover/project:opacity-100'
                )}
              >
                <SquarePen className="h-3.5 w-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={6} className="whitespace-nowrap">
              {t('workspace.createInProject')}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    );

    return (
      <div
        key={node.project}
        data-project-motion-key={`project:${section}:${node.project}`}
        // WebKit can leave remounted content-visibility:auto subtrees unpainted
        // after the sidebar reopens. Rows are already paginated; paint groups eagerly.
        className="mt-1 first:mt-0"
      >
        <ContextMenu>
          <ContextMenuTrigger asChild>{header}</ContextMenuTrigger>
          <ContextMenuContent className="w-56">
            <ProjectMenuItems
              actions={projectActions}
              selection={isInSelection ? projectSelection : null}
              t={t}
            >
              <ArchiveMenuItems actions={projectActions} sessions={node.sessions} t={t} />
              {projectActions.getArchiveCandidates && <ContextMenuSeparator />}
              {!groupId && (
                <>
                  <ContextMenuItem onClick={() => projectSelection.toggle(node.project)}>
                    <ListChecks className="mr-2 h-3.5 w-3.5" />
                    {t('workspace.selectProjects')}
                    <ContextMenuShortcut>{t('workspace.splitShortcut')}</ContextMenuShortcut>
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem onClick={() => projectActions.onMarkTemporary(node.project)}>
                    <FlaskConical className="mr-2 h-3.5 w-3.5" />
                    {t('workspace.markProjectTemporary')}
                  </ContextMenuItem>
                  {overrideKey && (
                    <ContextMenuItem onClick={() => projectActions.onResetProjectClassification(overrideKey)}>
                      <RotateCcw className="mr-2 h-3.5 w-3.5" />
                      {t('workspace.resetProjectClassification')}
                    </ContextMenuItem>
                  )}
                </>
              )}
              <ContextMenuItem onClick={projectActions.onOrganizeSidebar}>
                <RefreshCw className="mr-2 h-3.5 w-3.5" />
                {t('workspace.organizeSidebar')}
              </ContextMenuItem>
            </ProjectMenuItems>
          </ContextMenuContent>
        </ContextMenu>

        {isExpanded && (
          <div
            data-project-children="true"
            className="relative mt-0.5 pb-1 before:pointer-events-none before:absolute before:bottom-2 before:left-[21.5px] before:top-1 before:w-px before:bg-border/45"
          >
            {visible.map((session) => renderSessionRow(session))}
            {(hasMore || canCollapse) && (
              <div className="flex items-center gap-3 pl-[35px] pr-2.5 py-1 text-[11px]">
                {canCollapse && (
                  <button
                    type="button"
                    onClick={() => collapseList(node.project)}
                    className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors"
                  >
                    <ChevronsUp className="h-3 w-3" />
                    {t('workspace.collapseList')}
                  </button>
                )}
                {hasMore && (
                  <>
                    <button
                      type="button"
                      onClick={() => loadMore(node.project)}
                      className="inline-flex items-center text-muted-foreground hover:text-foreground transition-colors"
                    >
                      {t('workspace.loadMore')}
                    </button>
                    <span className="ml-auto text-[10px] tabular-nums text-muted-foreground/50">
                      {visible.length}/{node.sessions.length}
                    </span>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <ScrollArea className="flex-1 min-h-0 py-1">
        {/* A slow history provider must not hide already restored live sessions. */}
        {isLoading && !hasContent ? (
          <ProjectTreeSkeleton />
        ) : !hasContent ? (
          pinnedSessionsCount > 0 ? null : (
            <div className="flex flex-col items-center justify-center py-12 text-center px-4">
              <MessageSquare className="w-8 h-8 text-muted-foreground/40 mb-3" />
              <p className="text-xs text-muted-foreground mb-1">{t('workspace.noHistory')}</p>
              <p className="text-xs text-muted-foreground/70">{t('workspace.noHistoryHint')}</p>
            </div>
          )
        ) : (
          <>
            {isRecentMode ? (
              hasPrimaryContent && (
                <RecentSessionsSection
                  actions={projectActions}
                  buckets={recentBuckets ?? []}
                  collapsedBucketIds={collapsedRecentBucketIds}
                  onToggleBucket={onToggleRecentBucket}
                  onLoadMoreBucket={onLoadMoreRecentBucket ?? (() => {})}
                  onCollapseBucket={onCollapseRecentBucket ?? (() => {})}
                  renderSessionRow={renderSessionRow}
                  t={t}
                />
              )
            ) : (
              projectNodes.map((node) => renderProjectNode(node, 'main'))
            )}
            {groupNodes.length > 0 && (
              <div
                data-sidebar-groups
                className={cn(hasPrimaryContent && 'mt-2.5 border-t border-border/35 pt-2')}
              >
                {directGroupNodes.map((node) => renderProjectNode(node, 'group'))}
                {backgroundGroupNodes.length > 0 && (
                  <div className="mt-1 first:mt-0">
                    <ArchiveContextMenu actions={projectActions} sessions={backgroundGroupNodes.flatMap((node) => node.sessions)} t={t}>
                      <button
                        type="button"
                        data-sidebar-background-toggle="true"
                        aria-expanded={backgroundGroupsExpanded}
                        onClick={onToggleBackgroundGroups}
                        className="group/bg relative mx-1.5 flex w-[calc(100%-12px)] items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-150 hover:bg-muted/50"
                      >
                        <Layers3 className="h-4 w-4 shrink-0 text-muted-foreground/75" />
                        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-muted-foreground group-hover/bg:text-foreground">
                          {t('workspace.backgroundGroups')}
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1">
                          <span className="text-[10px] tabular-nums text-muted-foreground/55">
                            {backgroundTotalCount}
                          </span>
                          <ChevronRight
                            className={cn(
                              'h-3 w-3 shrink-0 text-muted-foreground/50 transition-transform duration-150',
                              backgroundGroupsExpanded && 'rotate-90',
                            )}
                          />
                        </span>
                      </button>
                    </ArchiveContextMenu>
                    {backgroundGroupsExpanded && (
                      <div data-sidebar-background-groups="true" className="mt-0.5 pl-1.5">
                        {backgroundGroupNodes.map((node) => renderProjectNode(node, 'group'))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </ScrollArea>
    </>
  );
});

function ProjectTreeSkeleton() {
  return (
    <div className="flex flex-col gap-2 p-3">
      {[1, 2, 3].map((i) => (
        <div key={i} className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2 py-1.5">
            <div className="w-4 h-4 rounded bg-muted" />
            <div className="h-3.5 w-24 rounded bg-muted" />
            <div className="h-3 w-6 rounded-full bg-muted ml-auto" />
          </div>
          {i <= 2 &&
            [1, 2].map((j) => (
              <div key={j} className="flex items-center gap-2 py-1 pl-6">
                <div className="w-3.5 h-3.5 rounded bg-muted/60" />
                <div className="h-3 rounded bg-muted/60" style={{ width: `${60 + j * 20}px` }} />
                <div className="h-2.5 w-6 rounded bg-muted/40 ml-auto" />
              </div>
            ))}
        </div>
      ))}
    </div>
  );
}
