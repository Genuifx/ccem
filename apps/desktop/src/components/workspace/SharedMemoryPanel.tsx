import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Brain, Check, Copy } from '@/lib/lucide-react';
import { truncatePath } from '@/lib/utils';
import { useLocale } from '@/locales';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';

type Scope = 'project' | 'global';
type Document = { path: string; text: string };
type Documents = Record<Scope, Document>;

export function useSharedMemory(dir: string, composing: boolean) {
  const [panel, setPanel] = useState<{ dir: string; seed?: string } | null>(null);
  const [skipped, setSkipped] = useState(false);
  const open = useCallback((seed?: string) => setPanel({ dir, seed }), [dir]);

  useEffect(() => {
    setSkipped(false);
    setPanel(null);
  }, [dir, composing]);

  return {
    skipped, open,
    dialog: panel && panel.dir === dir ? (
      <MemoryDialog dir={dir} seed={panel.seed} composing={composing}
        skipped={skipped} setSkipped={setSkipped} close={() => setPanel(null)} />
    ) : null,
  };
}

export function MemoryButton({ memory, disabled }: {
  memory: ReturnType<typeof useSharedMemory>; disabled: boolean;
}) {
  const { t } = useLocale();
  const label = t(memory.skipped ? 'memory.skipped' : 'memory.title');
  return (
    <Button type="button" variant="ghost" size="sm" title={label} aria-label={label}
      disabled={disabled} onClick={() => memory.open()}
      className="h-8 gap-1 rounded-full px-2 text-xs text-muted-foreground">
      <Brain className="h-4 w-4" />
      {t(memory.skipped ? 'memory.off' : 'memory.short')}
    </Button>
  );
}

function MemoryDialog({ dir, seed, composing, skipped, setSkipped, close }: {
  dir: string; seed?: string; composing: boolean;
  skipped: boolean; setSkipped: (value: boolean) => void; close: () => void;
}) {
  const { t } = useLocale();
  const [scope, setScope] = useState<Scope>('project');
  const [docs, setDocs] = useState<Documents | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [discard, setDiscard] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let ignore = false;
    setError('');
    invoke<Documents>('read_shared_memory', { workingDir: dir }).then(files => {
      if (ignore) return;
      setDocs(files);
      setDraft(null);
      setDiscard(false);
    }).catch(() => { if (!ignore) setError('memory.failed'); });
    return () => { ignore = true; };
  }, [dir, attempt]);

  const file = docs?.[scope];
  const original = file?.text ?? '';
  const initial = seed ? original + (original && !original.endsWith('\n') ? '\n' : '')
    + (original ? '\n' : '') + seed.trim() + '\n' : original;
  const text = draft ?? initial;
  const edited = text !== initial;
  const save = async () => {
    if (!file || busy) return;
    setBusy(true);
    setError('');
    try {
      await invoke<Document>('save_shared_memory', { workingDir: dir, scope, original, text });
      close();
    } catch (e) {
      setError(String(e).includes('STALE_MEMORY') ? 'memory.stale' : 'memory.saveFailed');
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={next => {
      if (next || busy) return;
      if (edited) setDiscard(true);
      else close();
    }}>
      <DialogContent className="flex max-w-2xl flex-col gap-4 overflow-y-auto" closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Brain className="h-5 w-5" />{t('memory.title')}</DialogTitle>
          <DialogDescription>{t('memory.hint')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Tabs value={scope} onValueChange={value => {
            setScope(value as Scope);
            if (docs) setError('');
            setCopied(false);
            setDraft(null);
          }}>
            <TabsList>
              {(['project','global'] as const).map(key => (
                <TabsTrigger key={key} value={key} disabled={busy || edited}>{t('memory.' + key)}</TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          {composing && <label className="flex items-center gap-2 text-sm">
            {t('memory.use')}<Switch checked={!skipped} onCheckedChange={value => setSkipped(!value)} />
          </label>}
        </div>
        {file && <>
          <div className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            <span title={file.path} className="min-w-0 flex-1 break-all font-mono">{truncatePath(file.path)}</span>
            <Button type="button" size="icon" variant="ghost" aria-label={t('memory.copy')}
              className="h-7 w-7 shrink-0" onClick={async () => {
                try { await navigator.clipboard.writeText(file.path); setCopied(true); }
                catch { setError('memory.copyFailed'); }
              }}>{copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}</Button>
          </div>
          <Textarea key={scope} aria-label="MEMORY.md" spellCheck={false} disabled={busy}
            className="h-[45vh] min-h-32 resize-y p-3 font-mono text-sm leading-6"
            placeholder={t(scope === 'project' ? 'memory.projectExample' : 'memory.globalExample')}
            value={text} onChange={e => { setDraft(e.target.value); setDiscard(false); }} />
        </>}
        {error ? <p role="alert" className="text-sm text-destructive">{t(error)}</p> : !file && t('common.loading')}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {discard ? <>
            <span className="mr-auto text-sm">{t('memory.discardPrompt')}</span>
            <Button variant="ghost" onClick={() => setDiscard(false)}>{t('common.cancel')}</Button>
            <Button variant="destructive" onClick={close}>{t('memory.discard')}</Button>
          </> : <>
            {(!file && error || error === 'memory.stale') &&
              <Button variant="outline" onClick={() => setAttempt(n => n + 1)}>{t(file ? 'memory.refresh' : 'common.retry')}</Button>}
            <Button variant="ghost" disabled={busy} onClick={() => edited ? setDiscard(true) : close()}>{t('common.close')}</Button>
            <Button disabled={!file || busy || text === original} onClick={() => void save()}>{t('common.save')}</Button>
          </>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
