import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Brain, Pencil, Plus, Trash2 } from '@/lib/lucide-react';
import { useLocale } from '@/locales';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { memoryKinds, recall, reference, type MemoryChange, type MemoryKind, type SharedMemory } from './sharedMemory';

export function useSharedMemory(dir: string, composing: boolean, skipForPlan: boolean) {
  const [panel, setPanel] = useState<{ dir: string; seed?: string; prompt: string } | null>(null);
  const [snapshot, setSnapshot] = useState<{ dir: string; items: SharedMemory[] } | null>(null);
  const [skipped, setSkipped] = useState(false);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const open = useCallback((seed?: string, prompt = '') => setPanel({ dir, seed, prompt }), [dir]);
  const reload = useCallback(async () => {
    const request = ++generation.current;
    try {
      const items = await invoke<SharedMemory[]>('list_shared_memories', { workingDir: dir });
      if (request === generation.current) {
        setSnapshot({ dir, items });
        setFailed(false);
      }
    } catch {
      if (request === generation.current) {
        setSnapshot(null);
        setFailed(true);
      }
    }
  }, [dir]);

  useEffect(() => {
    setSkipped(false);
    setPanel(null);
    setSnapshot(null);
    setFailed(false);
    if (dir && composing) void reload();
    return () => { generation.current++; };
  }, [dir, composing, reload]);

  useEffect(() => {
    if (panel?.dir === dir && dir) void reload();
  }, [dir, panel, reload]);

  const items = snapshot?.dir === dir ? snapshot.items : null;
  const select = useCallback((prompt: string) => composing && !skipForPlan && items && !skipped
    ? recall(items, prompt) : [], [items, composing, skipped, skipForPlan]);
  const save = async (mutation: MemoryChange) => {
    const request = ++generation.current;
    const items = await invoke<SharedMemory[]>('change_shared_memory', { workingDir: dir, mutation });
    if (request !== generation.current) return;
    setSnapshot({ dir, items });
    if (panel?.seed !== undefined) setPanel(null);
  };
  return {
    select, skipped, failed, open, reload,
    dialog: panel && panel.dir === dir ? (
      <MemoryDialog dir={dir} seed={panel.seed} items={items} selected={select(panel.prompt)} composing={composing}
        skipped={skipped} setSkipped={setSkipped} failed={failed} reload={reload}
        close={() => setPanel(null)} save={save} />
    ) : null,
  };
}

export function MemoryButton({ memory, disabled, prompt }: {
  memory: ReturnType<typeof useSharedMemory>; disabled: boolean; prompt: string;
}) {
  const { t } = useLocale();
  const count = memory.select(prompt).length;
  const label = memory.failed ? t('memory.failed') : memory.skipped ? t('memory.skipped')
    : count ? t('memory.count', { count }) : t('memory.title');
  return (
    <Button type="button" variant="ghost" size="sm" title={label} aria-label={label}
      disabled={disabled} onClick={() => memory.open(undefined, prompt)}
      className={cn('h-8 gap-1 rounded-full px-2 text-xs', count ? 'bg-primary/10 text-primary' : 'text-muted-foreground')}>
      <Brain className="h-4 w-4" />
      {memory.failed ? '!' : memory.skipped ? t('memory.off') : count || t('memory.short')}
    </Button>
  );
}

function MemoryDialog({ dir, seed, items, selected, composing, skipped, setSkipped, failed, reload, close, save }: {
  dir: string; seed?: string; items: SharedMemory[] | null; selected: SharedMemory[];
  composing: boolean; skipped: boolean; setSkipped: (value: boolean) => void;
  failed: boolean; reload: () => void; close: () => void; save: (mutation: MemoryChange) => Promise<void>;
}) {
  const { t } = useLocale();
  const [editing, setEditing] = useState<SharedMemory | 'new' | null>(seed === undefined ? null : 'new');
  const [kind, setKind] = useState<MemoryKind>('project');
  const [text, setText] = useState(seed ?? '');
  const [deleting, setDeleting] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (mutation: MemoryChange) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await save(mutation);
      setEditing(null);
      setDeleting(null);
    } catch (e) {
      const stale = String(e).includes('STALE_MEMORY');
      if (stale) reload();
      setError(t(stale ? 'memory.stale' : String(e).includes('DUPLICATE_MEMORY') ? 'memory.duplicate' : 'memory.saveFailed'));
    } finally {
      setBusy(false);
    }
  };
  const startEdit = (item?: SharedMemory) => {
    setEditing(item ?? 'new');
    setText(item?.text ?? '');
    setKind(item?.kind ?? 'project');
    setDeleting(null);
    setError('');
  };
  const count = Array.from(text.trim()).length;
  return (
    <Dialog open onOpenChange={next => { if (!next && !busy) close(); }}>
      <DialogContent className="flex max-w-xl flex-col gap-4" closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Brain className="h-5 w-5" />{t('memory.title')}</DialogTitle>
          <DialogDescription title={dir} className="truncate text-xs">{dir}</DialogDescription>
        </DialogHeader>
        {editing ? (
          <>
            <div className="flex flex-wrap gap-1">
              {memoryKinds.map(k => (
                <Button key={k} type="button" size="sm" aria-pressed={kind === k} disabled={busy || editing !== 'new'}
                  variant={kind === k ? 'secondary' : 'ghost'} onClick={() => setKind(k)}>{t('memory.' + k)}</Button>
              ))}
            </div>
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">{t(kind === 'preference' ? 'memory.global' : kind === 'experience' ? 'memory.match' : 'memory.local')}</p>
              <Textarea autoFocus value={text} disabled={busy} className="min-h-36 resize-y"
                aria-label={t('memory.content')} placeholder={t('memory.example')} onChange={e => setText(e.target.value)} />
              <div className="flex justify-between gap-3 text-xs text-muted-foreground">
                <span>{t('memory.privacy')}</span><span className={count > 500 ? 'text-destructive' : ''}>{count}/500</span>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" disabled={busy} onClick={() => {
                if (seed !== undefined) close();
                else { setEditing(null); setError(''); }
              }}>{t('common.cancel')}</Button>
              <Button type="button" disabled={busy || !count || count > 500} onClick={() => void run(editing === 'new'
                ? { action:'add', kind, text } : { action:'edit', item:reference(editing), enabled:editing.enabled, text })}>
                {t('common.save')}
              </Button>
            </div>
          </>
        ) : (
          <>
            {composing && <label className="flex items-center justify-between gap-3 text-sm font-medium">
              {t('memory.use', {count:selected.length})}
              <Switch checked={!skipped} onCheckedChange={value => setSkipped(!value)} />
            </label>}
            <p className="text-xs text-muted-foreground">{t('memory.hint')}</p>
            {failed ? <Button variant="outline" onClick={reload}>{t('memory.retry')}</Button>
              : !items ? <p>{t('common.loading')}</p>
              : items.length === 0 ? <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">{t('memory.empty')}</p>
              : <div className="min-h-0 divide-y overflow-y-auto">
                {items.map(item => (
                  <div key={item.id} className="flex items-start gap-2 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span>{t('memory.'+item.kind)}</span>
                        <span>{new Date(item.updatedAt).toLocaleDateString()}</span>
                        {selected.includes(item) && <span className="font-medium text-primary">{t('memory.included')}</span>}
                      </div>
                      <p className={cn('whitespace-pre-wrap break-words text-sm', !item.enabled && 'text-muted-foreground')}>{item.text}</p>
                      {deleting === item.id && <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                        {t('memory.confirm')}
                        <Button variant="ghost" size="sm" disabled={busy} onClick={() => setDeleting(null)}>{t('common.cancel')}</Button>
                        <Button variant="destructive" size="sm" disabled={busy} onClick={() => void run({action:'delete',item:reference(item)})}>{t('common.delete')}</Button>
                      </div>}
                    </div>
                    <div className="flex items-center gap-1">
                      <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={t('common.edit')} disabled={busy}
                        onClick={() => startEdit(item)}><Pencil className="h-4 w-4" /></Button>
                      <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={t('common.delete')} disabled={busy}
                        onClick={() => setDeleting(item.id)}><Trash2 className="h-4 w-4" /></Button>
                      <Switch aria-label={t('memory.enable')} checked={item.enabled} disabled={busy}
                        onCheckedChange={enabled => void run({action:'edit',item:reference(item),text:item.text,enabled})} />
                    </div>
                  </div>
                ))}
              </div>}
            <Button type="button" disabled={busy || !items || failed} onClick={() => startEdit()} className="gap-2">
              <Plus className="h-4 w-4" />{t('memory.add')}
            </Button>
          </>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </DialogContent>
    </Dialog>
  );
}
