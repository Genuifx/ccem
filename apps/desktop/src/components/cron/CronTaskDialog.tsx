import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CronTask, CronWecomNotification } from '@/store';
import type { CronHermesNotification } from '@/lib/hermes-ipc';
import type { WecomTaskBindingOption } from '@/lib/tauri-ipc';
import { useLocale } from '@/locales';
import { useTauriCommands } from '@/hooks/useTauriCommands';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { ChevronDown, FolderOpen } from '@/lib/lucide-react';
import { cn } from '@/lib/utils';
import { ClaudeTaskProfile } from './ClaudeTaskProfile';
import { CronEditor } from './CronEditor';
import { HermesNotificationPicker } from './HermesNotificationPicker';

export interface CronTaskFormData {
  name: string;
  cronExpression: string;
  prompt: string;
  workingDir: string;
  envName?: string;
  executionProfile: CronTask['executionProfile'];
  maxBudgetUsd?: number | null;
  allowedTools?: string[];
  disallowedTools?: string[];
  requiredSkills?: string[];
  timeoutSecs?: number;
  templateId?: string;
  wecomNotification?: CronWecomNotification | null;
  hermesNotification?: CronHermesNotification | null;
}

/** What the dialog edits: an existing task, or a new one with optional starting values. */
export interface CronTaskDialogTarget {
  task?: CronTask;
  draft?: Partial<Pick<CronTask, 'name' | 'cronExpression' | 'prompt' | 'workingDir' | 'templateId'>>;
}

const MODAL_SELECT_CONTENT_CLS = '!z-[160]';
// Match Input: the glass trigger has no visible edge on an opaque dialog.
const SELECT_TRIGGER_CLS = 'h-10 rounded-md border border-solid border-input bg-background';
const MIN_TIMEOUT_MINUTES = 0.5;

function parseToolListInput(input: string) {
  return Array.from(new Set(input.split(/[\n,]+/).map((value) => value.trim()).filter(Boolean)));
}

function normalizeWecomPeerComparable(peerId: string) {
  return peerId.trim().replace(/^(single|group):/, '');
}

function initialForm({ task, draft }: CronTaskDialogTarget) {
  const source = task ?? draft;
  return {
    name: source?.name ?? '',
    cronExpression: source?.cronExpression ?? '0 9 * * 1-5',
    prompt: source?.prompt ?? '',
    workingDir: source?.workingDir ?? '',
    envName: task?.envName ?? '',
    executionProfile: task?.executionProfile ?? 'conservative' as CronTask['executionProfile'],
    timeoutMinutes: String((task?.timeoutSecs ?? 300) / 60),
    budget: task?.maxBudgetUsd != null ? String(task.maxBudgetUsd) : '',
    allowedTools: (task?.allowedTools ?? []).join(', '),
    disallowedTools: (task?.disallowedTools ?? []).join(', '),
    requiredSkills: (task?.requiredSkills ?? []).join(', '),
    hermesNotification: task?.hermesNotification ?? null as CronHermesNotification | null,
    notifyWecom: Boolean(task?.wecomNotification?.enabled),
    wecomBotId: task?.wecomNotification?.botId ?? '',
    wecomPeerId: task?.wecomNotification?.peerId ?? '',
  };
}

type Form = ReturnType<typeof initialForm>;
type FieldError = 'name' | 'prompt' | 'cronExpression' | 'workingDir' | 'timeoutMinutes' | 'budget';

function Field({ id, label, error, hint, className, children }: {
  id?: string; label: string; error?: string; hint?: string; className?: string; children: ReactNode;
}) {
  return (
    <div className={cn('min-w-0 space-y-1.5', className)}>
      <Label htmlFor={id} className="text-xs font-medium text-muted-foreground">{label}</Label>
      {children}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p>
        : hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function Disclosure({ label, defaultOpen, children }: { label: string; defaultOpen: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex items-center gap-1.5 rounded-md text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronDown className={cn('h-3.5 w-3.5 transition-transform duration-150', !open && '-rotate-90')} />
        {label}
      </button>
      {open && <div className="space-y-4 pt-4">{children}</div>}
    </div>
  );
}

function CronTaskForm({ target, environments, onDirtyChange, confirmingDiscard, onKeepEditing, onDiscard, onCancel, onSave }: {
  target: CronTaskDialogTarget;
  environments: { name: string }[];
  onDirtyChange: (dirty: boolean) => void;
  confirmingDiscard: boolean;
  onKeepEditing: () => void;
  onDiscard: () => void;
  onCancel: () => void;
  onSave: (data: CronTaskFormData) => Promise<void>;
}) {
  const { t } = useLocale();
  const { openDirectoryPicker, getWecomTaskBindingOptions } = useTauriCommands();
  const [initial] = useState(() => initialForm(target));
  const [form, setForm] = useState<Form>(initial);
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [useManualWecomTarget, setUseManualWecomTarget] = useState(false);
  const [wecomOptions, setWecomOptions] = useState<WecomTaskBindingOption[]>([]);
  const formRef = useRef<HTMLFormElement>(null);
  const set = (patch: Partial<Form>) => { setForm((current) => ({ ...current, ...patch })); setSaveError(''); };

  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);

  useEffect(() => {
    getWecomTaskBindingOptions().then(setWecomOptions).catch(() => setWecomOptions([]));
  }, [getWecomTaskBindingOptions]);

  const { notifyWecom, wecomBotId, wecomPeerId } = form;
  const wecomTargets = useMemo(() => wecomOptions.flatMap((bot) => bot.targets.map((item, index) => ({
    id: `${bot.botId}::${index}`,
    botId: bot.botId,
    peerId: item.peerId,
    label: `${bot.name} · ${item.label}${item.isDefault ? ` · ${t('cron.wecomDefaultTarget')}` : ''}`,
  }))), [t, wecomOptions]);
  const selectedWecomTarget = useManualWecomTarget ? '__manual__'
    : !wecomBotId.trim() && !wecomPeerId.trim() ? '__default__'
    : wecomTargets.find((item) => item.botId === wecomBotId.trim()
      && normalizeWecomPeerComparable(item.peerId) === normalizeWecomPeerComparable(wecomPeerId))?.id ?? '__manual__';

  const timeoutMinutes = Number(form.timeoutMinutes);
  const budget = form.budget.trim() ? Number(form.budget) : null;
  const errors: Partial<Record<FieldError, string>> = {};
  if (!form.name.trim()) errors.name = t('cron.requiredName');
  if (!form.prompt.trim()) errors.prompt = t('cron.requiredPrompt');
  if (!form.cronExpression.trim()) errors.cronExpression = t('cron.requiredSchedule');
  if (!form.workingDir.trim()) errors.workingDir = t('cron.requiredWorkingDir');
  if (!(timeoutMinutes >= MIN_TIMEOUT_MINUTES)) errors.timeoutMinutes = t('cron.invalidTimeout');
  if (budget !== null && !(budget > 0)) errors.budget = t('cron.invalidBudget');
  const shown = submitted ? errors : {};
  const invalid = (field: FieldError) => (shown[field] ? { 'aria-invalid': true, className: 'border-destructive' } : {});

  const save = async () => {
    setSubmitted(true);
    if (Object.keys(errors).length > 0) {
      requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    setSaving(true);
    setSaveError('');
    try {
      await onSave({
        name: form.name.trim(),
        cronExpression: form.cronExpression.trim(),
        prompt: form.prompt.trim(),
        workingDir: form.workingDir.trim(),
        envName: form.envName || undefined,
        executionProfile: form.executionProfile,
        maxBudgetUsd: budget,
        allowedTools: parseToolListInput(form.allowedTools),
        disallowedTools: parseToolListInput(form.disallowedTools),
        requiredSkills: parseToolListInput(form.requiredSkills),
        timeoutSecs: Math.round(timeoutMinutes * 60),
        templateId: target.draft?.templateId ?? undefined,
        hermesNotification: form.hermesNotification,
        wecomNotification: notifyWecom ? {
          enabled: true,
          botId: wecomBotId.trim() || null,
          peerId: wecomPeerId.trim() || null,
        } : null,
      });
    } catch (error) {
      setSaveError(typeof error === 'string' ? error : t('cron.taskSaveFailed'));
      setSaving(false);
    }
  };

  const environmentNames = environments.map((environment) => environment.name);
  if (form.envName && !environmentNames.includes(form.envName)) environmentNames.unshift(form.envName);

  return (
    <form ref={formRef} noValidate onSubmit={(event) => { event.preventDefault(); void save(); }} className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 pb-6 pt-1">
        <Field id="cron-name" label={t('cron.taskName')} error={shown.name}>
          <Input id="cron-name" value={form.name} onChange={(event) => set({ name: event.target.value })} placeholder={t('cron.taskNamePlaceholder')} {...invalid('name')} />
        </Field>
        <Field id="cron-prompt" label={t('cron.prompt')} error={shown.prompt}>
          <Textarea id="cron-prompt" rows={4} value={form.prompt} onChange={(event) => set({ prompt: event.target.value })} placeholder={t('cron.promptPlaceholder')} {...invalid('prompt')} />
        </Field>
        <Field label={t('cron.schedule')} error={shown.cronExpression}>
          <CronEditor value={form.cronExpression} onChange={(cronExpression) => set({ cronExpression })} />
        </Field>
        <Field id="cron-dir" label={t('cron.workingDir')} error={shown.workingDir}>
          <div className="flex gap-2">
            <Input id="cron-dir" value={form.workingDir} onChange={(event) => set({ workingDir: event.target.value })} placeholder="/path/to/project" spellCheck={false} {...invalid('workingDir')} />
            <Button type="button" variant="secondary" className="shrink-0 px-3" aria-label={t('common.browse')} title={t('common.browse')} onClick={async () => { const directory = await openDirectoryPicker(); if (directory) set({ workingDir: directory }); }}>
              <FolderOpen className="h-4 w-4" />
            </Button>
          </div>
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field id="cron-env" label={t('cron.environment')}>
            <Select value={form.envName || '__default__'} onValueChange={(value) => set({ envName: value === '__default__' ? '' : value })}>
              <SelectTrigger id="cron-env" variant="plain" className={SELECT_TRIGGER_CLS}><SelectValue /></SelectTrigger>
              <SelectContent className={MODAL_SELECT_CONTENT_CLS}>
                <SelectItem value="__default__">{t('cron.envDefault')}</SelectItem>
                {environmentNames.map((name) => <SelectItem key={name} value={name}>{name}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
          <Field
            id="cron-profile"
            label={t('cron.executionProfile')}
            hint={t(form.executionProfile === 'conservative' ? 'cron.profileConservativeDesc' : form.executionProfile === 'standard' ? 'cron.profileStandardDesc' : 'cron.profileAutonomousDesc')}
          >
            <Select value={form.executionProfile} onValueChange={(value) => set({ executionProfile: value as CronTask['executionProfile'] })}>
              <SelectTrigger id="cron-profile" variant="plain" className={SELECT_TRIGGER_CLS}><SelectValue /></SelectTrigger>
              <SelectContent className={MODAL_SELECT_CONTENT_CLS}>
                <SelectItem value="conservative">{t('cron.profileConservative')}</SelectItem>
                <SelectItem value="standard">{t('cron.profileStandard')}</SelectItem>
                <SelectItem value="autonomous">{t('cron.profileAutonomous')}</SelectItem>
              </SelectContent>
            </Select>
          </Field>
        </div>
        <HermesNotificationPicker value={form.hermesNotification} onChange={(hermesNotification) => set({ hermesNotification })} />

        <Disclosure label={t('cron.legacyNotification')} defaultOpen={initial.notifyWecom}>
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="cron-wecom" className="text-xs font-normal text-muted-foreground">{t('cron.wecomNotificationDesc')}</Label>
            <Switch id="cron-wecom" checked={notifyWecom} onCheckedChange={(checked) => set({ notifyWecom: checked })} />
          </div>
          {notifyWecom && (
            <Field label={t('cron.wecomTarget')}>
              <Select
                value={selectedWecomTarget}
                onValueChange={(value) => {
                  setUseManualWecomTarget(value === '__manual__');
                  if (value === '__default__') set({ wecomBotId: '', wecomPeerId: '' });
                  const item = wecomTargets.find((candidate) => candidate.id === value);
                  if (item) set({ wecomBotId: item.botId, wecomPeerId: item.peerId });
                }}
              >
                <SelectTrigger variant="plain" className={SELECT_TRIGGER_CLS}><SelectValue /></SelectTrigger>
                <SelectContent className={MODAL_SELECT_CONTENT_CLS}>
                  <SelectItem value="__default__">{t('cron.wecomDefaultTarget')}</SelectItem>
                  {wecomTargets.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}
                  <SelectItem value="__manual__">{t('cron.wecomManualTarget')}</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          )}
          {notifyWecom && selectedWecomTarget === '__manual__' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field id="cron-wecom-bot" label={t('cron.wecomBotId')}>
                <Input id="cron-wecom-bot" className="font-mono" value={wecomBotId} onChange={(event) => { setUseManualWecomTarget(true); set({ wecomBotId: event.target.value }); }} placeholder="aibot..." />
              </Field>
              <Field id="cron-wecom-peer" label={t('cron.wecomPeerId')}>
                <Input id="cron-wecom-peer" className="font-mono" value={wecomPeerId} onChange={(event) => { setUseManualWecomTarget(true); set({ wecomPeerId: event.target.value }); }} placeholder="group:chatid" />
              </Field>
            </div>
          )}
        </Disclosure>

        <Disclosure label={t('cron.advanced')} defaultOpen={Boolean(initial.budget || initial.allowedTools || initial.disallowedTools || initial.requiredSkills)}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field id="cron-timeout" label={t('cron.timeoutMinutes')} error={shown.timeoutMinutes}>
              <Input id="cron-timeout" type="number" min={MIN_TIMEOUT_MINUTES} step="any" value={form.timeoutMinutes} onChange={(event) => set({ timeoutMinutes: event.target.value })} {...invalid('timeoutMinutes')} />
            </Field>
            <Field id="cron-budget" label={t('cron.budgetUsd')} error={shown.budget}>
              <Input id="cron-budget" type="number" min={0.01} step="any" value={form.budget} onChange={(event) => set({ budget: event.target.value })} placeholder={t('cron.profileBudgetPlaceholder')} {...invalid('budget')} />
            </Field>
            <Field id="cron-allowed" label={t('cron.allowedTools')}>
              <Input id="cron-allowed" value={form.allowedTools} onChange={(event) => set({ allowedTools: event.target.value })} placeholder="Read, Bash, WebFetch" spellCheck={false} />
            </Field>
            <Field id="cron-disallowed" label={t('cron.disallowedTools')}>
              <Input id="cron-disallowed" value={form.disallowedTools} onChange={(event) => set({ disallowedTools: event.target.value })} placeholder="Write, Bash" spellCheck={false} />
            </Field>
          </div>
          <Field id="cron-required-skills" label={t('cron.requiredSkills')} hint={t('cron.requiredSkillsHint')}>
            <Input id="cron-required-skills" value={form.requiredSkills} onChange={(event) => set({ requiredSkills: event.target.value })} placeholder="lightweight-dev-mode, plugin:skill" spellCheck={false} />
          </Field>
          <ClaudeTaskProfile workingDir={form.workingDir} />
        </Disclosure>
      </div>

      <footer className="flex min-h-16 items-center gap-2 border-t border-border/50 px-6 py-3">
        {confirmingDiscard ? <>
          <p role="alert" className="mr-auto text-sm text-foreground">{t('cron.discardPrompt')}</p>
          <Button type="button" size="sm" variant="secondary" onClick={onDiscard}>{t('cron.discard')}</Button>
          <Button type="button" size="sm" autoFocus onClick={onKeepEditing}>{t('cron.keepEditing')}</Button>
        </> : <>
          <p role={saveError ? 'alert' : undefined} className="mr-auto min-w-0 break-words text-xs text-destructive">{saveError}</p>
          <Button type="button" size="sm" variant="secondary" onClick={onCancel}>{t('common.cancel')}</Button>
          <Button type="submit" size="sm" disabled={saving}>{saving ? t('common.processing') : t('common.save')}</Button>
        </>}
      </footer>
    </form>
  );
}

export function CronTaskDialog({ target, environments, onClose, onSave }: {
  target: CronTaskDialogTarget | null;
  environments: { name: string }[];
  onClose: () => void;
  onSave: (target: CronTaskDialogTarget, data: CronTaskFormData) => Promise<void>;
}) {
  const { t } = useLocale();
  // Keeps the form in place while the dialog animates out.
  const shownRef = useRef<{ target: CronTaskDialogTarget; key: number } | null>(null);
  if (target && shownRef.current?.target !== target) {
    shownRef.current = { target, key: (shownRef.current?.key ?? 0) + 1 };
  }
  const shown = shownRef.current;
  const [dirty, setDirty] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  useEffect(() => { setConfirmingDiscard(false); }, [target]);

  const requestClose = () => { if (dirty) setConfirmingDiscard(true); else onClose(); };

  return (
    <Dialog open={target !== null} onOpenChange={(open) => { if (!open) requestClose(); }}>
      <DialogContent
        aria-describedby={undefined}
        closeLabel={t('common.close')}
        className="flex max-h-[min(calc(100vh-3rem),820px)] max-w-2xl flex-col gap-0 overflow-hidden rounded-2xl border-border/50 p-0 shadow-dialog"
      >
        <DialogTitle className="px-6 pb-4 pt-5 text-base">{shown?.target.task ? t('cron.editTask') : t('cron.addTask')}</DialogTitle>
        {shown && (
          <CronTaskForm
            key={shown.key}
            target={shown.target}
            environments={environments}
            onDirtyChange={setDirty}
            confirmingDiscard={confirmingDiscard}
            onKeepEditing={() => setConfirmingDiscard(false)}
            onDiscard={onClose}
            onCancel={requestClose}
            onSave={(data) => onSave(shown.target, data)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
