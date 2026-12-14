import { useState } from 'react';
import type { NativeSessionAttentionState } from '@/components/workspace/workspaceNativeAttention';
import { Button } from './ui/button';
import { t } from '../lib/i18n';
import { cn } from '../lib/utils';

export type ActionReply =
  | { kind: 'permission'; requestId: string; approved: boolean }
  | { kind: 'prompt'; toolUseId: string; expectedAttentionSeq: number; promptType: string; displayText: string; answers: Record<string, string> };

/** The single most urgent decision, pinned above the composer. */
export function ActionCard({ attention, busy, onReply }: { attention: NativeSessionAttentionState; busy: boolean; onReply: (reply: ActionReply) => void }) {
  const permission = attention.permissions[0];
  const prompt = attention.prompts[0];
  const [selected, setSelected] = useState<Record<number, string[]>>({});

  if (permission) {
    return (
      <div className="mx-3 mb-2 rounded-lg border border-warning/60 bg-warning/10 p-3" data-testid="action-permission">
        <div className="text-xs font-medium text-muted-foreground">{t('permissionTitle')}</div>
        <div className="mt-1 text-sm font-medium">{permission.toolName}</div>
        {permission.inputSummary ? <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-card p-2 text-xs">{permission.inputSummary}</pre> : null}
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button variant="outline" disabled={busy} onClick={() => onReply({ kind: 'permission', requestId: permission.requestId, approved: false })}>{t('deny')}</Button>
          <Button disabled={busy} onClick={() => onReply({ kind: 'permission', requestId: permission.requestId, approved: true })} data-testid="action-allow">{t('allow')}</Button>
        </div>
      </div>
    );
  }

  if (!prompt) return null;
  const base = { kind: 'prompt' as const, toolUseId: prompt.toolUseId, expectedAttentionSeq: prompt.eventSeq };

  if (prompt.prompt.prompt_type === 'plan_exit') {
    const replies = (prompt.prompt.allowed_prompts ?? []).filter(Boolean);
    const approve = replies[0] ?? '继续执行';
    return (
      <div className="mx-3 mb-2 rounded-lg border border-primary/40 bg-primary/5 p-3" data-testid="action-plan">
        <div className="text-xs font-medium text-muted-foreground">{t('planTitle')}</div>
        {prompt.prompt.plan_summary ? <div className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-sm">{prompt.prompt.plan_summary}</div> : null}
        <Button className="mt-3 w-full" disabled={busy} onClick={() => onReply({ ...base, promptType: 'plan_exit', displayText: approve, answers: { decision: 'approve', approval: approve } })}>
          {approve}
        </Button>
      </div>
    );
  }

  if (prompt.prompt.prompt_type !== 'ask_user_question') return null;
  const questions = prompt.prompt.questions;
  const complete = questions.every((_, index) => (selected[index] ?? []).length > 0);
  const toggle = (index: number, label: string, multi: boolean) => setSelected((current) => {
    const values = current[index] ?? [];
    const next = multi ? (values.includes(label) ? values.filter((v) => v !== label) : [...values, label]) : [label];
    return { ...current, [index]: next };
  });
  const submit = () => {
    const answers: Record<string, string> = {};
    const lines: string[] = [];
    questions.forEach((question, index) => {
      const value = (selected[index] ?? []).join(', ');
      answers[question.question] = value;
      lines.push(questions.length === 1 ? value : `${index + 1}. ${question.header || question.question}: ${value}`);
    });
    onReply({ ...base, promptType: 'ask_user_question', displayText: lines.join('\n'), answers });
  };

  return (
    <div className="mx-3 mb-2 max-h-[50vh] overflow-auto rounded-lg border border-primary/40 bg-primary/5 p-3" data-testid="action-question">
      <div className="text-xs font-medium text-muted-foreground">{t('questionTitle')}</div>
      {questions.map((question, index) => (
        <div key={index} className="mt-2">
          <div className="text-sm font-medium">{question.question}</div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {question.options.map((option) => (
              <button
                key={option.label}
                type="button"
                onClick={() => toggle(index, option.label, question.multiSelect)}
                className={cn('rounded-full border px-3 py-1.5 text-sm', (selected[index] ?? []).includes(option.label) ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card')}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      ))}
      <Button className="mt-3 w-full" disabled={busy || !complete} onClick={submit}>{t('submitAnswer')}</Button>
    </div>
  );
}
