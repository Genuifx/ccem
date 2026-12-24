import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  ArrowLeft,
  Eye,
  FileCode,
  FileDiff,
  PanelLeft,
  RefreshCw,
} from '@/lib/lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { MarkdownRenderer } from '@/components/history/MarkdownRenderer';
import { useLocale } from '@/locales';
import type {
  NativeSessionSummary,
  WorkspaceFileDiff,
  WorkspaceFilePreview,
  WorkspaceGitSnapshot,
  WorkspaceMediaPreview,
} from '@/lib/tauri-ipc';
import { cn } from '@/lib/utils';
import type { ReviewChangedFile, WorkspaceReviewModel } from './workspaceReview';
import { WorkspaceFileLinkContext, useWorkspaceFileLinks } from './WorkspaceFileLinkContext';
import { useWorkspaceSidePanel } from './WorkspaceSidePanel';
import { DiffPreview, MediaPreview, basename, isMarkdownPath, mediaKindForPath } from './WorkspaceFilePreview';
import { WorkspaceOpenWithButton } from './WorkspaceOpenWithButton';
import { WorkspaceChangesList, FileStat, type ChangeSourceFilter } from './WorkspaceChangesList';
import { WorkspaceFileTree } from './WorkspaceFileTree';
import { WorkspaceSourceView } from './WorkspaceSourceView';
import { statusMark } from './workspaceChangeStatus';

export interface WorkspaceFilesPanelProps {
  session: NativeSessionSummary;
  model: WorkspaceReviewModel;
  onLoadDiff: (filePath: string, options?: { committed?: boolean }) => Promise<WorkspaceFileDiff>;
  onLoadMediaPreview?: (filePath: string) => Promise<WorkspaceMediaPreview>;
  gitSnapshot?: WorkspaceGitSnapshot | null;
  requestedPath?: string;
  requestRevision?: number;
  requestedMode?: FileMode;
  onRefreshGit?: () => void;
  isRefreshingGit?: boolean;
  /** When provided, the internal scope tab bar is hidden and this scope is used directly. */
  externalScope?: 'changes' | 'browse';
}

type FileMode = 'preview' | 'source' | 'diff';

const COMPACT_PANEL_WIDTH = 620;

function dirnameOf(path: string) {
  const normalized = path.replace(/[\\/]+$/, '');
  const index = normalized.lastIndexOf('/');
  return index > 0 ? normalized.slice(0, index) : '';
}

function browseDefaultMode(path: string, file?: ReviewChangedFile): FileMode {
  if (file && statusMark(file.status).letter === 'D') return 'diff';
  return isMarkdownPath(path) || mediaKindForPath(path) ? 'preview' : 'source';
}

export function WorkspaceFilesPanel({
  session,
  model,
  onLoadDiff,
  onLoadMediaPreview,
  gitSnapshot,
  requestedPath,
  requestRevision,
  requestedMode,
  onRefreshGit,
  isRefreshingGit,
  externalScope,
}: WorkspaceFilesPanelProps) {
  const { t } = useLocale();
  const fileLinks = useWorkspaceFileLinks();
  const sidePanel = useWorkspaceSidePanel();
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [mode, setMode] = useState<FileMode>('source');
  const [internalScope, setInternalScope] = useState<'changes' | 'browse'>('changes');
  const scope = externalScope ?? internalScope;
  const [sourceFilter, setSourceFilter] = useState<ChangeSourceFilter>('all');
  const [showList, setShowList] = useState(!requestedPath);
  const [query, setQuery] = useState('');
  const [reveal, setReveal] = useState({ directory: '', revision: 0 });
  const [diff, setDiff] = useState<WorkspaceFileDiff | null>(null);
  const [mediaPreview, setMediaPreview] = useState<WorkspaceMediaPreview | null>(null);
  const [textPreview, setTextPreview] = useState<WorkspaceFilePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paneWidth, setPaneWidth] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const fileRequestSeqRef = useRef(0);
  const loaders = useRef({ onLoadDiff, onLoadMediaPreview });
  loaders.current = { onLoadDiff, onLoadMediaPreview };
  const changedFileByPath = useMemo(
    () => new Map(model.changedFiles.map((file) => [file.path, file])),
    [model.changedFiles],
  );
  const changedFileByPathRef = useRef(changedFileByPath);
  changedFileByPathRef.current = changedFileByPath;
  const projectName = basename(session.project_dir);
  const compact = paneWidth > 0 && paneWidth < COMPACT_PANEL_WIDTH;

  useEffect(() => {
    const node = rootRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (typeof width === 'number') setPaneWidth(width);
    });
    observer.observe(node);
    setPaneWidth(node.getBoundingClientRect().width);
    return () => observer.disconnect();
  }, []);

  useEffect(() => () => { fileRequestSeqRef.current += 1; }, []);

  const resetPreviewState = useCallback(() => {
    setDiff(null);
    setTextPreview(null);
    setMediaPreview(null);
    setError(null);
  }, []);

  // Reset view state when scope (tab) changes.
  const prevScopeRef = useRef(scope);
  useEffect(() => {
    if (prevScopeRef.current === scope) return;
    prevScopeRef.current = scope;
    setSelectedPath(null);
    setShowList(true);
    setQuery('');
    resetPreviewState();
  }, [resetPreviewState, scope]);

  const selectFile = useCallback(async (path: string, requestedMode?: FileMode) => {
    const file = changedFileByPathRef.current.get(path);
    // Changes is a diff-review surface: selecting a file must stay here and
    // open its diff. Source/preview live in the Browse tab.
    const nextMode = scope === 'changes' ? 'diff' : requestedMode ?? browseDefaultMode(path, file);
    const requestSeq = ++fileRequestSeqRef.current;
    setSelectedPath(path);
    setMode(nextMode);
    setDiff(null);
    setTextPreview(null);
    setMediaPreview(null);
    setError(null);
    setLoading(true);
    try {
      if (nextMode === 'diff') {
        const next = await loaders.current.onLoadDiff(path);
        if (requestSeq !== fileRequestSeqRef.current) return;
        // A clean working tree hides committed session edits entirely. When the
        // file has no uncommitted diff, fall through to its latest commit so
        // selecting a changed file still produces a diff view.
        if (scope === 'changes' && next.is_repo && !next.is_binary && next.lines.length === 0) {
          try {
            const committed = await loaders.current.onLoadDiff(path, { committed: true });
            if (requestSeq !== fileRequestSeqRef.current) return;
            if (committed.commit || committed.lines.length > 0) {
              setDiff(committed);
              return;
            }
          } catch {
            // Keep the explicit clean-tree state and its source/commit actions.
          }
        }
        setDiff(next);
      } else if (mediaKindForPath(path) && loaders.current.onLoadMediaPreview) {
        const next = await loaders.current.onLoadMediaPreview(path);
        if (requestSeq !== fileRequestSeqRef.current) return;
        setMediaPreview(next);
      } else {
        const next = await invoke<WorkspaceFilePreview>('get_workspace_file_preview', { workingDir: session.project_dir, filePath: path });
        if (requestSeq !== fileRequestSeqRef.current) return;
        setTextPreview(next);
      }
    } catch (requestError) {
      if (requestSeq !== fileRequestSeqRef.current) return;
      setError(String(requestError));
    } finally {
      if (requestSeq === fileRequestSeqRef.current) setLoading(false);
    }
  }, [resetPreviewState, scope, session.project_dir]);

  useEffect(() => {
    if (!requestedPath) return;
    setShowList(false);
    void selectFile(requestedPath, requestedMode);
  }, [requestedMode, requestedPath, requestRevision, selectFile]);

  const openSourceInBrowse = useCallback((path: string) => {
    if (sidePanel) sidePanel.open('browse', path, undefined, 'source');
    else fileLinks?.openFile(path);
  }, [fileLinks, sidePanel]);

  const loadCommitDiff = useCallback(async () => {
    if (!selectedPath) return;
    const requestSeq = ++fileRequestSeqRef.current;
    setDiff(null);
    setTextPreview(null);
    setMediaPreview(null);
    setError(null);
    setLoading(true);
    try {
      const next = await loaders.current.onLoadDiff(selectedPath, { committed: true });
      if (requestSeq !== fileRequestSeqRef.current) return;
      setDiff(next);
    } catch (requestError) {
      if (requestSeq !== fileRequestSeqRef.current) return;
      setError(String(requestError));
    } finally {
      if (requestSeq === fileRequestSeqRef.current) setLoading(false);
    }
  }, [selectedPath]);

  const openInEditor = async (path: string, appId?: string) => {
    try {
      await invoke<boolean>('open_file_in_workspace', { workingDir: session.project_dir, filePath: path, appId });
    } catch (err) {
      const message = String(err);
      if (message.includes('escapes working dir')) toast.error(t('workspace.reviewPathOutsideWorkspace'));
      else toast.error(message);
    }
  };

  const sourceCounts = useMemo(() => ({
    total: model.changedFiles.length,
    session: model.changedFiles.filter((file) => file.source !== 'git').length,
    git: model.changedFiles.filter((file) => file.source !== 'sdk').length,
  }), [model.changedFiles]);

  const filteredChanges = useMemo(() => {
    const term = query.trim().toLowerCase();
    return model.changedFiles.filter((file) => {
      if (sourceFilter === 'session' && file.source === 'git') return false;
      if (sourceFilter === 'git' && file.source === 'sdk') return false;
      if (term && !file.path.toLowerCase().includes(term)) return false;
      return true;
    });
  }, [model.changedFiles, query, sourceFilter]);

  const gitStats = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const file of model.changedFiles) {
      if (file.source === 'sdk') continue;
      additions += file.additions ?? 0;
      deletions += file.deletions ?? 0;
    }
    return { additions, deletions };
  }, [model.changedFiles]);

  // Do not keep previewing a file that the active filter hides.
  useEffect(() => {
    if (scope !== 'changes' || !selectedPath) return;
    if (filteredChanges.some((file) => file.path === selectedPath)) return;
    setSelectedPath(null);
    resetPreviewState();
  }, [filteredChanges, resetPreviewState, scope, selectedPath]);

  const selectedFile = selectedPath ? changedFileByPath.get(selectedPath) : undefined;
  const selectedMark = selectedFile ? statusMark(selectedFile.status) : null;
  const isDeleted = selectedMark?.letter === 'D';
  const isMedia = selectedPath ? mediaKindForPath(selectedPath) : null;
  const canPreview = selectedPath ? isMarkdownPath(selectedPath) || Boolean(isMedia) : false;
  const modeOptions = useMemo(() => {
    if (!selectedPath) return [] as Array<{ key: FileMode; label: string; icon: typeof FileDiff }>;
    if (isDeleted) return [{ key: 'diff' as const, label: t('workspace.filesDiffShort'), icon: FileDiff }];
    const options: Array<{ key: FileMode; label: string; icon: typeof FileDiff }> = [
      { key: 'diff', label: t('workspace.filesDiffShort'), icon: FileDiff },
    ];
    if (!isMedia) options.push({ key: 'source', label: t('workspace.filesSource'), icon: FileCode });
    if (canPreview) options.push({ key: 'preview', label: t('workspace.filesPreview'), icon: Eye });
    return options;
  }, [canPreview, isDeleted, isMedia, selectedPath, t]);

  const selectedAdditions = diff?.additions ?? selectedFile?.additions ?? 0;
  const selectedDeletions = diff?.deletions ?? selectedFile?.deletions ?? 0;
  const branchLabel = gitSnapshot?.is_repo
    ? gitSnapshot.branch || gitSnapshot.sha?.slice(0, 7) || null
    : null;
  const gitErrorMessage = gitSnapshot && !gitSnapshot.is_repo ? gitSnapshot.error || t('workspace.changesGitUnavailable') : null;
  const listVisible = compact ? !selectedPath : selectedPath ? showList : true;
  const previewVisible = compact ? Boolean(selectedPath) : true;
  const isChangesEmpty = scope === 'changes' && sourceCounts.total === 0;

  const isUnchangedInBrowse = scope === 'browse' && !selectedFile;
  const selectedDirectory = selectedPath ? dirnameOf(selectedPath) : '';
  const revealDirectory = (directory: string) => {
    setReveal((current) => ({ directory, revision: current.revision + 1 }));
    if (compact) setSelectedPath(null);
    else setShowList(true);
  };

  const previewHeader = selectedPath ? (
    <div className="ccem-preview-header">
      {compact ? (
        <Button
          variant="ghost"
          size="icon"
          className="ccem-side-icon-button h-8 w-8"
          aria-label={t('workspace.changesBackToList')}
          title={t('workspace.changesBackToList')}
          onClick={() => setSelectedPath(null)}
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="icon"
          className="ccem-side-icon-button h-8 w-8"
          aria-label={t('workspace.filesToggleList')}
          aria-pressed={showList}
          title={t('workspace.filesToggleList')}
          onClick={() => setShowList(!showList)}
        >
          <PanelLeft className="h-4 w-4" />
        </Button>
      )}
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[13px] font-semibold text-foreground" title={selectedPath}>{basename(selectedPath)}</span>
          {selectedMark?.letter === 'A' ? (
            <span className="shrink-0 rounded-full bg-success/10 px-1.5 py-px text-[10px] font-medium text-success">{t('workspace.changesNewFile')}</span>
          ) : isDeleted ? (
            <span className="shrink-0 rounded-full bg-destructive/10 px-1.5 py-px text-[10px] font-medium text-destructive">{t('workspace.changesDeletedFile')}</span>
          ) : null}
        </p>
        <p className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
          {scope === 'browse' ? (
            <button
              type="button"
              onClick={() => revealDirectory(selectedDirectory)}
              className="min-w-0 truncate rounded-sm transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              title={selectedDirectory || projectName}
            >
              {selectedDirectory || projectName}
            </button>
          ) : (
            <span className="min-w-0 truncate" title={selectedDirectory || projectName}>{selectedDirectory || projectName}</span>
          )}
          <FileStat additions={selectedAdditions} deletions={selectedDeletions} />
        </p>
      </div>
      {scope === 'browse' ? (
        <div className="ccem-side-segments" role="group" aria-label={t('workspace.filesView')}>
          {modeOptions.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              aria-pressed={mode === key}
              aria-label={label}
              title={label}
              onClick={() => void selectFile(selectedPath, key)}
              className={cn('ccem-side-segment', key === 'diff' && isUnchangedInBrowse && mode !== 'diff' && 'opacity-55')}
            >
              <Icon className="h-3.5 w-3.5" />
              {/* Only the active view carries a label; the rest stay icon-only to leave room for the filename. */}
              {!compact && mode === key ? <span>{label}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
      <Button
        variant="ghost"
        size="icon"
        className="ccem-side-icon-button h-7 w-7"
        aria-label={t('workspace.filesRefreshPreview')}
        title={t('workspace.filesRefreshPreview')}
        onClick={() => { if (diff?.commit) void loadCommitDiff(); else void selectFile(selectedPath, mode); }}
      >
        <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
      </Button>
      {scope === 'changes' && fileLinks ? (
        <Button
          variant="ghost"
          size="icon"
          className="ccem-side-icon-button h-7 w-7"
          aria-label={t('workspace.viewInBrowse')}
          title={t('workspace.viewInBrowse')}
          onClick={() => openSourceInBrowse(selectedPath)}
        >
          <Eye className="h-3.5 w-3.5" />
        </Button>
      ) : null}
      <WorkspaceOpenWithButton path={selectedPath} compact={compact} onOpen={(appId) => void openInEditor(selectedPath, appId)} />
    </div>
  ) : null;

  return (
    <div ref={rootRef} data-review-page="files" data-changes-layout={compact ? 'compact' : 'split'} className="flex min-h-0 flex-1 flex-col">
      {!externalScope ? (
        <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border-subtle/50 px-2">
          <button
            type="button"
            aria-pressed={scope === 'changes'}
            onClick={() => setInternalScope('changes')}
            className={cn('rounded px-2 py-1 text-[11px]', scope === 'changes' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:text-foreground')}
          >
            {t('workspace.sidePanelChanges')} {sourceCounts.total}
          </button>
          <button
            type="button"
            aria-pressed={scope === 'browse'}
            onClick={() => setInternalScope('browse')}
            className={cn('rounded px-2 py-1 text-[11px]', scope === 'browse' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:text-foreground')}
          >
            {t('workspace.scopeBrowseShort')}
          </button>
          <Button
            variant="ghost"
            size="icon"
            className="ml-auto h-6 w-6"
            aria-label={t('workspace.reviewRefresh')}
            disabled={isRefreshingGit}
            onClick={onRefreshGit}
          >
            <RefreshCw className={cn('h-3 w-3', isRefreshingGit && 'animate-spin')} />
          </Button>
        </div>
      ) : null}

      {isChangesEmpty ? (
        <div className="ccem-side-empty">
          <div className="ccem-side-empty-art" aria-hidden="true"><i /><i /><i /><i /></div>
          <p className="text-[13px] font-medium text-foreground">{t('workspace.changesEmptyTitle')}</p>
          <p className="max-w-[260px] text-xs leading-relaxed text-muted-foreground">{t('workspace.changesEmptyBody')}</p>
          {onRefreshGit ? (
            <Button variant="ghost" size="sm" className="ccem-side-icon-button mt-1 h-8 gap-1.5 bg-foreground/[0.05] px-3 text-xs" onClick={onRefreshGit}>
              <RefreshCw className={cn('h-3.5 w-3.5', isRefreshingGit && 'animate-spin')} />
              {t('workspace.changesCheckAgain')}
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* Stays mounted behind a preview so going back finds the same folders and scroll position. */}
          <div className={cn(
            'min-h-0 shrink-0 flex-col',
            listVisible ? 'flex' : 'hidden',
            compact ? 'w-full' : 'w-[clamp(240px,34%,340px)] border-r border-border-subtle/60',
          )}>
            {scope === 'changes' ? (
              <WorkspaceChangesList
                files={model.changedFiles}
                visibleFiles={filteredChanges}
                counts={sourceCounts}
                stats={gitStats}
                projectName={projectName}
                branchLabel={branchLabel}
                gitErrorMessage={gitErrorMessage}
                sourceFilter={sourceFilter}
                onSourceFilterChange={setSourceFilter}
                query={query}
                onQueryChange={setQuery}
                selectedPath={selectedPath}
                onSelect={(path) => void selectFile(path)}
                onRefresh={onRefreshGit}
                isRefreshing={isRefreshingGit}
              />
            ) : (
              <WorkspaceFileTree
                workingDir={session.project_dir}
                projectName={projectName}
                changedFileByPath={changedFileByPath}
                selectedPath={selectedPath}
                reveal={reveal}
                active={scope === 'browse'}
                onSelect={(path) => void selectFile(path)}
              />
            )}
          </div>

          {previewVisible ? (
            <div key={compact ? selectedPath : 'preview'} className={cn('flex min-w-0 flex-1 flex-col', compact && 'ccem-preview-enter w-full')}>
              {previewHeader}
              {selectedPath ? (
                <ScrollArea className="min-h-0 flex-1">
                  {mode === 'diff' ? (
                    <DiffPreview
                      diff={diff}
                      loading={loading}
                      error={error}
                      onViewSource={scope === 'changes'
                        ? sidePanel || fileLinks ? () => openSourceInBrowse(selectedPath) : undefined
                        : isMedia ? undefined : () => void selectFile(selectedPath, 'source')}
                      sourceLabel={scope === 'changes' ? t('workspace.viewInBrowse') : t('workspace.filesSource')}
                      onViewCommitDiff={scope === 'changes' ? () => void loadCommitDiff() : undefined}
                      emptyLabel={scope === 'changes' ? t('workspace.reviewNoWorkingDiff') : undefined}
                    />
                  ) : isMedia ? (
                    <MediaPreview preview={mediaPreview} loading={loading} error={error} />
                  ) : loading ? (
                    <div role="status" aria-label={t('workspace.reviewLoading')} className="space-y-3 p-5">
                      {[52, 78, 64, 40, 70].map((width, index) => (
                        <div key={index} className="ccem-side-skeleton" style={{ width: `${width}%`, animationDelay: `${index * 70}ms` }} />
                      ))}
                    </div>
                  ) : error ? (
                    <p role="alert" className="p-4 text-xs text-destructive">{error}</p>
                  ) : textPreview?.is_binary ? (
                    <p className="p-4 text-xs text-muted-foreground">{t('workspace.reviewBinaryUnavailable')}</p>
                  ) : textPreview ? (
                    <>
                      {textPreview.truncated ? <p className="p-3 text-xs text-warning">{t('workspace.filesTruncated')}</p> : null}
                      {mode === 'preview' && isMarkdownPath(selectedPath) ? (
                        <WorkspaceFileLinkContext.Provider value={fileLinks ? { ...fileLinks, documentPath: selectedPath } : null}>
                          <div data-ccem-markdown-preview className="p-5">
                            <MarkdownRenderer content={textPreview.content} codeTone="reading" />
                          </div>
                        </WorkspaceFileLinkContext.Provider>
                      ) : (
                        <WorkspaceSourceView content={textPreview.content} />
                      )}
                    </>
                  ) : null}
                </ScrollArea>
              ) : (
                <div className="ccem-side-empty">
                  <FileDiff className="h-6 w-6 text-muted-foreground/40" />
                  <p className="text-xs text-muted-foreground">{t(scope === 'changes' ? 'workspace.reviewSelectFile' : 'workspace.filesSelectPreview')}</p>
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
