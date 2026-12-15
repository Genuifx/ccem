import { useCallback, useState } from 'react';
import { WorkspaceSessionComposer } from '@/components/workspace/WorkspaceSessionComposer';
import {
  buildComposerPromptPreview,
  buildComposerPromptText,
  extractComposerImagePayloads,
  type ComposerImagePayload,
  type ComposerSubmitPayload,
} from '@/components/workspace/composerAttachments';
import type { WorkspaceComposerProvider } from '@/components/workspace/composerCapabilities';
import type { ComposerSubmitResult } from '@/components/workspace/composerSubmissionResult';
import { ArrowUp, LoaderCircle, Square } from '@/lib/lucide-react';
import { useLocale } from '@/locales';
import { cn } from '@/lib/utils';
import { shrinkImagesForRelay } from '../lib/relayImages';

// Mirrors the desktop pane's plan-mode dispatch (WorkspaceNativeSessionView.buildDispatchText).
export function applyPlanMode(text: string, provider: string, permMode: string): string {
  if (provider === 'codex') return text.startsWith('/plan') ? text : `/plan ${text}`;
  if (permMode === 'plan') return text;
  return [
    'Stay in planning mode for this reply.',
    'Outline the plan only and wait for confirmation before executing changes.',
    '',
    text,
  ].join('\n');
}

// Same icon the desktop split pane shows while a turn runs and the box is empty.
function ProcessingActionIcon({ stopping }: { stopping: boolean }) {
  return (
    <span className="relative inline-flex h-4 w-4 items-center justify-center">
      <LoaderCircle className="h-4 w-4 animate-spin opacity-80" />
      <Square className={cn('absolute h-2.5 w-2.5', stopping ? 'opacity-0' : 'fill-current stroke-[2.5]')} />
    </span>
  );
}

/**
 * The desktop split-view composer (`compact`), driven over the relay. The "+"
 * menu keeps what a phone can do: files (uploaded to the Mac by the invoke
 * stub), photos and plan mode. Session references are hidden; skills/@file
 * search are not wired.
 */
export function Composer({
  disabled,
  processing,
  provider,
  permMode,
  onSend,
  onStop,
}: {
  disabled: boolean;
  processing: boolean;
  provider: string;
  permMode: string;
  onSend: (text: string, images: ComposerImagePayload[], displayText?: string) => Promise<void>;
  onStop: () => Promise<void>;
}) {
  const { t } = useLocale();
  const [value, setValue] = useState('');
  const [stopping, setStopping] = useState(false);
  const [planMode, setPlanMode] = useState(false);
  const hasInput = value.trim().length > 0;
  const showStop = processing && !hasInput;

  const submit = useCallback(async (payload: ComposerSubmitPayload): Promise<ComposerSubmitResult> => {
    const prompt = buildComposerPromptText(payload.text, payload.attachments).trim();
    const rawImages = extractComposerImagePayloads(payload.attachments);
    if (!prompt && rawImages.length === 0) return false;
    try {
      const images = await shrinkImagesForRelay(rawImages);
      const text = planMode && prompt ? applyPlanMode(prompt, provider, permMode) : prompt;
      // Like the desktop pane: the transcript shows what was typed plus an
      // attachment summary; the plan instruction and file list go to the model only.
      const display = buildComposerPromptPreview(payload.displayText ?? payload.text, payload.attachments);
      await onSend(text, images, display !== text ? display : undefined);
      return true;
    } catch {
      // The screen surfaces the error; returning false keeps the draft.
      return false;
    }
  }, [onSend, permMode, planMode, provider]);

  const stop = useCallback(async () => {
    setStopping(true);
    try {
      await onStop();
    } finally {
      setStopping(false);
    }
  }, [onStop]);

  return (
    <div className="pb-[env(safe-area-inset-bottom)]" data-testid="composer">
      <WorkspaceSessionComposer
        compact
        hidePickSessionAction
        provider={(provider === 'codex' || provider === 'agy' ? provider : 'claude') as WorkspaceComposerProvider}
        planModeEnabled={planMode}
        onPlanModeEnabledChange={setPlanMode}
        value={value}
        onValueChange={setValue}
        onSubmit={submit}
        placeholder={t('workspace.splitComposerPlaceholder')}
        disabled={disabled}
        canSubmit={!disabled && hasInput}
        submitLabel={t('workspace.composeSend')}
        primaryActionLabel={showStop ? t('workspace.nativeStop') : t('workspace.composeSend')}
        primaryActionIcon={showStop ? <ProcessingActionIcon stopping={stopping} /> : <ArrowUp className="h-4 w-4" />}
        primaryActionDisabled={showStop ? stopping : undefined}
        onPrimaryAction={showStop ? () => void stop() : undefined}
        escInterruptAvailable={processing}
        onEscInterrupt={() => void stop()}
      />
    </div>
  );
}
