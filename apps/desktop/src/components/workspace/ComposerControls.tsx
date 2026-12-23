import { memo, useState, useEffect, useMemo, useRef } from 'react';
import {
  Brain,
  Check,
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
import { EnvironmentPicker } from '@/components/workspace/EnvironmentPicker';
import { clampEffortToSupportedLevels } from '@/components/workspace/workspaceSessionPreferences';
import { resolveCodexEffortLevels, useCodexModels } from '@/hooks/useCodexModels';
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
  /** Selected model id for direct-model providers (agy, codex). Codex: null = Codex's own default. */
  model?: string | null;
  /** Codex only: offer the "Codex default model" row (a live session cannot unset its model). */
  allowDefaultModel?: boolean;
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
  allowDefaultModel = true,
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

  const currentEnvironment = environments.find((e) => e.name === envName);
  const currentEnvironmentIconHint = resolveEnvironmentIconHint(currentEnvironment);
  const isCodexProvider = provider === 'codex';
  const isAgyProvider = provider === 'agy';
  // Agy and Codex pick a model directly; Claude picks an environment.
  const isModelProvider = isAgyProvider || isCodexProvider;
  const isEnvironmentLocked = environmentLocked;
  const environmentLockedBadge = t('workspace.historyRouterEnvLockedBadge');
  const environmentLockedHint = t('workspace.historyRouterEnvLockedHint');
  const {
    models: codexModels,
    loading: codexModelsLoading,
    refresh: refreshCodexModels,
  } = useCodexModels(isCodexProvider);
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

  const selectedCodexModelId = isCodexProvider ? (model?.trim() || null) : null;
  const selectedCodexModel = selectedCodexModelId
    ? codexModels.find((item) => item.id === selectedCodexModelId) ?? null
    : null;
  const codexEffortLevels = useMemo<EffortLevel[]>(() => (
    isCodexProvider
      ? resolveCodexEffortLevels(selectedCodexModelId, codexModels) as EffortLevel[]
      : CODEX_EFFORT_LEVELS
  ), [codexModels, isCodexProvider, selectedCodexModelId]);
  const codexDefaultLabel = t('workspace.codexDefaultModel');
  // A live session keeps a model once picked, but still shows "default" while it has none.
  const showCodexDefaultRow = isCodexProvider && (allowDefaultModel || !selectedCodexModelId);
  const modelItems = isAgyProvider ? effectiveAgyModels : isCodexProvider ? codexModels : [];
  const selectedModelId = isAgyProvider ? selectedAgyModelId : selectedCodexModelId;
  const modelsLoading = isAgyProvider ? agyModelsLoading : codexModelsLoading;
  const handleRefreshModels = isAgyProvider
    ? onRefreshAgyModels
    : isCodexProvider
      ? () => void refreshCodexModels(true)
      : undefined;

  const effortLevels = isCodexProvider
    ? codexEffortLevels
    : isAgyProvider
      ? agyEffortLevels
      : CLAUDE_EFFORT_LEVELS;
  const showEffortControl = effortLevels.length > 0;
  const displayEffort = showEffortControl
    ? clampEffortToSupportedLevels(effort, effortLevels)
    : effort;
  const agyTriggerLabel = selectedAgyModel?.name ?? selectedAgyModelId ?? 'Antigravity';
  const codexTriggerLabel = selectedCodexModel?.name ?? selectedCodexModelId ?? codexDefaultLabel;
  const primaryTriggerLabel = isAgyProvider
    ? agyTriggerLabel
    : isCodexProvider
      ? codexTriggerLabel
      : envName;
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
                    !isModelProvider && isEnvironmentLocked && 'text-muted-foreground/65',
                  )}
                >
                  <span className={cn('flex shrink-0', !isModelProvider && isEnvironmentLocked && 'opacity-45 grayscale')}>
                    {isAgyProvider
                      ? (selectedAgyModelId
                        ? <EnvironmentLobeIcon hint={selectedAgyModelId} />
                        : <Antigravity size="0.875rem" className="shrink-0" />)
                      : isCodexProvider
                        ? <EnvironmentLobeIcon hint={selectedCodexModelId ?? 'codex'} />
                        : <EnvironmentLobeIcon hint={currentEnvironmentIconHint} />}
                  </span>
                  <span
                    className={cn(
                      'min-w-0 truncate group-data-[compact]/composer-footer:hidden',
                      isModelProvider
                        ? 'max-w-[148px] group-data-[narrow]/composer-footer:max-w-[112px]'
                        : 'max-w-[112px] group-data-[narrow]/composer-footer:max-w-[92px]',
                    )}
                  >
                    {primaryTriggerLabel}
                  </span>
                  {!isModelProvider && isEnvironmentLocked && (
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
              {!isModelProvider && isEnvironmentLocked && (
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
          onEscapeKeyDown={(event) => {
            // First Escape clears a search in progress, the next one closes.
            const field = event.target;
            if (field instanceof HTMLInputElement && field.value) event.preventDefault();
          }}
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
          {isModelProvider && (
            <>
              {showEffortControl && <DropdownMenuSeparator className="mx-3 my-1 shrink-0" />}
              <div
                className={cn(
                  'flex shrink-0 items-center justify-between gap-3 px-3 text-2xs uppercase tracking-wider font-medium text-muted-foreground/70',
                  showEffortControl ? 'py-1.5' : 'pt-2.5 pb-1.5',
                )}
              >
                <span>{t('workspace.modelLabel')}</span>
                {handleRefreshModels && (
                  <button
                    type="button"
                    aria-label={t('workspace.agyModelsRefresh')}
                    title={t('workspace.agyModelsRefresh')}
                    disabled={modelsLoading}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      handleRefreshModels();
                    }}
                    className="inline-flex h-5 w-5 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-50"
                  >
                    <RefreshCw className={cn('h-3 w-3', modelsLoading && 'animate-spin')} />
                  </button>
                )}
              </div>
              {modelItems.length === 0 && !showCodexDefaultRow ? (
                <p className="mx-2.5 mb-2.5 rounded-lg border border-border/60 bg-muted/25 px-2.5 py-2 text-[11px] leading-4 text-muted-foreground">
                  {t(modelsLoading ? 'workspace.agyModelsLoading' : 'workspace.agyModelsEmpty')}
                </p>
              ) : (
                <ScrollArea
                  type="always"
                  data-ccem-composer-agy-model-scroll
                  className="ccem-overlay-scroll flex min-h-0 max-h-[320px] flex-1 flex-col"
                  viewportClassName="min-h-0 flex-1"
                >
                  <div className="px-1.5 pb-1.5">
                    {showCodexDefaultRow && (
                      <DropdownMenuItem
                        data-agy-model-option=""
                        data-current-agy-model={!selectedCodexModelId || undefined}
                        onSelect={() => onModelChange?.('')}
                        className={cn(
                          'h-8 cursor-pointer gap-2.5 rounded-lg px-2 text-[12.5px] leading-none',
                          'text-foreground/85 transition-colors',
                          'hover:bg-foreground/[0.05] focus:bg-foreground/[0.05] data-[highlighted]:bg-foreground/[0.05]',
                          !selectedCodexModelId && 'bg-primary/[0.07] hover:bg-primary/[0.1] focus:bg-primary/[0.1] data-[highlighted]:bg-primary/[0.1]',
                        )}
                      >
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                          <EnvironmentLobeIcon hint="codex" size={16} />
                        </span>
                        <span className={cn('min-w-0 flex-1 truncate', !selectedCodexModelId && 'font-medium text-primary')}>
                          {codexDefaultLabel}
                        </span>
                        {!selectedCodexModelId && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
                      </DropdownMenuItem>
                    )}
                    {modelItems.map((item) => {
                      const isSelected = selectedModelId === item.id;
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
          {!isModelProvider && (
            <>
              <DropdownMenuSeparator className="mx-3 my-1 shrink-0" />
              <EnvironmentPicker
                environments={selectableEnvironments}
                envName={envName}
                lockedBadge={isEnvironmentLocked ? environmentLockedBadge : null}
                lockedHint={environmentLockedHint}
                menuRef={envEffortContentRef}
                onEnvChange={onEnvChange}
              />
            </>
          )}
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
