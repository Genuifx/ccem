import { useEffect, useState } from 'react';
import { Header } from '../components/Header';
import { StateBanner } from '../components/StateBanner';
import { Button } from '../components/ui/button';
import { Select, Textarea } from '../components/ui/input';
import { t } from '../lib/i18n';
import type { HostRecord } from '../lib/storage';
import { useHost } from '../lib/useHost';

const PROVIDERS = ['claude', 'codex', 'agy'];
const MODES = ['dev', 'safe', 'readonly', 'auto', 'yolo'];

export function NewSessionScreen({ host, onBack, onCreated }: { host: HostRecord; onBack: () => void; onCreated: (runtimeId: string) => void }) {
  const connection = useHost(host);
  const [projects, setProjects] = useState<string[]>([]);
  const [environments, setEnvironments] = useState<Array<{ name: string; model?: string | null }>>([]);
  const [cwd, setCwd] = useState('');
  const [provider, setProvider] = useState('claude');
  const [envName, setEnvName] = useState('');
  const [mode, setMode] = useState('dev');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (connection.state !== 'ready') return;
    void connection.call<{ projects: Array<{ path: string }>; defaultDir?: string | null }>('ccem.workspace.listProjects').then((result) => {
      const paths = result.projects.map((p) => p.path);
      if (result.defaultDir && !paths.includes(result.defaultDir)) paths.push(result.defaultDir);
      setProjects(paths);
      setCwd((current) => current || paths[0] || '');
    }).catch(() => {});
    void connection.call<{ environments: Array<{ name: string; model?: string | null }>; current?: string | null }>('ccem.environment.list').then((result) => {
      setEnvironments(result.environments);
      setEnvName((current) => current || result.current || '');
    }).catch(() => {});
  }, [connection, connection.state]);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const created = await connection.mutate<{ runtimeId: string }>('ccem.workspace.createSession', {
        provider,
        cwd,
        envName: envName || undefined,
        permissionMode: mode,
        prompt: prompt.trim(),
      });
      onCreated(created.runtimeId);
    } catch (createError) {
      const message = (createError as Error).message;
      setError(message.includes('YOLO_NOT_ALLOWED') ? t('yoloDisabled') : message);
    } finally {
      setBusy(false);
    }
  };

  const field = 'block space-y-1 text-xs text-muted-foreground';
  return (
    <div className="flex min-h-full flex-col" data-testid="new-session-screen">
      <Header title={t('newSession')} onBack={onBack} />
      <StateBanner state={connection.state} />
      <div className="space-y-4 p-4">
        <label className={field}>{t('project')}
          <Select value={cwd} onChange={(event) => setCwd(event.target.value)} data-testid="new-project">
            {projects.map((path) => <option key={path} value={path}>{path}</option>)}
          </Select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className={field}>{t('provider')}
            <Select value={provider} onChange={(event) => setProvider(event.target.value)}>
              {PROVIDERS.map((p) => <option key={p} value={p}>{p}</option>)}
            </Select>
          </label>
          <label className={field}>{t('permissionMode')}
            <Select value={mode} onChange={(event) => setMode(event.target.value)} data-testid="new-mode">
              {MODES.map((m) => <option key={m} value={m}>{m}</option>)}
            </Select>
          </label>
        </div>
        <label className={field}>{t('environment')}
          <Select value={envName} onChange={(event) => setEnvName(event.target.value)}>
            {environments.map((env) => <option key={env.name} value={env.name}>{env.model ? `${env.name} · ${env.model}` : env.name}</option>)}
          </Select>
        </label>
        <label className={field}>{t('firstPrompt')}
          <Textarea rows={5} value={prompt} onChange={(event) => setPrompt(event.target.value)} data-testid="new-prompt" />
        </label>
        {error ? <p className="text-sm text-destructive" data-testid="new-error">{error}</p> : null}
        <Button className="w-full" disabled={busy || connection.state !== 'ready' || !cwd || !prompt.trim()} onClick={() => void create()} data-testid="new-create">
          {t('create')}
        </Button>
      </div>
    </div>
  );
}
