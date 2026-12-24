import { useMemo, useState, type CSSProperties } from 'react';
import { FilePenLine, GitBranch, RefreshCw, Search } from '@/lib/lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useLocale } from '@/locales';
import { cn } from '@/lib/utils';
import type { ReviewChangedFile, ReviewSource } from './workspaceReview';
import { basename } from './WorkspaceFilePreview';
import { statusMark } from './workspaceChangeStatus';
import { useGlideHighlight } from './useGlideHighlight';

export type ChangeSourceFilter = 'all' | 'session' | 'git';

/** More segments than this are thinner than a pointer can tell apart. */
const SPECTRUM_LIMIT = 60;

function dirnameOf(path: string) {
  const index = path.lastIndexOf('/');
  return index > 0 ? path.slice(0, index) : '';
}

export function groupChangedFiles(files: ReviewChangedFile[]) {
  const groups = new Map<string, ReviewChangedFile[]>();
  for (const file of files) {
    const directory = dirnameOf(file.path);
    const bucket = groups.get(directory);
    if (bucket) bucket.push(file);
    else groups.set(directory, [file]);
  }
  for (const bucket of groups.values()) {
    bucket.sort((left, right) => basename(left.path).localeCompare(basename(right.path), undefined, { numeric: true }));
  }
  return Array.from(groups.entries()).sort(([left], [right]) => left.localeCompare(right));
}

function shortDirectory(directory: string, projectName: string) {
  if (!directory) return projectName;
  const parts = directory.split('/');
  return parts.length > 3 ? `…/${parts.slice(-3).join('/')}` : directory;
}

function SourceMark({ source }: { source: ReviewSource }) {
  const { t } = useLocale();
  const label = t(source === 'matched'
    ? 'workspace.changesSourceBoth'
    : source === 'sdk' ? 'workspace.changesSourceSession' : 'workspace.changesSourceGit');
  return (
    <span className="ccem-change-source" title={label} aria-label={label}>
      {source !== 'sdk' ? <GitBranch className="h-3 w-3" /> : null}
      {source !== 'git' ? <FilePenLine className="h-3 w-3" /> : null}
    </span>
  );
}

export function FileStat({ additions, deletions }: { additions?: number | null; deletions?: number | null }) {
  const hasAdditions = typeof additions === 'number' && additions > 0;
  const hasDeletions = typeof deletions === 'number' && deletions > 0;
  if (!hasAdditions && !hasDeletions) return null;
  return (
    <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums">
      {hasAdditions ? <span className="text-success">+{additions}</span> : null}
      {hasDeletions ? <span className="text-destructive">−{deletions}</span> : null}
    </span>
  );
}

/**
 * The whole change set in one line: a segment per file, as wide as the file's
 * share of the edits (square root, so one lockfile cannot hide the rest) and
 * split into added and removed.
 */
function ChangeSpectrum({ files, selectedPath, hoveredPath, onHover, onSelect }: {
  files: ReviewChangedFile[];
  selectedPath: string | null;
  hoveredPath: string | null;
  onHover: (path: string | null) => void;
  onSelect: (path: string) => void;
}) {
  const focus = hoveredPath ?? selectedPath;
  return (
    <div
      className="ccem-spectrum"
      aria-hidden="true"
      data-focused={files.some((file) => file.path === focus) || undefined}
      onPointerLeave={() => onHover(null)}
    >
      {files.map((file, index) => {
        const additions = file.additions ?? 0;
        const deletions = file.deletions ?? 0;
        const total = additions + deletions;
        const share = total > 0 ? (additions / total) * 100 : statusMark(file.status).letter === 'D' ? 0 : 100;
        return (
          <span
            key={file.path}
            title={file.path}
            data-active={focus === file.path || undefined}
            data-unmeasured={total === 0 || undefined}
            className="ccem-spectrum-segment"
            style={{ flexGrow: Math.sqrt(total) + 1.5, '--added': `${share}%`, '--order': index } as CSSProperties}
            onPointerEnter={() => onHover(file.path)}
            onClick={() => onSelect(file.path)}
          />
        );
      })}
    </div>
  );
}

export function WorkspaceChangesList({
  files,
  visibleFiles,
  counts,
  stats,
  projectName,
  branchLabel,
  gitErrorMessage,
  sourceFilter,
  onSourceFilterChange,
  query,
  onQueryChange,
  selectedPath,
  onSelect,
  onRefresh,
  isRefreshing,
}: {
  files: ReviewChangedFile[];
  visibleFiles: ReviewChangedFile[];
  counts: { total: number; session: number; git: number };
  stats: { additions: number; deletions: number };
  projectName: string;
  branchLabel: string | null;
  gitErrorMessage: string | null;
  sourceFilter: ChangeSourceFilter;
  onSourceFilterChange: (filter: ChangeSourceFilter) => void;
  query: string;
  onQueryChange: (query: string) => void;
  selectedPath: string | null;
  onSelect: (path: string) => void;
  onRefresh?: () => void;
  isRefreshing?: boolean;
}) {
  const { t } = useLocale();
  const [hoveredPath, setHoveredPath] = useState<string | null>(null);
  const { lensRef, glide } = useGlideHighlight();
  const groups = useMemo(() => groupChangedFiles(visibleFiles), [visibleFiles]);
  const spectrum = useMemo(() => groups.flatMap(([, group]) => group).slice(0, SPECTRUM_LIMIT), [groups]);
  const filters: Array<{ key: ChangeSourceFilter; label: string; count: number }> = [
    { key: 'all', label: t('workspace.changesFilterAll'), count: counts.total },
    { key: 'session', label: t('workspace.changesFilterSession'), count: counts.session },
    { key: 'git', label: t('workspace.changesFilterGit'), count: counts.git },
  ];
  // The same mark on every row says nothing; show it only when it tells rows apart.
  const mixedSources = files.some((file) => file.source !== files[0].source);
  const showSearch = files.length > 8 || query.trim().length > 0;
  const hasStats = stats.additions > 0 || stats.deletions > 0;

  return (
    <>
      <div className="shrink-0 px-4 pb-3 pt-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            {hasStats ? (
              <p className="flex items-baseline gap-2.5 text-[22px] font-semibold leading-none tracking-[-0.02em] tabular-nums">
                <span className="text-success">+{stats.additions}</span>
                <span className="text-destructive">−{stats.deletions}</span>
              </p>
            ) : (
              <p className="text-[22px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-foreground">
                {t('workspace.reviewFilesCount', { count: counts.total })}
              </p>
            )}
            <p className="mt-2 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              {hasStats ? <span className="shrink-0">{t('workspace.reviewFilesCount', { count: counts.total })}</span> : null}
              {hasStats && branchLabel ? <span aria-hidden="true" className="text-muted-foreground/40">·</span> : null}
              {branchLabel ? <GitBranch className="h-3 w-3 shrink-0" /> : null}
              {branchLabel ? <span className="truncate" title={branchLabel}>{branchLabel}</span> : null}
              {!hasStats && !branchLabel ? <span className="truncate">{projectName}</span> : null}
            </p>
          </div>
          {onRefresh ? (
            <Button
              variant="ghost"
              size="icon"
              className="ccem-side-icon-button h-7 w-7"
              aria-label={t('workspace.reviewRefresh')}
              title={t('workspace.reviewRefresh')}
              disabled={isRefreshing}
              onClick={onRefresh}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', isRefreshing && 'animate-spin')} />
            </Button>
          ) : null}
        </div>
        {spectrum.length > 0 ? (
          <ChangeSpectrum
            files={spectrum}
            selectedPath={selectedPath}
            hoveredPath={hoveredPath}
            onHover={setHoveredPath}
            onSelect={onSelect}
          />
        ) : null}
        <div className="mt-3 flex items-center gap-2">
          <div className="ccem-side-segments" role="group" aria-label={t('workspace.fileSources')}>
            {filters.map(({ key, label, count }) => (
              <button
                key={key}
                type="button"
                aria-pressed={sourceFilter === key}
                disabled={key !== 'all' && count === 0}
                onClick={() => onSourceFilterChange(key)}
                className="ccem-side-segment"
              >
                {label}
                <span className="tabular-nums opacity-60">{count}</span>
              </button>
            ))}
          </div>
          {showSearch ? (
            <div className="ccem-side-search !h-7 min-w-0 flex-1">
              <Search className="h-3 w-3 shrink-0 text-muted-foreground/70" />
              <Input
                aria-label={t('workspace.changesFilterPlaceholder')}
                placeholder={t('workspace.changesFilterPlaceholder')}
                value={query}
                onChange={(event) => onQueryChange(event.target.value)}
                className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-xs shadow-none focus-visible:ring-0 focus-visible:ring-offset-0 md:text-xs"
              />
            </div>
          ) : null}
        </div>
      </div>
      <ScrollArea className="min-h-0 flex-1 border-t border-border-subtle/60">
        {gitErrorMessage ? (
          <p className="px-4 pt-3 text-xs text-muted-foreground" title={gitErrorMessage}>{t('workspace.changesGitUnavailable')}</p>
        ) : null}
        {groups.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
            <p className="text-xs text-muted-foreground">{t('workspace.changesNoMatch')}</p>
            <Button
              variant="ghost"
              size="sm"
              className="ccem-side-icon-button h-7 px-3 text-xs"
              onClick={() => { onQueryChange(''); onSourceFilterChange('all'); }}
            >
              {t('workspace.changesClearFilter')}
            </Button>
          </div>
        ) : (
          <div className="ccem-side-list" {...glide}>
            <span ref={lensRef} aria-hidden="true" className="ccem-side-lens" />
            {groups.map(([directory, group]) => (
              <div key={directory || 'root'} className="[&+&]:mt-1.5">
                <p className="truncate px-2.5 pb-1 pt-2 text-[11px] text-muted-foreground" title={directory || projectName}>
                  {shortDirectory(directory, projectName)}
                </p>
                {group.map((file, index) => {
                  const mark = statusMark(file.status);
                  return (
                    <button
                      key={file.path}
                      type="button"
                      data-ccem-change-file={file.path}
                      data-glide-row
                      data-hot={hoveredPath === file.path || undefined}
                      aria-pressed={file.path === selectedPath}
                      title={file.path}
                      onClick={() => onSelect(file.path)}
                      onPointerEnter={() => setHoveredPath(file.path)}
                      onPointerLeave={() => setHoveredPath(null)}
                      className="ccem-side-row"
                      style={{ '--order': Math.min(index, 14) } as CSSProperties}
                    >
                      <span className={cn('w-4 shrink-0 text-center font-mono text-[11px] font-semibold', mark.className)}>{mark.letter}</span>
                      <span className={cn('min-w-0 flex-1 truncate', mark.letter === 'D' && 'text-muted-foreground line-through decoration-muted-foreground/40')}>
                        {basename(file.path)}
                      </span>
                      {mixedSources ? <SourceMark source={file.source} /> : null}
                      <FileStat additions={file.additions} deletions={file.deletions} />
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </ScrollArea>
    </>
  );
}
