import { useCallback, useState } from 'react';
import { WorkspaceSessionComposer } from '@/components/workspace/WorkspaceSessionComposer';
import type { ComposerSubmitPayload } from '@/components/workspace/composerAttachments';
import type { ComposerSubmitResult } from '@/components/workspace/composerSubmissionResult';
import { ArrowUp, LoaderCircle, Square } from '@/lib/lucide-react';
import { useLocale } from '@/locales';
import { cn } from '@/lib/utils';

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
 * The desktop split-view composer (`compact`), driven over the relay. The
 * remote protocol only carries text, so the "+" menu (attachments, session
 * references, plan mode) is hidden and skills/@file search are not wired.
 */
export function Composer({
  disabled,
  processing,
  onSend,
  onStop,
}: {
  disabled: boolean;
  processing: boolean;
  onSend: (text: string) => Promise<void>;
  onStop: () => Promise<void>;
}) {
  const { t } = useLocale();
  const [value, setValue] = useState('');
  const [stopping, setStopping] = useState(false);
  const hasInput = value.trim().length > 0;
  const showStop = processing && !hasInput;

  const submit = useCallback(async (payload: ComposerSubmitPayload): Promise<ComposerSubmitResult> => {
    const text = payload.text.trim();
    if (!text) return false;
    try {
      await onSend(text);
      return true;
    } catch {
      // The screen surfaces the error; returning false keeps the draft.
      return false;
    }
  }, [onSend]);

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
        hideQuickMenu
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
