import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  ChevronRight,
  FileCode,
  FileImage,
  FileJson,
  FileText,
  FolderClosed,
  FolderOpen,
  Search,
  X,
} from '@/lib/lucide-react';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useLocale } from '@/locales';
import type { WorkspaceFileSuggestion } from '@/lib/tauri-ipc';
import { cn } from '@/lib/utils';
import type { ReviewChangedFile } from './workspaceReview';
import { statusMark } from './workspaceChangeStatus';
import { useGlideHighlight } from './useGlideHighlight';
import { openCategoryForPath } from './workspaceOpenWith';
import {
  changedDirectories,
  directoryChain,
  flattenFileTree,
  sortFileEntries,
  splitExtension,
} from './workspaceFileTreeModel';

const DATA_FILE = /\.(json|jsonc|ya?ml|toml|lock|env|ini|conf|csv|xml|plist)$/i;
const STAGGER_LIMIT = 14;

function FileGlyph({ path }: { path: string }) {
  const category = openCategoryForPath(path);
  const [Icon, tone] = category === 'image'
    ? [FileImage, 'text-chart-6']
    : category === 'markdown' || category === 'pdf'
      ? [FileText, 'text-chart-1']
      : DATA_FILE.test(path)
        ? [FileJson, 'text-chart-3']
        : [FileCode, 'text-chart-4'];
  return <Icon className={cn('ccem-file-glyph', tone)} />;
}

function FileName({ name, match }: { name: string; match?: string }) {
  const at = match ? name.toLowerCase().indexOf(match.toLowerCase()) : -1;
  if (match && at >= 0) {
    return (
      <span className="truncate">
        {name.slice(0, at)}
        <mark className="ccem-file-match">{name.slice(at, at + match.length)}</mark>
        {name.slice(at + match.length)}
      </span>
    );
  }
  const [stem, extension] = splitExtension(name);
  return (
    <span className="truncate">
      {stem}
      {extension ? <span className="text-muted-foreground/70">{extension}</span> : null}
    </span>
  );
}

/** Rows of the shape the list will have, so results do not make it jump. */
function TreeSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-3 px-4 py-3">
      {[46, 62, 38, 54, 70, 42].map((width, index) => (
        <div key={index} className="ccem-side-skeleton" style={{ width: `${width}%`, animationDelay: `${index * 70}ms` }} />
      ))}
    </div>
  );
}

export function WorkspaceFileTree({
  workingDir,
  projectName,
  changedFileByPath,
  selectedPath,
  reveal,
  active,
  onSelect,
}: {
  workingDir: string;
  projectName: string;
  changedFileByPath: ReadonlyMap<string, ReviewChangedFile>;
  selectedPath: string | null;
  /** Folder to unfold; a new revision repeats the request. */
  reveal: { directory: string; revision: number };
  active: boolean;
  onSelect: (path: string) => void;
}) {
  const { t } = useLocale();
  const [children, setChildren] = useState<ReadonlyMap<string, WorkspaceFileSuggestion[]>>(new Map());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [treeError, setTreeError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<WorkspaceFileSuggestion[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const pending = useRef(new Set<string>());
  const workingDirRef = useRef(workingDir);
  workingDirRef.current = workingDir;
  const { lensRef, glide } = useGlideHighlight();
  const term = query.trim();

  const loadDirectory = useCallback(async (directory: string) => {
    if (pending.current.has(directory)) return;
    pending.current.add(directory);
    try {
      const entries = await invoke<WorkspaceFileSuggestion[]>('list_workspace_dir', { workingDir, relativeDir: directory || null });
      if (workingDirRef.current !== workingDir) return;
      setChildren((current) => new Map(current).set(directory, sortFileEntries(Array.isArray(entries) ? entries : [])));
      setTreeError(null);
    } catch (error) {
      if (workingDirRef.current === workingDir) setTreeError(String(error));
    } finally {
      pending.current.delete(directory);
    }
  }, [workingDir]);

  // Returning to the tab refreshes every open folder; the old rows stay until then.
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  useEffect(() => {
    if (!active) return;
    void loadDirectory('');
    expandedRef.current.forEach((directory) => void loadDirectory(directory));
  }, [active, loadDirectory]);

  useEffect(() => {
    if (reveal.revision === 0) return;
    setQuery('');
    const chain = directoryChain(reveal.directory);
    setExpanded((current) => new Set([...current, ...chain]));
    chain.forEach((directory) => void loadDirectory(directory));
  }, [loadDirectory, reveal]);

  useEffect(() => {
    if (!active || !term) {
      setResults(null);
      setSearchError(null);
      return undefined;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void invoke<WorkspaceFileSuggestion[]>('search_workspace_files', { workingDir, query: term, limit: 40 })
        .then((files) => { if (!cancelled) { setResults(files); setSearchError(null); } })
        .catch((error) => { if (!cancelled) { setResults([]); setSearchError(String(error)); } });
    }, 140);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [active, term, workingDir]);

  const rows = useMemo(() => flattenFileTree(children, expanded), [children, expanded]);
  const dirtyDirectories = useMemo(() => changedDirectories(changedFileByPath.keys()), [changedFileByPath]);

  const toggleDirectory = useCallback((directory: string, open?: boolean) => {
    const next = new Set(expandedRef.current);
    const shouldOpen = open ?? !next.has(directory);
    if (shouldOpen) {
      next.add(directory);
      void loadDirectory(directory);
    } else {
      next.delete(directory);
    }
    setExpanded(next);
  }, [loadDirectory]);

  const activate = (entry: WorkspaceFileSuggestion) => {
    if (!entry.is_dir) {
      onSelect(entry.relative_path);
      return;
    }
    if (term) {
      setQuery('');
      directoryChain(entry.relative_path).forEach((directory) => void loadDirectory(directory));
      setExpanded((current) => new Set([...current, ...directoryChain(entry.relative_path)]));
      return;
    }
    toggleDirectory(entry.relative_path);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-review-file-row]') ?? []);
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (index < 0) return;
    const row = term ? undefined : rows[index];
    const isOpen = row ? expanded.has(row.entry.relative_path) : false;
    let next = -1;
    if (event.key === 'ArrowDown') next = Math.min(items.length - 1, index + 1);
    else if (event.key === 'ArrowUp') next = Math.max(0, index - 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (event.key === 'ArrowRight' && row?.entry.is_dir) {
      if (isOpen) next = Math.min(items.length - 1, index + 1);
      else toggleDirectory(row.entry.relative_path, true);
    } else if (event.key === 'ArrowLeft' && row) {
      if (row.entry.is_dir && isOpen) toggleDirectory(row.entry.relative_path, false);
      else next = rows.slice(0, index).map(({ depth }) => depth).lastIndexOf(row.depth - 1);
    } else return;
    event.preventDefault();
    if (next >= 0) items[next]?.focus();
  };

  const renderRow = (entry: WorkspaceFileSuggestion, depth: number, order: number) => {
    const path = entry.relative_path;
    const open = entry.is_dir && !term && expanded.has(path);
    const changed = changedFileByPath.get(path);
    const mark = changed ? statusMark(changed.status) : null;
    const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    return (
      <button
        key={path}
        type="button"
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={entry.is_dir && !term ? open : undefined}
        aria-selected={selectedPath === path}
        data-review-file-row
        data-glide-row
        title={path}
        onClick={() => activate(entry)}
        className="ccem-side-row ccem-file-row"
        style={{ '--depth': depth, '--order': Math.min(order, STAGGER_LIMIT) } as CSSProperties}
      >
        {term ? null : (
          <ChevronRight className={cn('ccem-file-chevron', open && 'rotate-90', !entry.is_dir && 'invisible')} />
        )}
        {entry.is_dir
          ? open ? <FolderOpen className="ccem-file-glyph text-primary/80" /> : <FolderClosed className="ccem-file-glyph text-primary/65" />
          : <FileGlyph path={path} />}
        <span className={cn('flex min-w-0 flex-1 items-baseline gap-2', entry.is_dir && 'font-medium')}>
          <FileName name={entry.display_name} match={term || undefined} />
          {term && parent ? <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground/65">{parent}</span> : null}
        </span>
        {mark ? (
          <span className={cn('shrink-0 font-mono text-[11px] font-semibold', mark.className)}>{mark.letter}</span>
        ) : entry.is_dir && dirtyDirectories.has(path) ? (
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning/80" aria-hidden="true" />
        ) : null}
      </button>
    );
  };

  const error = term ? searchError : treeError;
  const loading = term ? results === null : !children.has('');
  const count = term ? results?.length ?? 0 : rows.length;

  return (
    <>
      <div className="shrink-0 px-3 pb-2 pt-3">
        <div className="ccem-side-search">
          <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70" />
          <Input
            aria-label={t('workspace.filesSearch')}
            placeholder={t('workspace.filesSearchIn', { project: projectName })}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) {
                event.stopPropagation();
                setQuery('');
              } else if (event.key === 'ArrowDown') {
                event.preventDefault();
                listRef.current?.querySelector<HTMLElement>('[data-review-file-row]')?.focus();
              }
            }}
            className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] shadow-none focus-visible:ring-0 focus-visible:ring-offset-0 md:text-[13px]"
          />
          {query ? (
            <button type="button" className="ccem-side-search-clear" aria-label={t('workspace.changesClearFilter')} onClick={() => setQuery('')}>
              <X className="h-3 w-3" />
            </button>
          ) : null}
        </div>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        {error ? <p role="alert" className="px-4 py-3 text-xs text-destructive">{error}</p>
          : loading ? <TreeSkeleton label={t('workspace.reviewLoading')} />
            : count === 0 ? (
              <p className="px-4 py-10 text-center text-xs text-muted-foreground">
                {t(term ? 'workspace.filesEmpty' : 'workspace.filesEmptyFolder')}
              </p>
            ) : (
              <div
                ref={listRef}
                role="tree"
                aria-label={projectName}
                className="ccem-side-list"
                onKeyDown={handleKeyDown}
                {...glide}
              >
                <span ref={lensRef} aria-hidden="true" className="ccem-side-lens" />
                {term
                  ? results?.map((entry, index) => renderRow(entry, 0, index))
                  : rows.map(({ entry, depth, order }) => renderRow(entry, depth, order))}
              </div>
            )}
      </ScrollArea>
    </>
  );
}
