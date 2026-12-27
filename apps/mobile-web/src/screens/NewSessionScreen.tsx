import { useCallback, useEffect, useMemo, useState } from 'react';
import ArrowRight01Icon from '@hugeicons/core-free-icons/ArrowRight01Icon';
import Folder01Icon from '@hugeicons/core-free-icons/Folder01Icon';
import Search01Icon from '@hugeicons/core-free-icons/Search01Icon';
import Tick02Icon from '@hugeicons/core-free-icons/Tick02Icon';
import { WorkspaceSessionComposer } from '@/components/workspace/WorkspaceSessionComposer';
import { ComposerControls, providerDisplayName, type ComposerControlsProps, type EffortLevel } from '@/components/workspace/ComposerControls';
import {
  buildComposerPromptText,
  extractComposerImagePayloads,
  type ComposerSubmitPayload,
} from '@/components/workspace/composerAttachments';
import type { ComposerSubmitResult } from '@/components/workspace/composerSubmissionResult';
import { normalizeWorkspacePermissionModeName } from '@/components/workspace/workspacePermissionModes';
import { normalizeEffortForProvider } from '@/components/workspace/workspaceSessionPreferences';
import { ArrowUp } from '@/lib/lucide-react';
import { applyPlanMode } from '../components/Composer';
import { Header } from '../components/Header';
import { Icon } from '../components/Icon';
import { StateBanner } from '../components/StateBanner';
import { useAgyModels, useEnvironmentCatalog } from '../components/SessionControls';
import { Input } from '../components/ui/input';
import { t } from '../lib/i18n';
import { shrinkImagesForRelay } from '../lib/relayImages';
import type { HostRecord } from '../lib/storage';
import { setRemoteInvoke, uploadImagesAsFiles } from '../lib/tauri-stub';
import { useHost } from '../lib/useHost';
import { basename, cn, relativeTime } from '../lib/utils';

type PermissionModeName = Parameters<ComposerControlsProps['onPermModeChange']>[0];
type Provider = 'claude' | 'codex' | 'agy';
const PROVIDERS: Provider[] = ['claude', 'codex', 'agy'];

interface Project {
  path: string;
  updatedAt?: string;
}

/**
 * New session = pick a project and an agent, then write the first message in
 * the same composer a live session uses (files, photos, plan mode, and the
 * environment / permission / effort menus).
 */
export function NewSessionScreen({ host, onBack, onCreated }: { host: HostRecord; onBack: () => void; onCreated: (runtimeId: string) => void }) {
  const connection = useHost(host);
  const ready = connection.state === 'ready';
  const catalog = useEnvironmentCatalog(connection);
  const [projects, setProjects] = useState<Project[]>([]);
  const [cwd, setCwd] = useState('');
  const [picking, setPicking] = useState(false);
  const [provider, setProvider] = useState<Provider>('claude');
  const [envName, setEnvName] = useState('');
  const [permMode, setPermMode] = useState(() => normalizeWorkspacePermissionModeName('dev'));
  const [effort, setEffort] = useState<EffortLevel>(() => normalizeEffortForProvider(null, 'claude'));
  const [agyModel, setAgyModel] = useState<string | null>(null);
  const agy = useAgyModels(connection, provider === 'agy');
  const model = provider === 'agy' ? agyModel ?? agy.defaultModel ?? agy.models[0]?.id ?? null : null;
  const [planMode, setPlanMode] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The "+" menu uploads files through the same relay stub as a live session.
  useEffect(() => {
    if (!ready) return undefined;
    setRemoteInvoke({
      call: (method, params) => connection.call(method, params),
      mutate: (method, params) => connection.mutate(method, params),
      runtimeId: '',
    });
    return () => setRemoteInvoke(null);
  }, [connection, ready]);

  useEffect(() => {
    if (!ready) return;
    void connection.call<{ projects: Project[]; defaultDir?: string | null }>('ccem.workspace.listProjects').then((result) => {
      const list = [...result.projects];
      if (result.defaultDir && !list.some((p) => p.path === result.defaultDir)) list.push({ path: result.defaultDir });
      setProjects(list);
      setCwd((current) => current || list[0]?.path || '');
    }).catch(() => {});
  }, [connection, ready]);

  useEffect(() => {
    if (catalog?.current) setEnvName((current) => current || catalog.current || '');
  }, [catalog]);

  const chooseProvider = (next: Provider) => {
    setProvider(next);
    setEffort((current) => normalizeEffortForProvider(current, next));
  };

  const submit = useCallback(async (payload: ComposerSubmitPayload): Promise<ComposerSubmitResult> => {
    let prompt = buildComposerPromptText(payload.text, payload.attachments).trim();
    const rawImages = extractComposerImagePayloads(payload.attachments);
    if ((!prompt && rawImages.length === 0) || !cwd) return false;
    setBusy(true);
    setError(null);
    try {
      // A new session starts from text, so photos travel as files on the Mac.
      if (rawImages.length > 0) {
        const paths = await uploadImagesAsFiles(await shrinkImagesForRelay(rawImages));
        prompt = [prompt, 'Attached images:', ...paths.map((path) => `- ${path}`)].filter(Boolean).join('\n');
      }
      const text = planMode ? applyPlanMode(prompt, provider, permMode) : prompt;
      const created = await connection.mutate<{ runtimeId: string }>('ccem.workspace.createSession', {
        provider,
        cwd,
        envName: provider === 'claude' && envName ? envName : undefined,
        permissionMode: permMode,
        effort,
        model: model ?? undefined,
        prompt: text,
      });
      onCreated(created.runtimeId);
      return true;
    } catch (createError) {
      const message = (createError as Error).message;
      setError(message.includes('YOLO_NOT_ALLOWED') ? t('yoloDisabled') : message);
      return false;
    } finally {
      setBusy(false);
    }
  }, [connection, cwd, effort, envName, model, onCreated, permMode, planMode, provider]);

  const hasInput = value.trim().length > 0;

  return (
    <div className="flex h-full flex-col" data-testid="new-session-screen">
      <Header title={t('newSession')} onBack={onBack} />
      <StateBanner state={connection.state} onRetry={() => void connection.revive()} />
      <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
        <section className="space-y-2">
          <div className="px-1 text-xs font-medium text-muted-foreground">{t('project')}</div>
          <button
            type="button"
            className="flex w-full items-center gap-3 rounded-2xl border border-border/50 bg-card px-4 py-3 text-left active:bg-muted"
            onClick={() => setPicking(true)}
            disabled={!projects.length}
            data-testid="new-project"
          >
            <Icon icon={Folder01Icon} className="shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-medium">{cwd ? basename(cwd) : '…'}</span>
              <span className="block truncate text-xs text-muted-foreground">{cwd}</span>
            </span>
            <Icon icon={ArrowRight01Icon} size={18} className="shrink-0 text-muted-foreground" />
          </button>
        </section>
        <section className="space-y-2">
          <div className="px-1 text-xs font-medium text-muted-foreground">{t('provider')}</div>
          <div className="grid grid-cols-3 gap-1 rounded-2xl bg-muted/60 p-1" role="radiogroup">
            {PROVIDERS.map((item) => (
              <button
                key={item}
                type="button"
                role="radio"
                aria-checked={provider === item}
                className={cn(
                  'h-9 rounded-xl text-sm font-medium transition-colors',
                  provider === item ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground',
                )}
                onClick={() => chooseProvider(item)}
                data-testid={`new-provider-${item}`}
              >
                {providerDisplayName(item)}
              </button>
            ))}
          </div>
        </section>
        {error ? <p className="px-1 text-sm text-destructive" data-testid="new-error">{error}</p> : null}
      </div>
      <div className="pb-[var(--safe-bottom,env(safe-area-inset-bottom))]">
        <WorkspaceSessionComposer
          compact
          hidePickSessionAction
          provider={provider}
          planModeEnabled={planMode}
          onPlanModeEnabledChange={setPlanMode}
          value={value}
          onValueChange={setValue}
          onSubmit={submit}
          placeholder={t('firstPrompt')}
          disabled={!ready || busy}
          canSubmit={ready && !busy && hasInput && Boolean(cwd)}
          isSubmitting={busy}
          submitLabel={t('create')}
          primaryActionLabel={t('create')}
          primaryActionIcon={<ArrowUp className="h-4 w-4" />}
          workingDir={cwd || null}
          controls={(
            <ComposerControls
              provider={provider}
              envName={envName}
              permMode={permMode}
              effort={effort}
              model={model}
              agyModels={agy.models}
              agyModelsLoading={agy.loading}
              onModelChange={setAgyModel}
              environments={catalog?.environments ?? []}
              enabledEnvironments={catalog?.enabled ?? null}
              onEnvChange={setEnvName}
              onPermModeChange={(mode: PermissionModeName) => setPermMode(normalizeWorkspacePermissionModeName(mode))}
              onEffortChange={(next) => setEffort(normalizeEffortForProvider(next, provider))}
            />
          )}
        />
      </div>
      {picking ? (
        <ProjectPicker
          projects={projects}
          selected={cwd}
          onPick={(path) => { setCwd(path); setPicking(false); }}
          onClose={() => setPicking(false)}
        />
      ) : null}
    </div>
  );
}

function ProjectPicker({ projects, selected, onPick, onClose }: { projects: Project[]; selected: string; onPick: (path: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? projects.filter((p) => p.path.toLowerCase().includes(needle)) : projects;
  }, [projects, query]);
  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-background" data-testid="project-picker">
      <Header title={t('project')} onBack={onClose} />
      <div className="px-5 pb-2 pt-3">
        <div className="relative">
          <Icon icon={Search01Icon} size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('searchProjects')} className="pl-9" />
        </div>
      </div>
      <ul className="flex-1 overflow-y-auto px-3 pb-[var(--safe-bottom,env(safe-area-inset-bottom))]">
        {filtered.map((project) => (
          <li key={project.path}>
            <button
              type="button"
              className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left active:bg-muted"
              onClick={() => onPick(project.path)}
            >
              <Icon icon={Folder01Icon} className="shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px]">{basename(project.path)}</span>
                <span className="block truncate text-xs text-muted-foreground">{project.path}</span>
              </span>
              {project.path === selected ? <Icon icon={Tick02Icon} size={18} className="shrink-0 text-primary" /> : (
                <span className="shrink-0 text-xs text-muted-foreground">{relativeTime(project.updatedAt)}</span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
