import { Fragment, createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type PointerEventHandler, type ReactNode } from 'react';
import { Bot, FileDiff, FolderSearch, Globe, X } from '@/lib/lucide-react';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/locales';
import { cn } from '@/lib/utils';
import { SIDE_PANEL_MAX_SHARE, SIDE_PANEL_MIN_WIDTH } from './browserPanelLayout';
import type { SidePanelMotion } from './useSidePanelWindow';

export type WorkspaceSideTab = 'browser' | 'changes' | 'browse' | 'agents';
export type WorkspaceSideFileMode = 'preview' | 'source' | 'diff';

export function isFileTab(tab: WorkspaceSideTab | null): tab is 'changes' | 'browse' {
  return tab === 'changes' || tab === 'browse';
}

interface SidePanelSelection {
  tab: WorkspaceSideTab | null;
  filePath?: string;
  fileMode?: WorkspaceSideFileMode;
  /** Per-tab requested file, so switching tabs never re-opens another tab's file. */
  filePaths?: Partial<Record<WorkspaceSideTab, string>>;
  fileModes?: Partial<Record<WorkspaceSideTab, WorkspaceSideFileMode>>;
  /** Tab shown before the panel was closed, so reopening returns there. */
  lastTab?: WorkspaceSideTab;
  revision: number;
}
export interface WorkspaceSidePanelController extends SidePanelSelection {
  ownerKey: string;
  target: HTMLDivElement | null;
  setTarget: (element: HTMLDivElement | null) => void;
  open: (tab: WorkspaceSideTab, filePath?: string, owner?: string, fileMode?: WorkspaceSideFileMode) => () => void;
  revealBrowser: (owner: string) => () => void;
  close: () => void;
}
export const WorkspaceSidePanelContext = createContext<WorkspaceSidePanelController | null>(null);
export const useWorkspaceSidePanel = () => useContext(WorkspaceSidePanelContext);

export function useWorkspaceSidePanelController(ownerKey: string, browserVisible: boolean): WorkspaceSidePanelController {
  const [selections, setSelections] = useState<Record<string, SidePanelSelection>>({});
  const selectionsRef = useRef(selections);
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const selection = selections[ownerKey];
  const tab = selection ? selection.tab : browserVisible ? 'browser' : null;
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const open = useCallback((nextTab: WorkspaceSideTab, filePath?: string, owner = ownerKey, fileMode?: WorkspaceSideFileMode) => {
    const previous = selectionsRef.current[owner];
    const filePaths = { ...(previous?.filePaths ?? {}) };
    const fileModes = { ...(previous?.fileModes ?? {}) };
    if (filePath !== undefined) {
      filePaths[nextTab] = filePath;
      if (fileMode !== undefined) fileModes[nextTab] = fileMode;
      else delete fileModes[nextTab];
    }
    // A requested file belongs to the tab it opened in. Switching tabs restores
    // that tab's own file instead of re-opening the other tab's selection.
    const next = {
      tab: nextTab,
      filePath: filePaths[nextTab],
      fileMode: filePaths[nextTab] !== undefined ? fileModes[nextTab] : undefined,
      filePaths,
      fileModes,
      revision: (previous?.revision ?? 0) + 1,
    };
    selectionsRef.current = { ...selectionsRef.current, [owner]: next };
    setSelections(selectionsRef.current);
    return () => {
      if (selectionsRef.current[owner] !== next) return;
      const restored = { ...selectionsRef.current };
      if (previous) restored[owner] = previous;
      else delete restored[owner];
      selectionsRef.current = restored;
      setSelections(restored);
    };
  }, [ownerKey]);
  const revealBrowser = useCallback((owner: string) => {
    if (selectionsRef.current[owner]?.tab === 'browser') return () => {};
    return open('browser', undefined, owner);
  }, [open]);
  const close = useCallback(() => {
    const previous = selectionsRef.current[ownerKey];
    const lastTab = tabRef.current ?? previous?.lastTab;
    selectionsRef.current = { ...selectionsRef.current, [ownerKey]: { ...previous, tab: null, lastTab, revision: (previous?.revision ?? 0) + 1 } };
    setSelections(selectionsRef.current);
  }, [ownerKey]);
  return useMemo(() => ({
    ownerKey, tab, filePath: selection?.filePath, fileMode: selection?.fileMode, lastTab: selection?.lastTab, revision: selection?.revision ?? 0,
    target, setTarget, open, revealBrowser, close,
  }), [ownerKey, tab, selection, target, open, revealBrowser, close]);
}

export function WorkspaceSidePanel({ controller, width, motion = null, onResizeStart, onSelectBrowser, onCloseBrowser, changeCount, children }: {
  controller: WorkspaceSidePanelController;
  /** Preferred width in CSS pixels; the layout caps it at its share of the window. */
  width: number;
  /** Set while the window frame is moving: hold this width instead. */
  motion?: SidePanelMotion | null;
  onResizeStart: PointerEventHandler<HTMLDivElement>;
  onSelectBrowser: () => void;
  /** Set while a page is open: ends the page, unlike closing the panel, which keeps it. */
  onCloseBrowser?: () => void;
  changeCount?: number;
  children: ReactNode;
}) {
  const { t } = useLocale();
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);
  const tab = controller.tab;
  const tabs: { key: WorkspaceSideTab; icon: typeof Globe; label: string; count?: number }[] = [
    { key: 'browser', icon: Globe, label: t('workspace.sidePanelBrowser') },
    { key: 'changes', icon: FileDiff, label: t('workspace.sidePanelChanges'), count: changeCount },
    { key: 'browse', icon: FolderSearch, label: t('workspace.scopeBrowseShort') },
    { key: 'agents', icon: Bot, label: t('workspace.sidePanelAgents') },
  ];

  // The thumb follows the selected tab, whose width depends on language, count and panel width.
  useLayoutEffect(() => {
    const list = tabListRef.current;
    if (!list || !tab) {
      setThumb(null);
      return undefined;
    }
    const measure = () => {
      const active = list.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!active || active.offsetWidth === 0) return;
      const next = { left: active.offsetLeft, width: active.offsetWidth };
      setThumb((current) => (current?.left === next.left && current.width === next.width ? current : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    list.querySelectorAll('[role="tab"]').forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [tab]);

  const selectTab = (key: WorkspaceSideTab) => {
    if (key === 'browser') onSelectBrowser();
    else controller.open(key);
  };

  return (
    <aside
      data-ccem-workspace-side-panel={tab ?? 'closed'}
      data-side-panel-motion={motion ? 'true' : undefined}
      className={cn('ccem-side-panel relative min-h-0 shrink-0 flex-col pb-3 pr-3', tab ? 'flex' : 'hidden')}
      style={motion
        ? { flex: `0 0 ${motion.panel}px` }
        : { flex: `0 0 ${width}px`, minWidth: SIDE_PANEL_MIN_WIDTH, maxWidth: `max(${SIDE_PANEL_MIN_WIDTH}px, ${SIDE_PANEL_MAX_SHARE * 100}%)` }}
    >
      <div data-ccem-side-panel-resize-handle className="ccem-side-panel-resize" onPointerDown={onResizeStart} />
      <header data-tauri-drag-region className="ccem-side-panel-header">
        <div
          ref={tabListRef}
          className="ccem-side-tabs"
          role="tablist"
          aria-label={t('workspace.sidePanelTitle')}
          onKeyDown={(event) => {
            const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
            if (!step) return;
            event.preventDefault();
            const index = tabs.findIndex(({ key }) => key === tab);
            const next = (index + step + tabs.length) % tabs.length;
            tabListRef.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
            selectTab(tabs[next].key);
          }}
        >
          {thumb ? (
            <span
              aria-hidden="true"
              className="ccem-side-tab-thumb"
              style={{ width: thumb.width, transform: `translateX(${thumb.left}px)` }}
            />
          ) : null}
          {tabs.map(({ key, icon: Icon, label, count }) => {
            // Only on the open tab, so that switching to it can never close the page.
            const closable = key === 'browser' && tab === key && onCloseBrowser;
            return <Fragment key={key}><button
              type="button"
              role="tab"
              aria-selected={tab === key}
              tabIndex={tab === key ? 0 : -1}
              title={label}
              onClick={() => selectTab(key)}
              className="ccem-side-tab"
              data-closable={closable ? 'true' : undefined}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="ccem-side-tab-label">{label}</span>
              {count !== undefined && count > 0 && <span className="ccem-side-tab-count">{count}</span>}
            </button>
            {closable ? (
              <button
                type="button"
                data-ccem-browser-page-close
                className="ccem-side-tab-close"
                aria-label={t('workspace.browserPageClose')}
                title={t('workspace.browserPageClose')}
                onClick={onCloseBrowser}
              >
                <X className="h-3 w-3" />
              </button>
            ) : null}</Fragment>;
          })}
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="ccem-side-icon-button ml-auto h-8 w-8"
          aria-label={t('workspace.sidePanelClose')}
          title={t('workspace.sidePanelClose')}
          onClick={controller.close}
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      </header>
      <div className="ccem-side-panel-card">
        <div
          ref={controller.setTarget}
          data-ccem-side-panel-content
          role="region"
          aria-label={t(tab === 'agents' ? 'workspace.reviewSubagents' : 'workspace.sidePanelFiles')}
          className={cn('min-h-0 flex-1 flex-col', isFileTab(tab) || tab === 'agents' ? 'flex' : 'hidden')}
        />
        {children}
      </div>
    </aside>
  );
}
