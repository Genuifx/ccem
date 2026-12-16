import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ComposerControls, type ComposerControlsProps, type EffortLevel } from '@/components/workspace/ComposerControls';
import { normalizeWorkspacePermissionModeName } from '@/components/workspace/workspacePermissionModes';
import { normalizeEffortForProvider } from '@/components/workspace/workspaceSessionPreferences';
type PermissionModeName = Parameters<ComposerControlsProps['onPermModeChange']>[0];
import type { Environment } from '@/store';
import type { AgyModelCatalogItem, AgyModelCatalogResponse } from '@/lib/agy-runtime';
import type { HostConnection } from '../lib/connection';
import { t } from '../lib/i18n';

export interface RemoteEnvironment {
  name: string;
  runtimeModel?: string | null;
  defaultOpusModel?: string | null;
  defaultSonnetModel?: string | null;
  defaultHaikuModel?: string | null;
  subagentModel?: string | null;
}

export interface EnvironmentCatalog {
  environments: Environment[];
  enabled: string[] | null;
  current: string | null;
}

/** Names and model ids only; the relay never carries base URLs or tokens. */
export function toEnvironments(list: RemoteEnvironment[]): Environment[] {
  return list.map((env) => ({
    name: env.name,
    baseUrl: '',
    defaultOpusModel: env.defaultOpusModel ?? '',
    defaultSonnetModel: env.defaultSonnetModel ?? undefined,
    defaultHaikuModel: env.defaultHaikuModel ?? undefined,
    runtimeModel: env.runtimeModel ?? undefined,
    subagentModel: env.subagentModel ?? undefined,
    limitWriteTools: false,
  }));
}

export function useEnvironmentCatalog(connection: HostConnection): EnvironmentCatalog | null {
  const [catalog, setCatalog] = useState<EnvironmentCatalog | null>(null);
  const ready = connection.state === 'ready';
  useEffect(() => {
    if (!ready) return;
    void connection
      .call<{ environments: RemoteEnvironment[]; current?: string | null; enabledEnvironments?: string[] | null }>('ccem.environment.list')
      .then((result) => setCatalog({
        environments: toEnvironments(result.environments),
        enabled: result.enabledEnvironments ?? null,
        current: result.current ?? null,
      }))
      .catch(() => {});
  }, [connection, ready]);
  return catalog;
}

/** Antigravity's model list (ids + effort levels), loaded only for agy. */
export function useAgyModels(connection: HostConnection, enabled: boolean): { models: AgyModelCatalogItem[]; defaultModel: string | null; loading: boolean } {
  const [state, setState] = useState<{ models: AgyModelCatalogItem[]; defaultModel: string | null; loading: boolean }>({ models: [], defaultModel: null, loading: false });
  const ready = connection.state === 'ready';
  useEffect(() => {
    if (!ready || !enabled) return;
    setState((current) => ({ ...current, loading: true }));
    void connection.call<AgyModelCatalogResponse>('ccem.agy.listModels')
      .then((result) => setState({ models: result.models, defaultModel: result.defaultModel ?? null, loading: false }))
      .catch(() => setState((current) => ({ ...current, loading: false })));
  }, [connection, enabled, ready]);
  return state;
}

export interface SessionSettings {
  provider: string;
  envName: string;
  permMode: string;
  runtimePermMode?: string | null;
  effort?: string | null;
  model?: string | null;
}

/**
 * The desktop composer's environment / permission / effort menus for a live
 * session. Each pick is applied on the Mac right away (optimistic, reverted on
 * failure), exactly like the desktop pane.
 */
export function LiveSessionControls({
  connection,
  runtimeId,
  settings,
  catalog,
  onChanged,
}: {
  connection: HostConnection;
  runtimeId: string;
  settings: SessionSettings;
  catalog: EnvironmentCatalog | null;
  onChanged: () => void;
}) {
  const [envName, setEnvName] = useState(settings.envName);
  const [permMode, setPermMode] = useState(() => normalizeWorkspacePermissionModeName(settings.runtimePermMode ?? settings.permMode));
  const [effort, setEffort] = useState<EffortLevel>(() => normalizeEffortForProvider(settings.effort, settings.provider));
  const [model, setModel] = useState<string | null>(settings.model ?? null);
  const agy = useAgyModels(connection, settings.provider === 'agy');

  // Follow the Mac (another device or the desktop may change these too).
  useEffect(() => setEnvName(settings.envName), [settings.envName]);
  useEffect(() => setPermMode(normalizeWorkspacePermissionModeName(settings.runtimePermMode ?? settings.permMode)), [settings.permMode, settings.runtimePermMode]);
  useEffect(() => setEffort(normalizeEffortForProvider(settings.effort, settings.provider)), [settings.effort, settings.provider]);
  useEffect(() => setModel(settings.model ?? null), [settings.model]);

  const apply = useCallback(async (patch: Record<string, string>, revert: () => void) => {
    try {
      await connection.mutate('ccem.workspace.updateSettings', { runtimeId, ...patch });
      onChanged();
    } catch (error) {
      revert();
      const message = (error as Error).message;
      toast.error(message.includes('YOLO_NOT_ALLOWED') ? t('yoloDisabled') : message);
    }
  }, [connection, onChanged, runtimeId]);

  return (
    <ComposerControls
      provider={settings.provider}
      envName={envName}
      permMode={permMode}
      effort={effort}
      model={model}
      agyModels={agy.models}
      agyModelsLoading={agy.loading}
      environments={catalog?.environments ?? []}
      enabledEnvironments={catalog?.enabled ?? null}
      onEnvChange={(next) => {
        const previous = envName;
        setEnvName(next);
        void apply({ envName: next }, () => setEnvName(previous));
      }}
      onPermModeChange={(next: PermissionModeName) => {
        const previous = permMode;
        setPermMode(normalizeWorkspacePermissionModeName(next));
        void apply({ permMode: next }, () => setPermMode(previous));
      }}
      onEffortChange={(next) => {
        const previous = effort;
        const normalized = normalizeEffortForProvider(next, settings.provider);
        setEffort(normalized);
        void apply({ effort: normalized }, () => setEffort(previous));
      }}
      onModelChange={(next) => {
        const previous = model;
        setModel(next);
        void apply({ model: next }, () => setModel(previous));
      }}
    />
  );
}
