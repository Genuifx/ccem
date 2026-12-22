import { memo, useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import {
  Brain,
  Check,
  ChevronRight,
  Gauge,
  Lock,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
  ShieldOff,
  Sparkles,
} from '@/lib/lucide-react';
import { Antigravity } from '@/lib/providerIcons';
import { ModelIcon } from '@/components/history/ModelIcon';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from '@/components/ui/select';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import { PERMISSION_PRESETS } from '@ccem/core/browser';
import type { PermissionModeName } from '@ccem/core/browser';
import type { Environment } from '@/store';
import { resolveEnvironmentIconHint } from '@/components/workspace/sessionTreeIcons';
import { filterRuntimeEnvironments } from '@/lib/enabledEnvironments';
import {
  resolveAgyEffortLevels,
  resolveAgyModelsForControl,
  type AgyModelCatalogItem,
} from '@/lib/agy-runtime';
import type { RuntimeConfigOptionsState } from '@/lib/tauri-ipc';
import { EffortSlider } from '@/components/workspace/EffortSlider';
import { clampEffortToSupportedLevels } from '@/components/workspace/workspaceSessionPreferences';
import {
  getWorkspacePermissionModeDisplayName,
  normalizeWorkspacePermissionModeName,
  type WorkspacePermissionModeName,
} from '@/components/workspace/workspacePermissionModes';

export type EffortLevel = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export const normalizePermissionModeName = normalizeWorkspacePermissionModeName;

const CLAUDE_EFFORT_LEVELS: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const CODEX_EFFORT_LEVELS: EffortLevel[] = ['minimal', 'low', 'medium', 'high', 'xhigh'];
const AGY_EFFORT_LEVELS: EffortLevel[] = ['low', 'medium', 'high', 'xhigh'];

const EFFORT_I18N_KEYS: Record<EffortLevel, string> = {
  minimal: 'workspace.effortMinimal',
  low: 'workspace.effortLow',
  medium: 'workspace.effortMedium',
  high: 'workspace.effortHigh',
  xhigh: 'workspace.effortXhigh',
  max: 'workspace.effortMax',
};

function getModeIcon(mode: WorkspacePermissionModeName): typeof Shield {
  const iconMap: Record<WorkspacePermissionModeName, typeof Shield> = {
    yolo: ShieldOff,
    auto: Sparkles,
    dev: ShieldCheck,
    readonly: ShieldBan,
    safe: ShieldAlert,
  };
  return iconMap[mode] || Shield;
}

function isRiskyPermissionMode(mode: WorkspacePermissionModeName) {
  return mode === 'yolo';
}

/** Aggregated main model behind the environment's "opus" tier — the card's primary line. */
function environmentOpusModelLabel(environment: Environment): string {
  return environment.defaultOpusModel || environment.runtimeModel || 'opus';
}

export function providerDisplayName(client: string) {
  if (client === 'codex') return 'Codex';
  if (client === 'agy') return 'Antigravity';
  if (client === 'opencode') return 'OpenCode';
  return 'Claude';
}

function EnvironmentLobeIcon({ hint, size = 14 }: { hint?: string; size?: number }) {
  return <ModelIcon model={hint} size={size} className="shrink-0" disableContrastBg />;
}

export interface ComposerControlsProps {
  provider: string;
  envName: string;
  permMode: WorkspacePermissionModeName;
  effort: EffortLevel;
  environments: Environment[];
  /** null = legacy all-enabled; string[] = explicit enable list */
  enabledEnvironments?: string[] | null;
  /** Exact routed-history resumes keep their frozen main environment. */
  environmentLocked?: boolean;
  /** Selected model id for direct-model providers (e.g. agy). */
  model?: string | null;
  /** Catalog of available Antigravity models. */
  agyModels?: AgyModelCatalogItem[];
  /** Whether the Antigravity model catalog is currently loading. */
  agyModelsLoading?: boolean;
  /** Authoritative live ACP config options (overrides static catalog when present). */
  liveConfigOptions?: RuntimeConfigOptionsState | null;
  onEnvChange: (envName: string) => void;
  onPermModeChange: (mode: PermissionModeName) => void;
  onEffortChange: (effort: EffortLevel) => void;
  onModelChange?: (model: string) => void;
  onRefreshAgyModels?: () => void;
}

// The live session view re-renders on every transcript poll; these menus only
// change with their own props, so let them skip those renders.
export const ComposerControls = memo(ComposerControlsView);

function ComposerControlsView({
  provider,
  envName,
  permMode,
  effort,
  environments,
  enabledEnvironments = null,
  environmentLocked = false,
  model = null,
  agyModels,
  agyModelsLoading = false,
  liveConfigOptions = null,
  onEnvChange,
  onPermModeChange,
  onEffortChange,
  onModelChange,
  onRefreshAgyModels,
}: ComposerControlsProps) {
  const { t } = useLocale();
  const normalizedPermMode = normalizeWorkspacePermissionModeName(permMode);
  const [permissionPreviewMode, setPermissionPreviewMode] = useState<WorkspacePermissionModeName>(
    normalizedPermMode,
  );
  const [permissionSelectOpen, setPermissionSelectOpen] = useState(false);
  const [envEffortOpen, setEnvEffortOpen] = useState(false);
  /**
   * Shared second-level panel: one container beside the menu that slides to
   * the hovered multi-env group and swaps its env list, instead of a separate
   * submenu per group.
   */
  const [envPanel, setEnvPanel] = useState<{ model: string; row: HTMLElement } | null>(null);
  const [envPanelBox, setEnvPanelBox] = useState<{ top: number; height: number } | null>(null);
  const envPanelInnerRef = useRef<HTMLDivElement>(null);
  const envPanelSwitchTimerRef = useRef<number | null>(null);
  const envPanelWasOpenRef = useRef(false);

  const clearEnvPanelSwitch = () => {
    if (envPanelSwitchTimerRef.current !== null) {
      window.clearTimeout(envPanelSwitchTimerRef.current);
      envPanelSwitchTimerRef.current = null;
    }
  };
  // Hover intent: once the panel is open, give a diagonal pointer path toward
  // it a beat before a row it crosses retargets the panel.
  const scheduleEnvPanel = (next: { model: string; row: HTMLElement } | null) => {
    clearEnvPanelSwitch();
    if (!envPanel || (next && next.model === envPanel.model)) {
      setEnvPanel(next);
      return;
    }
    envPanelSwitchTimerRef.current = window.setTimeout(() => {
      envPanelSwitchTimerRef.current = null;
      setEnvPanel(next);
    }, 90);
  };
  const focusEnvPanel = () => {
    requestAnimationFrame(() => {
      envEffortContentRef.current
        ?.querySelector<HTMLElement>('[data-env-panel] [role="menuitem"]:not([data-disabled])')
        ?.focus();
    });
  };

  useLayoutEffect(() => {
    const content = envEffortContentRef.current;
    const inner = envPanelInnerRef.current;
    if (!envPanel || !content || !inner) {
      envPanelWasOpenRef.current = false;
      setEnvPanelBox(null);
      return;
    }
    const contentTop = content.getBoundingClientRect().top;
    // The panel is border-box with its own padding + border; size it to the
    // list plus that chrome, or `overflow: hidden` clips the last row.
    const panelStyle = getComputedStyle(inner.parentElement!);
    const chrome = ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth']
      .reduce((sum, key) => sum + (parseFloat(panelStyle[key as 'paddingTop']) || 0), 0);
    const height = inner.offsetHeight + chrome;
    const rowTop = envPanel.row.getBoundingClientRect().top - contentTop - 4;
    const maxTop = window.innerHeight - 12 - contentTop - height;
    setEnvPanelBox({ top: Math.max(12 - contentTop, Math.min(rowTop, maxTop)), height });
  }, [envPanel]);
  useEffect(() => {
    if (envPanelBox) envPanelWasOpenRef.current = true;
  }, [envPanelBox]);
  useEffect(() => clearEnvPanelSwitch, []);
  const envEffortContentRef = useRef<HTMLDivElement>(null);

  // Long environment/model lists: land the current item in view on open instead
  // of always starting from the top.
  useEffect(() => {
    if (!envEffortOpen) return;
    const frame = requestAnimationFrame(() => {
      envEffortContentRef.current
        ?.querySelector('[data-current-env-group], [data-current-agy-model]')
        ?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [envEffortOpen]);

  useEffect(() => {
    if (!permissionSelectOpen) {
      setPermissionPreviewMode(normalizedPermMode);
    }
  }, [normalizedPermMode, permissionSelectOpen]);

  const permissionModes = useMemo(
    () => Object.keys(PERMISSION_PRESETS) as PermissionModeName[],
    [],
  );

  const selectableEnvironments = useMemo(
    () => filterRuntimeEnvironments(environments, enabledEnvironments, { currentEnv: envName }),
    [enabledEnvironments, envName, environments],
  );

  /** Two-level menu: level 1 groups every environment by its aggregated opus model. */
  const groupedEnvironments = useMemo(() => {
    const byModel = new Map<string, Environment[]>();
    for (const environment of selectableEnvironments) {
      const model = environmentOpusModelLabel(environment);
      const bucket = byModel.get(model);
      if (bucket) {
        bucket.push(environment);
      } else {
        byModel.set(model, [environment]);
      }
    }
    return [...byModel.entries()].map(([model, envs]) => ({ model, envs }));
  }, [selectableEnvironments]);

  const currentEnvironment = environments.find((e) => e.name === envName);
  const currentEnvironmentIconHint = resolveEnvironmentIconHint(currentEnvironment);
  const currentModel = currentEnvironment ? environmentOpusModelLabel(currentEnvironment) : null;
  const isCodexProvider = provider === 'codex';
  const isAgyProvider = provider === 'agy';
  const isEnvironmentLocked = isCodexProvider || environmentLocked;
  const environmentLockedBadge = isCodexProvider
    ? t('workspace.codexModelSelectorDisabledBadge')
    : t('workspace.historyRouterEnvLockedBadge');
  const environmentLockedHint = isCodexProvider
    ? t('workspace.codexModelSelectorDisabledHint')
    : t('workspace.historyRouterEnvLockedHint');
  const permissionPreview = {
    desc: t(`environments.permMode_${permissionPreviewMode}_desc`),
    detail: t(`environments.permMode_${permissionPreviewMode}_detail`),
  };

  const effectiveAgyModels = useMemo(
    () => (isAgyProvider
      ? resolveAgyModelsForControl({ catalog: agyModels ?? [], liveConfigOptions })
      : []),
    [agyModels, isAgyProvider, liveConfigOptions],
  );
  const selectedAgyModelId = isAgyProvider
    ? (model?.trim() || liveConfigOptions?.current_model || effectiveAgyModels[0]?.id || null)
    : null;
  const selectedAgyModel = isAgyProvider && selectedAgyModelId
    ? effectiveAgyModels.find((item) => item.id === selectedAgyModelId) ?? null
    : null;
  const agyEffortLevels = useMemo<EffortLevel[]>(() => {
    if (!isAgyProvider) return AGY_EFFORT_LEVELS;
    return resolveAgyEffortLevels(selectedAgyModelId, effectiveAgyModels, liveConfigOptions) as EffortLevel[];
  }, [effectiveAgyModels, isAgyProvider, liveConfigOptions, selectedAgyModelId]);

  const effortLevels = isCodexProvider
    ? CODEX_EFFORT_LEVELS
    : isAgyProvider
      ? agyEffortLevels
      : CLAUDE_EFFORT_LEVELS;
  const showEffortControl = effortLevels.length > 0;
  const displayEffort = showEffortControl
    ? clampEffortToSupportedLevels(effort, effortLevels)
    : effort;
  const agyTriggerLabel = selectedAgyModel?.name ?? selectedAgyModelId ?? 'Antigravity';
  const primaryTriggerLabel = isAgyProvider ? agyTriggerLabel : envName;
  const effortLabel = showEffortControl ? t(EFFORT_I18N_KEYS[displayEffort]) : null;
  const modelTriggerSummary = effortLabel
    ? `${primaryTriggerLabel} · ${effortLabel}`
    : primaryTriggerLabel;

  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 group-data-[compact]/composer-footer:gap-1">
      <DropdownMenu
        modal={false}
        open={envEffortOpen}
        onOpenChange={(open) => {
          // Reopen with the current env's group unfolded so the active pick is visible.
          if (!open) {
            clearEnvPanelSwitch();
            setEnvPanel(null);
          }
          setEnvEffortOpen(open);
        }}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-testid="composer-model-effort-trigger"
                aria-label={modelTriggerSummary}
                className={cn(
                  'flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-xl px-2.5 text-[12px] text-foreground',
                  'group-data-[narrow]/composer-footer:px-2',
                  'group-data-[compact]/composer-footer:gap-1 group-data-[compact]/composer-footer:bg-foreground/[0.045] group-data-[compact]/composer-footer:px-2 group-data-[compact]/composer-footer:ring-1 group-data-[compact]/composer-footer:ring-inset group-data-[compact]/composer-footer:ring-border/50',
                  // Transition colors/shadow only: animating layout props (padding,
                  // width) lets the compact/expanded swap get stuck mid-transition
                  // when the state flips before the composer is first painted.
                  'cursor-pointer outline-none transition-[background-color,box-shadow] duration-150',
                  'hover:bg-foreground/[0.05] group-data-[compact]/composer-footer:hover:bg-foreground/[0.08] focus:ring-2 focus:ring-primary/30',
                )}
              >
                <span
                  className={cn(
                    'flex min-w-0 items-center gap-1.5',
                    !isAgyProvider && isEnvironmentLocked && 'text-muted-foreground/65',
                  )}
                >
                  <span className={cn('flex shrink-0', !isAgyProvider && isEnvironmentLocked && 'opacity-45 grayscale')}>
                    {isAgyProvider
                      ? (selectedAgyModelId
                        ? <EnvironmentLobeIcon hint={selectedAgyModelId} />
                        : <Antigravity size="0.875rem" className="shrink-0" />)
                      : <EnvironmentLobeIcon hint={currentEnvironmentIconHint} />}
                  </span>
                  <span
                    className={cn(
                      'min-w-0 truncate group-data-[compact]/composer-footer:hidden',
                      isAgyProvider
                        ? 'max-w-[148px] group-data-[narrow]/composer-footer:max-w-[112px]'
                        : 'max-w-[112px] group-data-[narrow]/composer-footer:max-w-[92px]',
                    )}
                  >
                    {primaryTriggerLabel}
                  </span>
                  {!isAgyProvider && isEnvironmentLocked && (
                    <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-muted/50 text-muted-foreground group-data-[compact]/composer-footer:hidden">
                      <Lock className="h-2.5 w-2.5" />
                    </span>
                  )}
                </span>
                {showEffortControl ? (
                  <span className="inline-flex shrink-0 items-center gap-1 group-data-[narrow]/composer-footer:hidden">
                    <span className="text-muted-foreground/60 group-data-[compact]/composer-footer:hidden">·</span>
                    <Gauge className="h-3 w-3 shrink-0 text-muted-foreground" />
                    <span className="shrink-0 whitespace-nowrap text-muted-foreground group-data-[compact]/composer-footer:hidden">
                      {effortLabel}
                    </span>
                  </span>
                ) : (
                  <Brain
                    data-testid="composer-model-compact-glyph"
                    className="hidden h-3 w-3 shrink-0 text-muted-foreground group-data-[compact]/composer-footer:inline-flex"
                  />
                )}
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          {!envEffortOpen && (
            <TooltipContent side="top" className="max-w-[260px] text-[12px] leading-5">
              <div>{modelTriggerSummary}</div>
              {!isAgyProvider && isEnvironmentLocked && (
                <div className="mt-0.5 text-[11px] text-muted-foreground">
                  {environmentLockedHint}
                </div>
              )}
            </TooltipContent>
          )}
        </Tooltip>
        <DropdownMenuContent
          ref={envEffortContentRef}
          align="start"
          side="top"
          sideOffset={6}
          collisionPadding={12}
          // Never taller than the room Radix measured on the open side, so the
          // menu can't spill past the window edge; the env/model list absorbs it.
          className="flex max-h-[min(480px,var(--radix-dropdown-menu-content-available-height))] w-[340px] flex-col overflow-visible p-0"
        >
          {showEffortControl && (
            <div className="shrink-0 px-3 pt-2.5 pb-1">
              <div className="leading-4 text-2xs uppercase tracking-wider font-medium text-muted-foreground/70">
                {t('workspace.effortLabel')}
              </div>
              <EffortSlider
                levels={effortLevels}
                labels={effortLevels.map((level) => t(EFFORT_I18N_KEYS[level]))}
                value={displayEffort}
                onChange={onEffortChange}
                ariaLabel={t('workspace.effortLabel')}
              />
            </div>
          )}
          {isAgyProvider && (
            <>
              {showEffortControl && <DropdownMenuSeparator className="mx-3 my-1 shrink-0" />}
              <div
                className={cn(
                  'flex shrink-0 items-center justify-between gap-3 px-3 text-2xs uppercase tracking-wider font-medium text-muted-foreground/70',
                  showEffortControl ? 'py-1.5' : 'pt-2.5 pb-1.5',
                )}
              >
                <span>{t('workspace.modelLabel')}</span>
                {onRefreshAgyModels && (
                  <button
                    type="button"
                    aria-label={t('workspace.agyModelsRefresh')}
                    title={t('workspace.agyModelsRefresh')}
                    disabled={agyModelsLoading}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onRefreshAgyModels();
                    }}
                    className="inline-flex h-5 w-5 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-50"
                  >
                    <RefreshCw className={cn('h-3 w-3', agyModelsLoading && 'animate-spin')} />
                  </button>
                )}
              </div>
              {effectiveAgyModels.length === 0 ? (
                <p className="mx-2.5 mb-2.5 rounded-lg border border-border/60 bg-muted/25 px-2.5 py-2 text-[11px] leading-4 text-muted-foreground">
                  {t(agyModelsLoading ? 'workspace.agyModelsLoading' : 'workspace.agyModelsEmpty')}
                </p>
              ) : (
                <ScrollArea
                  type="always"
                  data-ccem-composer-agy-model-scroll
                  className="ccem-overlay-scroll flex min-h-0 max-h-[320px] flex-1 flex-col"
                  viewportClassName="min-h-0 flex-1"
                >
                  <div className="px-1.5 pb-1.5">
                    {effectiveAgyModels.map((item) => {
                      const isSelected = selectedAgyModelId === item.id;
                      return (
                        <DropdownMenuItem
                          key={item.id}
                          data-agy-model-option={item.id}
                          data-current-agy-model={isSelected || undefined}
                          onSelect={() => onModelChange?.(item.id)}
                          className={cn(
                            'h-8 cursor-pointer gap-2.5 rounded-lg px-2 text-[12.5px] leading-none',
                            'text-foreground/85 transition-colors',
                            'hover:bg-foreground/[0.05] focus:bg-foreground/[0.05] data-[highlighted]:bg-foreground/[0.05]',
                            isSelected && 'bg-primary/[0.07] hover:bg-primary/[0.1] focus:bg-primary/[0.1] data-[highlighted]:bg-primary/[0.1]',
                          )}
                        >
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                            <EnvironmentLobeIcon hint={item.id} size={16} />
                          </span>
                          <span
                            className={cn(
                              'min-w-0 flex-1 truncate',
                              isSelected && 'font-medium text-primary',
                            )}
                          >
                            {item.name}
                          </span>
                          {isSelected && (
                            <Check className="h-3.5 w-3.5 shrink-0 text-primary" />
                          )}
                        </DropdownMenuItem>
                      );
                    })}
                  </div>
                </ScrollArea>
              )}
            </>
          )}
          {!isAgyProvider && (
            <>
              <DropdownMenuSeparator className="mx-3 my-1 shrink-0" />
              <div className="flex shrink-0 items-center justify-between gap-3 px-3 py-1.5 text-2xs uppercase tracking-wider font-medium text-muted-foreground/70">
                <span>{t('workspace.environmentLabel')}</span>
                {isEnvironmentLocked && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-muted/35 px-1.5 py-0.5 normal-case tracking-normal text-muted-foreground">
                    <Lock className="h-2.5 w-2.5" />
                    {environmentLockedBadge}
                  </span>
                )}
              </div>
              {isEnvironmentLocked && (
                <p className="mx-2.5 mb-1.5 shrink-0 rounded-lg border border-border/60 bg-muted/25 px-2.5 py-2 text-[11px] leading-4 text-muted-foreground">
                  {environmentLockedHint}
                </p>
              )}
              <ScrollArea
                type="always"
                data-ccem-composer-environment-scroll
                // Flex chain (content → root → viewport) lets the list shrink to
                // whatever height the effort header leaves, then scroll.
                className="ccem-overlay-scroll flex min-h-0 max-h-[320px] flex-1 flex-col"
                viewportClassName="min-h-0 flex-1"
                // The anchored panel can't follow a scrolling row; drop it instead.
                onScrollCapture={() => {
                  if (envPanel) {
                    clearEnvPanelSwitch();
                    setEnvPanel(null);
                  }
                }}
              >
                <div className="px-1.5 pb-1.5">
                  {groupedEnvironments.map((group) => {
                    const isCurrentGroup = currentModel === group.model;
                    const groupIconEnv = group.envs.find((e) => e.name === envName) || group.envs[0];
                    const isPanelOpen = envPanel?.model === group.model;
                    const openPanel = (row: HTMLElement) => {
                      clearEnvPanelSwitch();
                      setEnvPanel({ model: group.model, row });
                      focusEnvPanel();
                    };
                    // Every model row opens the shared env panel, even with a single
                    // env, so the list stays one uniform column of models.
                    return (
                      <DropdownMenuItem
                        key={group.model}
                        data-current-env-group={isCurrentGroup || undefined}
                        data-env-group-row={group.model}
                        aria-haspopup="menu"
                        aria-expanded={isPanelOpen}
                        onFocus={(event) => {
                          scheduleEnvPanel({ model: group.model, row: event.currentTarget });
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'ArrowRight') {
                            event.preventDefault();
                            openPanel(event.currentTarget);
                          }
                        }}
                        onSelect={(event) => {
                          event.preventDefault();
                          openPanel(event.currentTarget as HTMLElement);
                        }}
                        className={cn(
                          'h-8 cursor-pointer gap-2.5 rounded-lg px-2 text-[12.5px] leading-none',
                          'text-foreground/85 transition-colors',
                          'hover:bg-foreground/[0.05] focus:bg-foreground/[0.05] data-[highlighted]:bg-foreground/[0.05]',
                          isCurrentGroup && 'bg-primary/[0.07] hover:bg-primary/[0.1] focus:bg-primary/[0.1] data-[highlighted]:bg-primary/[0.1]',
                          isPanelOpen && !isCurrentGroup && 'bg-foreground/[0.06]',
                          isEnvironmentLocked && 'opacity-70',
                        )}
                      >
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                          <EnvironmentLobeIcon
                            hint={resolveEnvironmentIconHint(groupIconEnv)}
                            size={16}
                          />
                        </span>
                        <span
                          className={cn(
                            'min-w-0 flex-1 truncate',
                            isCurrentGroup && 'font-medium text-primary',
                          )}
                        >
                          {group.model}
                        </span>
                        <ChevronRight
                          className={cn(
                            'h-3.5 w-3.5 shrink-0 transition-colors',
                            isPanelOpen ? 'text-foreground/70' : 'text-muted-foreground/40',
                          )}
                        />
                      </DropdownMenuItem>
                    );
                  })}
                </div>
              </ScrollArea>
            </>
          )}
          {(() => {
            const group = envPanel
              ? groupedEnvironments.find((candidate) => candidate.model === envPanel.model)
              : null;
            if (!group) return null;
            return (
              <div
                data-env-panel
                role="group"
                aria-label={group.model}
                onPointerEnter={clearEnvPanelSwitch}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowLeft') {
                    event.preventDefault();
                    event.stopPropagation();
                    envPanel?.row.focus();
                  }
                }}
                className={cn(
                  'absolute left-[calc(100%+6px)] z-10 w-[248px] overflow-hidden rounded-xl p-1',
                  // Phones have no room beside the menu: float over the list.
                  'max-sm:left-3 max-sm:right-3 max-sm:w-auto',
                  'frosted-panel glass-noise shadow-dialog',
                  'animate-in fade-in-0 slide-in-from-left-1 duration-150',
                  !envPanelBox && 'invisible',
                )}
                style={{
                  // Inline: `.frosted-panel` declares position: relative.
                  position: 'absolute',
                  top: envPanelBox?.top ?? 0,
                  height: envPanelBox?.height,
                  // Slide/resize between groups only. The first placement must be
                  // `none`, not unset: `.frosted-panel` transitions `all`, which
                  // would animate `top` from 0 and flash in from the menu top.
                  transition: envPanelWasOpenRef.current
                    ? 'top 220ms cubic-bezier(0.22, 1, 0.36, 1), height 220ms cubic-bezier(0.22, 1, 0.36, 1)'
                    : 'none',
                }}
              >
                <div ref={envPanelInnerRef}>
                  <div key={group.model} className="animate-in fade-in-0 duration-200">
                    {group.envs.map((environment) => {
                      // Model lineup under the env name: opus · sonnet · haiku,
                      // deduped (sonnet often aliases opus) and skipping gaps.
                      const modelLine = [
                        environment.defaultOpusModel,
                        environment.defaultSonnetModel,
                        environment.defaultHaikuModel,
                      ]
                        .filter((model, index, all): model is string => !!model && all.indexOf(model) === index)
                        .join(' · ');
                      const isActiveEnv = environment.name === envName;
                      return (
                        <DropdownMenuItem
                          key={environment.name}
                          disabled={isEnvironmentLocked}
                          onSelect={() => onEnvChange(environment.name)}
                          className={cn(
                            'h-auto cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[12px]',
                            'hover:bg-foreground/[0.05] focus:bg-foreground/[0.05] data-[highlighted]:bg-foreground/[0.05]',
                            isActiveEnv && 'bg-primary/[0.07] hover:bg-primary/[0.1] focus:bg-primary/[0.1] data-[highlighted]:bg-primary/[0.1]',
                          )}
                        >
                          <span className="min-w-0 flex-1">
                            <span
                              className={cn(
                                'block truncate leading-4',
                                isActiveEnv ? 'font-medium text-primary' : 'text-foreground/85',
                              )}
                            >
                              {environment.name}
                            </span>
                            {modelLine && (
                              <span
                                className={cn(
                                  'mt-0.5 block truncate text-[10px] leading-3',
                                  isActiveEnv ? 'text-primary/60' : 'text-muted-foreground/60',
                                )}
                              >
                                {modelLine}
                              </span>
                            )}
                          </span>
                          <span className="flex w-3.5 shrink-0 justify-center">
                            {isActiveEnv && <Check className="h-3.5 w-3.5 text-primary" />}
                          </span>
                        </DropdownMenuItem>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })()}
        </DropdownMenuContent>
      </DropdownMenu>

      <Select
        value={normalizedPermMode}
        open={permissionSelectOpen}
        onOpenChange={(open) => {
          setPermissionSelectOpen(open);
          if (open) {
            setPermissionPreviewMode(normalizedPermMode);
          }
        }}
        onValueChange={(value) => {
          const mode = value as PermissionModeName;
          onPermModeChange(mode);
          setPermissionPreviewMode(mode);
        }}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <SelectTrigger
              variant="plain"
              data-testid="composer-permission-trigger"
              aria-label={getWorkspacePermissionModeDisplayName(normalizedPermMode)}
              className={cn(
                'h-8 w-8 min-w-0 shrink-0 justify-center rounded-xl p-0 text-[12px] text-foreground',
                'hover:bg-foreground/[0.05]',
                '[&>svg]:hidden',
                // Narrow the shared SelectTrigger's transition-all to colors/shadow
                // so layout properties never animate or get stuck.
                'transition-[background-color,box-shadow]',
                isRiskyPermissionMode(normalizedPermMode) && 'text-destructive',
              )}
            >
              {(() => {
                const ModeIcon = getModeIcon(normalizedPermMode);
                return (
                  <span className="flex items-center">
                    <ModeIcon
                      className={cn(
                        'h-4 w-4 shrink-0 text-muted-foreground',
                        isRiskyPermissionMode(normalizedPermMode) && 'text-destructive',
                      )}
                    />
                    <span className="sr-only">
                      {getWorkspacePermissionModeDisplayName(normalizedPermMode)}
                    </span>
                  </span>
                );
              })()}
            </SelectTrigger>
          </TooltipTrigger>
          {!permissionSelectOpen && (
            <TooltipContent side="top">
              {getWorkspacePermissionModeDisplayName(normalizedPermMode)}
            </TooltipContent>
          )}
        </Tooltip>
        <SelectContent
          align="start"
          className="overflow-visible"
          viewportClassName="w-auto min-w-0 p-0"
        >
          <div className="flex items-stretch gap-3 p-1.5">
            <div className="min-w-[220px]">
              {permissionModes.map((mode) => (
                <SelectItem
                  key={mode}
                  value={mode}
                  className={cn(
                    'min-w-[220px]',
                    isRiskyPermissionMode(mode) && 'text-destructive focus:text-destructive',
                  )}
                  onFocus={() => setPermissionPreviewMode(mode)}
                  onPointerMove={() => setPermissionPreviewMode(mode)}
                >
                  {getWorkspacePermissionModeDisplayName(mode)}
                </SelectItem>
              ))}
            </div>
            {/* Hover preview; phones have no hover and no room for it. */}
            <div className="w-px self-stretch bg-border/80 max-sm:hidden" />
            <div className="flex w-[248px] flex-col justify-center px-3 py-2 text-left max-sm:hidden">
              <div
                className={cn(
                  'flex items-center gap-2 text-foreground',
                  isRiskyPermissionMode(permissionPreviewMode) && 'text-destructive',
                )}
              >
                {(() => {
                  const ModeIcon = getModeIcon(permissionPreviewMode);
                  return (
                    <ModeIcon
                      className={cn(
                        'h-4 w-4 shrink-0 text-muted-foreground',
                        isRiskyPermissionMode(permissionPreviewMode) && 'text-destructive',
                      )}
                    />
                  );
                })()}
                <span className="text-[15px] font-semibold">
                  {getWorkspacePermissionModeDisplayName(permissionPreviewMode)}
                </span>
              </div>
              <p
                className={cn(
                  'mt-3 text-[12px] font-medium leading-5 text-foreground/88',
                  isRiskyPermissionMode(permissionPreviewMode) && 'text-destructive/90',
                )}
              >
                {permissionPreview.desc}
              </p>
              <p
                className={cn(
                  'mt-2 text-[11px] leading-5 text-muted-foreground',
                  isRiskyPermissionMode(permissionPreviewMode) && 'text-destructive/75',
                )}
              >
                {permissionPreview.detail}
              </p>
            </div>
          </div>
        </SelectContent>
      </Select>
    </div>
  );
}
