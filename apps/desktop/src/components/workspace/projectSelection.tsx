import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, X } from '@/lib/lucide-react';
import type { ProjectNode } from './workspaceProjectTreeModel';

export interface ProjectSelection {
  /** Selected nodes in sidebar order; projects that left the sidebar drop out. */
  nodes: ProjectNode[];
  isActive: boolean;
  has: (project: string) => boolean;
  toggle: (project: string) => void;
  /** Shift+click: add everything between the last toggled project and this one. */
  extendTo: (project: string) => void;
  clear: () => void;
}

const EMPTY_SELECTION: ReadonlySet<string> = new Set();

export function useProjectSelection(projectNodes: ProjectNode[]): ProjectSelection {
  const [selected, setSelected] = useState(EMPTY_SELECTION);
  const anchorRef = useRef<string | null>(null);

  const nodes = useMemo(
    () => projectNodes.filter((node) => selected.has(node.project)),
    [projectNodes, selected],
  );
  const isActive = nodes.length > 0;

  const clear = useCallback(() => {
    anchorRef.current = null;
    setSelected(EMPTY_SELECTION);
  }, []);

  const toggle = useCallback((project: string) => {
    anchorRef.current = project;
    setSelected((previous) => {
      const next = new Set(previous);
      if (!next.delete(project)) next.add(project);
      return next;
    });
  }, []);

  const extendTo = useCallback((project: string) => {
    const order = projectNodes.map((node) => node.project);
    const target = order.indexOf(project);
    if (target === -1) return;
    const anchor = anchorRef.current ? order.indexOf(anchorRef.current) : -1;
    const start = anchor === -1 ? target : anchor;
    const range = order.slice(Math.min(start, target), Math.max(start, target) + 1);
    if (anchor === -1) anchorRef.current = project;
    setSelected((previous) => new Set([...previous, ...range]));
  }, [projectNodes]);

  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // An open menu claims Escape first, and text fields keep their own.
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, [contenteditable="true"]')) return;
      clear();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [clear, isActive]);

  return useMemo(() => {
    const keys = new Set(nodes.map((node) => node.project));
    return { nodes, isActive, has: (project) => keys.has(project), toggle, extendTo, clear };
  }, [clear, extendTo, isActive, nodes, toggle]);
}

/** Takes over the sidebar footer while projects are selected. */
export function ProjectSelectionBar({
  projectCount,
  sessionCount,
  onArchive,
  onClear,
  t,
}: {
  projectCount: number;
  sessionCount: number;
  onArchive?: () => void;
  onClear: () => void;
  t: (key: string) => string;
}) {
  return (
    <div
      data-testid="project-selection-bar"
      className="flex shrink-0 items-center gap-1 border-t border-border-subtle/30 px-2 py-1.5"
    >
      <span className="min-w-0 flex-1 truncate px-1 text-2xs tabular-nums text-foreground/80">
        {t('workspace.selectedProjects').replace('{count}', String(projectCount))}
      </span>
      {onArchive && (
        <button
          type="button"
          onClick={onArchive}
          disabled={sessionCount === 0}
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-primary/10 px-2 text-[11px] font-medium text-primary transition-colors hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/30 disabled:pointer-events-none disabled:opacity-50"
        >
          <Archive className="h-3 w-3" />
          {t('workspace.archiveSelection').replace('{count}', String(sessionCount))}
        </button>
      )}
      <button
        type="button"
        onClick={onClear}
        aria-label={t('workspace.clearSelection')}
        title={t('workspace.clearSelection')}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/30"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
