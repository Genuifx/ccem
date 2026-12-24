import {
  memo,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type TextareaHTMLAttributes,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { toast } from 'sonner';
import { readNativeWebviewZoom } from '@/hooks/useZoom';
import { isComposerFileDropInside } from './composerFileDrop';
import { isRecoveringWebcontent } from '@/lib/webcontentRecovery';
import { COMPOSER_DELIVERY_UNCERTAIN_TOAST_ID, type ComposerSubmitResult } from './composerSubmissionResult';
import { toRecoveredComposerDraft } from './composerRecovery';
import { ComposerAttachmentChip, formatImageSize } from './ComposerAttachmentChip';
import {
  beginRecoveryDraftSubmission,
  discardRejectedRecoveryDraft,
  finishRecoveryDraftSubmission,
  readRecoveryDraft,
  readRejectedRecoveryDrafts,
  writeRecoveryDraft,
} from '@/lib/recoveryDrafts';
import {
  AlertCircle,
  ArrowUp,
  Box,
  Clock,
  Command,
  FolderTree,
  ListChecks,
  LoaderCircle,
  MessageSquareQuote,
  Paperclip,
  Square,
  X,
  Zap,
} from '@/lib/lucide-react';
import { PromptArea } from '@/components/prompt-area';
import { buildComposerRouteShortcutHandler } from '@/components/workspace/composerRouteShortcut';
import {
  COMPOSER_ESC_INTERRUPT_ARM_TIMEOUT_MS,
  decideComposerEscInterrupt,
} from '@/components/workspace/composerEscInterrupt';
import { segmentsToPlainText } from '@/components/segment-helpers';
import { TriggerPopover } from '@/components/trigger-popover';
import { ComposerSessionReferencePanel, ComposerSessionReferenceStrip } from './ComposerSessionReferencePanel';
import { sessionReferenceClient, type SessionReferenceClient } from './sessionReferenceClient';
import {
  handoffDraftText, MAX_SESSION_REFERENCES, resolveComposerSessionReferences,
  restoreComposerSessionReferences, selectedSessionReferences, serializeComposerSessionReferences,
  sessionReferenceFromChip, sessionReferenceSuggestions,
  type ComposerSessionReference,
} from './composerSessionReferences';
import type {
  ChipClickContext,
  ChipSegment,
  PromptAreaHandle,
  PromptAreaTriggerPanelState,
  Segment,
  TriggerConfig,
  TriggerSuggestion,
} from '@/components/types';
import { Button, type ButtonProps } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type {
  NativeQueuedInputSnapshotItem,
  SelectedSkillContent,
  WorkspaceFileSuggestion,
} from '@/lib/tauri-ipc';
import { createReentryGuard, type ReentryGuard } from '@/lib/asyncGuard';
import { ccemMotion, clearMotionProps, gsap, shouldReduceMotion, useGSAP } from '@/lib/gsapMotion';
import {
  animateQueueRowEnter,
  animateQueueRowLeave,
  captureQueueFlightSource,
  isQueueFlightFresh,
  mergeQueuePresenceRows,
  runQueueFlight,
  type QueueFlightSource,
  type QueuePresenceRow,
} from './composerQueueMotion';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import type { InstalledSkill, LaunchClient } from '@/store';
import {
  getComposerCapabilities,
  type ComposerCommandDefinition,
  type WorkspaceComposerProvider,
} from './composerCapabilities';
import {
  createComposerFileAttachment,
  createComposerImageAttachment,
  createComposerImagePlaceholder,
  createComposerTextAttachment,
  ensureComposerImagePlaceholders,
  getComposerImageAttachmentSrc,
  getNextComposerImagePlaceholderIndex,
  isLargeComposerPaste,
  loadComposerRecentFiles,
  mergeComposerAttachments,
  revokeComposerImageUrls,
  saveComposerRecentFile,
  validateComposerImageFile,
  type ComposerAttachment,
  type ComposerImageAttachment,
  type ComposerRecentFile,
  type ComposerSubmitPayload,
} from './composerAttachments';
import {
  buildComposerDisplayText,
  buildComposerPromptWithSelectedSkills,
  buildComposerSuggestions,
  composerTextMayContainSkillReference,
  parseComposerTokens,
  selectedSkillFilesFromComposerText,
  type ComposerSuggestion,
  type ComposerToken,
  type ComposerTokenKind,
} from './composerModel';
import { composerSegmentsReferenceImageAttachment } from './composerImageReferences';
import { WorkspaceComposerAnnotations } from './WorkspaceAnnotations';
import { ComposerEnginePicker, ComposerQuickMenu } from './ComposerToolbarMenus';
import { useTeamsContext } from '@/components/team/TeamsContext';
import { dockSeat } from '@/components/team/teamModel';
import { canCarryTeamRequest, withTeamRequest, type TeamDraft } from '@/components/team/teamRequest';
import {
  WorkspaceRoutePill,
  ComposerRouteDraftRow,
  ComposerRouteDraftPill,
} from './WorkspaceRouter';
import {
  isRouteDraftPillVisible,
  isRouteDraftRowVisible,
  toggleComposerRouteDraft,
  type ComposerRouteDraft,
} from './composerRouteDraft';
import {
  buildComposerPromptWithAnnotations,
  parseWorkspacePromptAnnotations,
  type WorkspaceAnnotation,
} from './workspaceAnnotationModel';

function skillReadErrorLabel(skillFile: string, name?: string | null): string {
  const trimmedName = name?.trim();
  if (trimmedName) {
    return trimmedName;
  }
  const segments = skillFile.split('/').filter(Boolean);
  const fileName = segments[segments.length - 1];
  // Skill files are conventionally named SKILL.md; the parent directory is the
  // skill identity users recognize.
  if (fileName && fileName !== 'SKILL.md') {
    return fileName;
  }
  return segments[segments.length - 2] || skillFile;
}

export interface ComposerQueuedMessage {
  id: string;
  text: string;
  displayText?: string;
  planMode?: boolean;
  attachments?: ComposerAttachment[];
  deliveryState?: NativeQueuedInputSnapshotItem['delivery_state'];
  removable?: boolean;
  flushable?: boolean;
}

interface WorkspaceSessionComposerProps {
  value: string;
  valueRevision?: number;
  recoveryDraftKey?: string;
  onValueChange: (value: string) => void;
  onLocalEditsChange?: (hasEdits: boolean) => void;
  onSubmit: (payload: ComposerSubmitPayload) => ComposerSubmitResult | Promise<ComposerSubmitResult>;
  placeholder: string;
  suggestedPrompt?: { anchorKey: string; prompt: string } | null;
  /** Dense layout for split-view panes: short prompt area, tight chrome. */
  compact?: boolean;
  /** Remote clients (the phone) cannot list the host's sessions; drop "reference session" from "+". */
  hidePickSessionAction?: boolean;
  /** Whether the owning pane is currently visible; disables native drag-drop listeners while hidden. */
  isVisible?: boolean;
  /** Spacious centerpiece proportions for the empty-workspace landing view. */
  hero?: boolean;
  disabled?: boolean;
  canSubmit: boolean;
  isSubmitting?: boolean;
  submitLabel: string;
  loadingLabel?: string;
  aboveComposer?: ReactNode;
  floatingAboveComposer?: ReactNode;
  aboveTextarea?: ReactNode;
  onPrimaryAction?: () => void | Promise<void>;
  primaryActionLabel?: string;
  primaryActionIcon?: ReactNode;
  primaryActionDisabled?: boolean;
  primaryActionVariant?: ButtonProps['variant'];
  primaryActionClassName?: string;
  controls?: ReactNode;
  secondaryActions?: ReactNode;
  textareaProps?: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange' | 'placeholder' | 'disabled'>;
  provider?: WorkspaceComposerProvider;
  /** Active native session runtimeId — enables the Route pill above the textarea. */
  routeRuntimeId?: string | null;
  /** Identity of the composer owner, independent of dynamic routing. */
  currentRuntimeId?: string | null;
  /** The open conversation's sidebar key, for the strip of the team it is in. */
  teamSessionKey?: string | null;
  sessionReferencesClient?: SessionReferenceClient;
  onNavigateEnvironments?: () => void;
  /**
   * New-session Dynamic Routing opt-in draft (compose/history composers).
   * When provided AND the provider can route, the "+" menu gains the
   * 「动态路由」 row and an opted-in draft shows the draft route pill.
   */
  routeDraft?: ComposerRouteDraft | null;
  onRouteDraftChange?: (draft: ComposerRouteDraft) => void;
  installedSkills?: InstalledSkill[];
  onRefreshSkills?: () => Promise<InstalledSkill[]>;
  workspaceCommands?: ComposerCommandDefinition[];
  workingDir?: string | null;
  searchWorkspaceFiles?: (
    workingDir: string,
    query?: string,
    limit?: number,
  ) => Promise<WorkspaceFileSuggestion[]>;
  planModeEnabled?: boolean;
  onPlanModeEnabledChange?: (enabled: boolean) => void;
  planModeAvailable?: boolean;
  planModeHint?: string;
  codexInstalled?: boolean;
  agyInstalled?: boolean;
  opencodeInstalled?: boolean;
  onLaunchNewSession?: (client: LaunchClient) => void;
  queuedMessages?: ComposerQueuedMessage[];
  onFlushQueuedMessages?: () => void | Promise<void>;
  onRemoveQueuedMessage?: (id: string) => void;
  queueCanFlush?: boolean;
  /** Interrupts the running turn so the queue drains right away. */
  onSteerQueuedMessages?: () => void | Promise<void>;
  queueCanSteer?: boolean;
  annotations?: WorkspaceAnnotation[];
  onUpdateAnnotation?: (id: string, note: string) => boolean;
  onRemoveAnnotation?: (id: string) => void;
  onClearAnnotations?: () => void;
  onAnnotationsSent?: (submitted: WorkspaceAnnotation[]) => void;
  onAnnotationsRestore?: (submitted: WorkspaceAnnotation[]) => boolean;
  /** Whether the owning session is running, so Esc inside the composer arms a confirm-interrupt. */
  escInterruptAvailable?: boolean;
  /** Performs the session interrupt after the second Esc confirmation. */
  onEscInterrupt?: () => void | Promise<void>;
}

function suggestionIcon(kind: ComposerSuggestion['kind']) {
  switch (kind) {
    case 'skill':
      return <Box className="h-3.5 w-3.5" strokeWidth={2.05} />;
    case 'command':
      return <Command className="h-3.5 w-3.5" />;
    case 'file':
      return <FolderTree className="h-3.5 w-3.5" />;
    default:
      return null;
  }
}

function SkillGlyphBadge({
  disabled = false,
  className,
}: {
  disabled?: boolean;
  className?: string;
}) {
  return (
    <span className={cn(
      'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] border shadow-[inset_0_1px_0_hsl(var(--glass-border-light)/0.14)]',
      disabled
        ? 'border-destructive/15 bg-destructive/[0.055] text-destructive'
        : 'border-primary/15 bg-primary/[0.065] text-primary',
      className,
    )}>
      <Box className="h-4 w-4" strokeWidth={2.1} />
    </span>
  );
}

type ComposerPromptChipKind = ComposerTokenKind | 'image';

interface ComposerPromptChipData {
  kind: ComposerPromptChipKind;
  suggestion?: ComposerSuggestion;
  path?: string;
  attachmentId?: string;
  placeholder?: string;
  name?: string;
}

interface InlineSkillPopoverState {
  token: ComposerToken;
  anchor: {
    left: number;
    top: number;
    width: number;
    height: number;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readComposerPromptChipData(value: unknown): ComposerPromptChipData | null {
  if (!isRecord(value) || typeof value.kind !== 'string') {
    return null;
  }
  if (value.kind !== 'skill' && value.kind !== 'command' && value.kind !== 'file' && value.kind !== 'image') {
    return null;
  }

  return {
    kind: value.kind,
    suggestion: isRecord(value.suggestion) ? value.suggestion as unknown as ComposerSuggestion : undefined,
    path: typeof value.path === 'string' ? value.path : undefined,
    attachmentId: typeof value.attachmentId === 'string' ? value.attachmentId : undefined,
    placeholder: typeof value.placeholder === 'string' ? value.placeholder : undefined,
    name: typeof value.name === 'string' ? value.name : undefined,
  };
}

function displayTextForComposerSuggestion(suggestion: ComposerSuggestion): string {
  const trigger = suggestion.label[0];
  if ((trigger === '/' || trigger === '$' || trigger === '@') && suggestion.label.length > 1) {
    return suggestion.label.slice(1);
  }
  return suggestion.label;
}

function composerSuggestionToTriggerSuggestion(suggestion: ComposerSuggestion): TriggerSuggestion {
  const displayText = displayTextForComposerSuggestion(suggestion);
  return {
    value: suggestion.path ?? suggestion.id,
    label: suggestion.label,
    description: suggestion.subtitle,
    icon: suggestionIcon(suggestion.kind),
    badges: suggestion.badges,
    disabled: suggestion.disabled,
    data: {
      kind: suggestion.kind,
      suggestion,
      path: suggestion.path,
      displayText,
    },
  };
}

function selectedTokenFromPromptChip(chip: ChipSegment): ComposerToken | null {
  const data = readComposerPromptChipData(chip.data);
  if (data?.kind !== 'skill' || !data.suggestion?.path || chip.trigger !== '$') {
    return null;
  }

  return {
    id: `skill-chip-${data.suggestion.path}`,
    kind: 'skill',
    raw: `${chip.trigger}${chip.displayText}`,
    display: `${chip.trigger}${chip.displayText}`,
    subtitle: data.suggestion.subtitle,
    path: data.suggestion.path,
    skill: data.suggestion.skill,
  };
}

function removeImageAttachmentFromSegments(
  segments: Segment[],
  attachment: ComposerImageAttachment,
): Segment[] {
  return segments
    .map((segment): Segment | null => {
      if (segment.type === 'chip') {
        const data = readComposerPromptChipData(segment.data);
        const isTargetImage = data?.kind === 'image'
          && (data.attachmentId === attachment.id || data.placeholder === attachment.placeholder);
        return isTargetImage ? null : segment;
      }
      return {
        type: 'text',
        text: segment.text
          .replace(attachment.placeholder, '')
          .replace(/[ \t]{2,}/g, ' '),
      };
    })
    .filter((segment): segment is Segment => Boolean(segment));
}

function ComposerSkillInfoPanel({
  token,
  onClose,
}: {
  token: ComposerToken;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const skill = token.skill;
  const badges = [
    skill?.provider,
    skill?.scope,
    skill?.visibility && skill.visibility !== 'native' ? skill.visibility : undefined,
  ].filter(Boolean) as string[];
  const diagnostics = skill?.diagnostics ?? [];

  return (
    <div
      data-composer-skill-info-panel
      className="rounded-[16px] bg-surface px-3 py-3"
    >
      <div className="space-y-2.5">
        <div className="flex items-start gap-2">
          <SkillGlyphBadge disabled={skill?.disabled} className="mt-0.5 h-7 w-7 rounded-[8px]" />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <p className="truncate text-sm font-semibold text-foreground">
                {skill?.displayName ?? skill?.name ?? token.display}
              </p>
              {badges.slice(0, 3).map((badge) => (
                <span
                  key={badge}
                  className="rounded-[5px] bg-muted/70 px-1.5 py-0.5 text-[9px] font-medium text-muted-foreground"
                >
                  {badge}
                </span>
              ))}
            </div>
            {skill?.description ? (
              <p className="mt-1 line-clamp-3 text-[11px] leading-4 text-muted-foreground">
                {skill.description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            className="rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
            onClick={onClose}
            aria-label={t('common.close')}
            title={t('common.close')}
          >
            <X className="h-3 w-3" />
          </button>
        </div>

        <div className="space-y-1 text-[10px] leading-4 text-muted-foreground">
          {skill?.source || skill?.pluginName || skill?.pluginMarketplace ? (
            <p>
              <span className="text-foreground/75">{t('workspace.composerSkillSource')}:</span>{' '}
              {[skill.source, skill.pluginName, skill.pluginMarketplace].filter(Boolean).join(' / ')}
            </p>
          ) : null}
          <p className="break-all">
            <span className="text-foreground/75">{t('workspace.composerSkillPath')}:</span>{' '}
            {token.path ?? skill?.skillFile ?? skill?.path}
          </p>
          <p>
            <span className="text-foreground/75">{t('workspace.composerSkillImplicit')}:</span>{' '}
            {skill?.implicitAllowed === false
              ? t('workspace.composerSkillExplicitOnly')
              : t('workspace.composerSkillProviderNative')}
          </p>
          {diagnostics.length > 0 ? (
            <p className="rounded-lg bg-muted/45 px-2 py-1.5 text-[10px] leading-4">
              {diagnostics.join(' / ')}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function queuedDeliveryKeys(state: ComposerQueuedMessage['deliveryState']) {
  if (state === 'delivery_uncertain') {
    return { badge: 'workspace.messageDeliveryUncertainBadge', hint: 'workspace.messageDeliveryUncertainHint' };
  }
  if (state === 'dispatching') {
    return { badge: 'workspace.messageDispatchingBadge', hint: 'workspace.messageDispatchingHint' };
  }
  return { badge: 'workspace.messageQueuedBadge', hint: 'workspace.messageQueuedHint' };
}

function ComposerQueueDock({
  rows,
  canFlush,
  onFlush,
  onRemove,
  canSteer,
  onSteer,
  flightSourceRef,
  onRowLeft,
  listMaxHeightClassName,
}: {
  rows: QueuePresenceRow<ComposerQueuedMessage>[];
  canFlush: boolean;
  onFlush?: () => void | Promise<void>;
  onRemove?: (id: string) => void;
  canSteer: boolean;
  onSteer?: () => void | Promise<void>;
  flightSourceRef: MutableRefObject<QueueFlightSource | null>;
  onRowLeft: (id: string) => void;
  /** The list scrolls under a fixed header so steer/flush never scroll away. */
  listMaxHeightClassName: string;
}) {
  const { t } = useLocale();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const seenActiveIdsRef = useRef<Set<string> | null>(null);
  const leavingRowsRef = useRef(new Map<string, () => void>());

  useLayoutEffect(() => () => {
    leavingRowsRef.current.forEach((cancel) => cancel());
    leavingRowsRef.current.clear();
  }, []);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) {
      return;
    }
    const rowElement = (id: string) => [
      ...root.querySelectorAll<HTMLElement>('[data-ccem-composer-queued-message]'),
    ].find((element) => element.dataset.ccemComposerQueuedMessage === id) ?? null;
    const activeIds = rows.filter((row) => !row.leaving).map((row) => row.message.id);
    for (const id of activeIds) {
      const cancel = leavingRowsRef.current.get(id);
      if (cancel) {
        cancel();
        leavingRowsRef.current.delete(id);
        const element = rowElement(id);
        if (element) gsap.set(element, { clearProps: 'height,opacity,visibility,transform' });
      }
    }
    const seen = seenActiveIdsRef.current;
    const entered = activeIds.filter((id) => !seen?.has(id));
    seenActiveIdsRef.current = new Set(activeIds);

    // The newest submit flies into the last row it produced; other new rows
    // (backend snapshots, restores) only expand. A first mount without a fresh
    // submit is a restored queue and rides the dock's own entrance.
    const flight = isQueueFlightFresh(flightSourceRef.current) ? flightSourceRef.current : null;
    const flightId = flight ? entered[entered.length - 1] : undefined;
    for (const id of entered) {
      const element = rowElement(id);
      if (!element || (!seen && id !== flightId)) {
        continue;
      }
      animateQueueRowEnter(element, { highlight: id === flightId });
    }
    if (flight && flightId) {
      const text = rowElement(flightId)?.querySelector<HTMLElement>('[data-ccem-composer-queued-text]');
      if (text) {
        flightSourceRef.current = null;
        runQueueFlight(flight, text);
      }
    }

    for (const row of rows) {
      const id = row.message.id;
      if (!row.leaving || leavingRowsRef.current.has(id)) {
        continue;
      }
      const element = rowElement(id);
      leavingRowsRef.current.set(id, () => {});
      const done = () => {
        leavingRowsRef.current.delete(id);
        onRowLeft(id);
      };
      if (element) {
        const cancel = animateQueueRowLeave(element, done);
        // Reduced motion completes synchronously before a cleanup is stored.
        if (leavingRowsRef.current.has(id)) leavingRowsRef.current.set(id, cancel);
      } else {
        done();
      }
    }

    // When the queue is the dock's only section and it empties, fade the card
    // with the rows so the frame does not pop out after they collapse.
    const card = root.closest<HTMLElement>('[data-attention-state]');
    const queueIsSoleSection = card != null
      && !card.querySelector('[data-composer-attention-scroll="interruption"]')
      && !card.querySelector('[data-radix-scroll-area-viewport]');
    if (card && queueIsSoleSection && activeIds.length === 0 && !shouldReduceMotion()) {
      gsap.to(card, { autoAlpha: 0, y: 8, duration: ccemMotion.duration.quick + 0.04, ease: ccemMotion.ease.soft });
    } else if (card && activeIds.length > 0) {
      gsap.killTweensOf(card);
      gsap.set(card, { clearProps: 'opacity,visibility,transform' });
    }
  }, [flightSourceRef, onRowLeft, rows]);

  if (rows.length === 0) {
    return null;
  }

  const activeMessages = rows.filter((row) => !row.leaving).map((row) => row.message);
  const messages = activeMessages.length > 0 ? activeMessages : rows.map((row) => row.message);

  const allMessagesFlushable = messages.every((message) => message.flushable !== false);
  const hasBackendOwnedMessage = messages.some((message) => message.flushable === false);
  const hasDeliveryUncertain = messages.some(
    (message) => message.deliveryState === 'delivery_uncertain',
  );
  const hasDispatching = messages.some(
    (message) => message.deliveryState === 'dispatching',
  );
  const queueHintKey = hasDeliveryUncertain
    ? 'workspace.messageDeliveryUncertainHint'
    : hasDispatching
      ? 'workspace.messageDispatchingHint'
      : hasBackendOwnedMessage
        ? 'workspace.composerQueuedWaiting'
        : canFlush
          ? 'workspace.composerQueuedReady'
          : 'workspace.composerQueuedWaiting';
  const showSteer = Boolean(onSteer) && canSteer;
  const showFlush = Boolean(onFlush) && allMessagesFlushable && !showSteer;

  return (
    <div ref={rootRef} data-ccem-composer-queue className="space-y-0.5">
      <div className="flex h-7 items-center gap-2 pl-1.5 pr-0.5">
        <MessageSquareQuote className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <div
          data-ccem-composer-queue-heading
          className="flex min-w-0 flex-1 items-baseline gap-1.5"
        >
          <span className="shrink-0 text-[12px] font-medium leading-4 text-foreground">
            {t('workspace.composerGuideModel')}
          </span>
          <span className="shrink-0 text-[11px] tabular-nums leading-4 text-muted-foreground">
            {messages.length}
          </span>
          <span className="min-w-0 truncate text-[11px] leading-4 text-muted-foreground/75">
            {t(queueHintKey)}
          </span>
        </div>
        {showSteer ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-ccem-composer-queue-steer
                className="h-6 shrink-0 gap-1 rounded-full px-2.5 text-[11px]"
                onClick={() => void onSteer?.()}
              >
                <Zap className="h-3 w-3" />
                {t('workspace.composerQueuedSteer')}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-[260px] text-[12px] leading-5">
              {t('workspace.composerQueuedSteerHint')}
            </TooltipContent>
          </Tooltip>
        ) : null}
        {showFlush ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="h-6 shrink-0 rounded-full px-2.5 text-[11px]"
            disabled={!canFlush}
            onClick={() => void onFlush?.()}
          >
            {t(canFlush ? 'workspace.composerQueuedSendAll' : 'workspace.composerQueuedWaitAction')}
          </Button>
        ) : null}
      </div>

      <ol
        data-composer-attention-scroll="queue"
        className={cn(
          'workspace-attention-scroll shrink-0 space-y-px overflow-y-auto overscroll-contain',
          listMaxHeightClassName,
        )}
      >
        {rows.map(({ message, leaving }) => {
          const delivery = queuedDeliveryKeys(message.deliveryState);
          const fullText = message.displayText ?? message.text;
          return (
            <li
              key={message.id}
              data-ccem-composer-queued-message={message.id}
              data-delivery-state={message.deliveryState}
              data-leaving={leaving ? '' : undefined}
              aria-hidden={leaving || undefined}
              className={cn(
                'group flex h-7 items-center gap-2 overflow-hidden rounded-lg pl-1.5 pr-0.5 transition-colors hover:bg-muted/45',
                leaving && 'pointer-events-none',
              )}
            >
              <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center" title={t(delivery.hint)}>
                {message.deliveryState === 'delivery_uncertain' ? (
                  <AlertCircle className="h-3 w-3 text-warning" />
                ) : message.deliveryState === 'dispatching' ? (
                  <LoaderCircle className="h-3 w-3 animate-spin text-muted-foreground" />
                ) : (
                  <Clock className="h-3 w-3 text-muted-foreground/70" />
                )}
                <span className="sr-only">{t(delivery.badge)}</span>
              </span>
              <p
                data-ccem-composer-queued-text
                className="min-w-0 flex-1 truncate text-[12px] leading-4 text-foreground/90"
                title={fullText}
              >
                {fullText}
              </p>
              {message.attachments?.length ? (
                <span
                  className="flex shrink-0 items-center gap-0.5 text-[11px] tabular-nums text-muted-foreground/80"
                  title={t('workspace.composerAttachmentSummary').replace('{count}', String(message.attachments.length))}
                >
                  <Paperclip className="h-3 w-3" />
                  {message.attachments.length}
                </span>
              ) : null}
              {message.planMode ? (
                <span className="shrink-0 rounded-full bg-muted/70 px-1.5 text-[10px] font-medium leading-4 text-muted-foreground">
                  {t('workspace.composerPlanModeShort')}
                </span>
              ) : null}
              {onRemove && message.removable !== false && !leaving ? (
                <button
                  type="button"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-[opacity,colors] hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                  onClick={() => onRemove(message.id)}
                  aria-label={t('workspace.composerRemoveQueued')}
                  title={t('workspace.composerRemoveQueued')}
                >
                  <X className="h-3 w-3" />
                </button>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function ComposerTriggerSuggestionPanel({
  state,
}: {
  state: PromptAreaTriggerPanelState;
}) {
  // The shared ScrollArea inside TriggerPopover owns the scrolling. Its cap matches the
  // attention dock budget (max-h-[min(35vh,280px)]) exactly so the dock's native scroll
  // never engages for this section alone — the previous cap mismatch stacked two native
  // scrollbars around a disabled inner scroll area.
  return (
    <TriggerPopover
      suggestions={state.suggestions}
      loading={state.loading}
      error={state.error}
      emptyMessage={state.emptyMessage}
      selectedIndex={state.selectedIndex}
      onSelect={state.onSelect}
      onDismiss={state.onDismiss}
      triggerChar={state.triggerChar}
      placement="static"
      className="max-h-[min(35vh,280px)]"
    />
  );
}

/**
 * Container-width breakpoints for the composer footer row:
 * - Below `COMPOSER_FOOTER_NARROW_WIDTH` (440px): `data-narrow` hides the
 *   secondary effort label while keeping the model/environment name visible.
 * - Below `COMPOSER_FOOTER_COMPACT_WIDTH` (340px) or when `compact={true}`:
 *   `data-compact` collapses text labels into compact icon/capsule triggers.
 */
const COMPOSER_FOOTER_NARROW_WIDTH = 440;
const COMPOSER_FOOTER_COMPACT_WIDTH = 340;

function WorkspaceSessionComposer({
  value,
  valueRevision = 0,
  recoveryDraftKey,
  onValueChange,
  onLocalEditsChange,
  onSubmit,
  placeholder,
  suggestedPrompt,
  compact = false,
  hidePickSessionAction = false,
  isVisible = true,
  hero = false,
  disabled = false,
  canSubmit,
  isSubmitting = false,
  submitLabel,
  loadingLabel = submitLabel,
  aboveComposer,
  floatingAboveComposer,
  aboveTextarea,
  onPrimaryAction,
  primaryActionLabel,
  primaryActionIcon,
  primaryActionDisabled,
  primaryActionVariant = 'default',
  primaryActionClassName,
  controls,
  secondaryActions,
  textareaProps,
  provider = 'claude',
  installedSkills = [],
  onRefreshSkills,
  workspaceCommands = [],
  workingDir,
  searchWorkspaceFiles,
  planModeEnabled = false,
  onPlanModeEnabledChange,
  planModeAvailable,
  planModeHint,
  codexInstalled = false,
  agyInstalled = false,
  opencodeInstalled = false,
  onLaunchNewSession,
  queuedMessages = [],
  onFlushQueuedMessages,
  onRemoveQueuedMessage,
  queueCanFlush = true,
  onSteerQueuedMessages,
  queueCanSteer = false,
  annotations = [],
  onUpdateAnnotation,
  onRemoveAnnotation,
  onClearAnnotations,
  onAnnotationsSent,
  onAnnotationsRestore,
  escInterruptAvailable = false,
  onEscInterrupt,
  routeRuntimeId = null,
  currentRuntimeId = null,
  teamSessionKey = null,
  sessionReferencesClient = sessionReferenceClient,
  onNavigateEnvironments,
  routeDraft = null,
  onRouteDraftChange,
}: WorkspaceSessionComposerProps) {
  const { t } = useLocale();
  const composerShellRef = useRef<HTMLDivElement | null>(null);
  const queueFlightRef = useRef<QueueFlightSource | null>(null);
  const [floatingAttentionMaxHeight, setFloatingAttentionMaxHeight] = useState(440);
  useEffect(() => {
    const shell = composerShellRef.current;
    if (!floatingAboveComposer || !shell) return;
    // Keep Plan's header reachable when a tall inline dock leaves little room above it.
    const measure = () => setFloatingAttentionMaxHeight(Math.max(48, shell.getBoundingClientRect().top + 10));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(shell);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [floatingAboveComposer]);
  // Controls-row responsive contract: when the composer card itself is narrow
  // (side panels open, small window) the footer row is marked `data-compact`
  // so controls inside it (ComposerControls) can drop text labels and keep
  // icon-only triggers. The footer is the measurement anchor because its
  // width tracks the composer card, not the controls' own content — measuring
  // the controls themselves would oscillate once their text collapses.
  const composerFooterRef = useRef<HTMLDivElement | null>(null);
  const [composerFooterCompact, setComposerFooterCompact] = useState(false);
  const [composerFooterNarrow, setComposerFooterNarrow] = useState(false);
  useEffect(() => {
    const footer = composerFooterRef.current;
    if (!footer) return;
    const applyWidth = (width: number) => {
      // 0 = not yet measurable (hidden or no layout yet); never compact on unknown width.
      const isCompact = width > 0 && width < COMPOSER_FOOTER_COMPACT_WIDTH;
      const isNarrow = width >= COMPOSER_FOOTER_COMPACT_WIDTH && width < COMPOSER_FOOTER_NARROW_WIDTH;
      setComposerFooterCompact(isCompact);
      setComposerFooterNarrow(isNarrow);
    };
    applyWidth(footer.clientWidth);
    const observer = new ResizeObserver((entries) => {
      applyWidth(entries[entries.length - 1]?.contentRect.width ?? footer.clientWidth);
    });
    observer.observe(footer);
    return () => observer.disconnect();
  }, []);
  const attentionDockRef = useRef<HTMLDivElement | null>(null);
  const composerDropTargetRef = useRef<HTMLDivElement | null>(null);
  const attachmentStripRef = useRef<HTMLDivElement | null>(null);
  const imagePickerInputRef = useRef<HTMLInputElement | null>(null);
  const primaryActionButtonRef = useRef<HTMLButtonElement | null>(null);
  const promptAreaRef = useRef<PromptAreaHandle | null>(null);
  const submitGuardRef = useRef<ReentryGuard | null>(null);
  if (!submitGuardRef.current) {
    submitGuardRef.current = createReentryGuard();
  }
  const draftEditRevisionRef = useRef(0);
  const recoveryDraftIdRef = useRef<string | null>(null);
  const syncedPlainTextRef = useRef(value);
  const syncedValueRevisionRef = useRef(valueRevision);
  const previousAttachmentIdsRef = useRef<string[]>([]);
  const [composerSegments, setComposerSegments] = useState<Segment[]>(() => restoreComposerSessionReferences(value));
  const [referencePreview, setReferencePreview] = useState<ComposerSessionReference | null>(null);
  const sessionReferences = useMemo(() => selectedSessionReferences(composerSegments), [composerSegments]);
  const selectedSessionIds = useMemo(
    () => new Set(sessionReferences.map((reference) => reference.runtime_id)),
    [sessionReferences],
  );
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const attachmentsRef = useRef(attachments);
  const teamsContext = useTeamsContext();
  const [teamRequest, setTeamRequest] = useState<TeamDraft | null>(null);
  useEffect(() => setTeamRequest(null), [teamSessionKey]);
  // Codex cannot lead, and a team's own members do not start teams.
  const TeamParts = teamsContext?.composer;
  const canFormTeam = teamsContext !== null && !disabled && (provider === 'claude' || provider === 'agy')
    && (!teamSessionKey || (dockSeat(teamsContext.teams, teamSessionKey)?.self ?? 'lead') === 'lead');
  const teamDraft = canFormTeam ? teamRequest : null;
  const promptPlaceholder = teamDraft ? t(`team.placeholder_${teamDraft.mode}`) : placeholder;
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const recoveredDraftsRef = useRef(new WeakSet<object>());
  const [recoveryBlocked, setRecoveryBlocked] = useState(false);
  const [rejectedDrafts, setRejectedDrafts] = useState<{ segments: Segment[]; attachments: ComposerAttachment[]; annotations: WorkspaceAnnotation[]; recoveryId?: string }[]>([]);
  const [recentFiles, setRecentFiles] = useState<ComposerRecentFile[]>([]);
  const [isDragTarget, setIsDragTarget] = useState(false);
  const [draggedFileCount, setDraggedFileCount] = useState(0);
  const [inlineSkillPopover, setInlineSkillPopover] = useState<InlineSkillPopoverState | null>(null);
  const [triggerPanelState, setTriggerPanelState] = useState<PromptAreaTriggerPanelState | null>(null);
  // Two-step Esc interrupt: armed by the first Escape while the owning
  // session runs, confirmed by the second. Any other keystroke, the session
  // stopping, or a short timeout restores the normal primary action.
  const [escInterruptArmed, setEscInterruptArmed] = useState(false);
  const escInterruptTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disarmEscInterrupt = useCallback(() => {
    if (escInterruptTimerRef.current !== null) {
      clearTimeout(escInterruptTimerRef.current);
      escInterruptTimerRef.current = null;
    }
    setEscInterruptArmed(false);
  }, []);
  const armEscInterrupt = useCallback(() => {
    if (escInterruptTimerRef.current !== null) {
      clearTimeout(escInterruptTimerRef.current);
    }
    escInterruptTimerRef.current = setTimeout(() => {
      escInterruptTimerRef.current = null;
      setEscInterruptArmed(false);
    }, COMPOSER_ESC_INTERRUPT_ARM_TIMEOUT_MS);
    setEscInterruptArmed(true);
  }, []);
  useEffect(() => () => {
    if (escInterruptTimerRef.current !== null) {
      clearTimeout(escInterruptTimerRef.current);
    }
  }, []);
  useEffect(() => {
    if (!escInterruptAvailable && escInterruptArmed) {
      disarmEscInterrupt();
    }
  }, [escInterruptAvailable, escInterruptArmed, disarmEscInterrupt]);
  // Persisted explanation for a send that was aborted because a selected skill
  // file could not be read. Transient toasts alone are easy to miss next to the
  // composer, so the strip stays until the next submit attempt or dismissal.
  const [skillReadError, setSkillReadError] = useState<string[] | null>(null);
  const [previewingImageId, setPreviewingImageId] = useState<string | null>(null);
  const [previewImageSize, setPreviewImageSize] = useState<{ width: number; height: number } | null>(null);
  const composerPlainText = useMemo(() => segmentsToPlainText(composerSegments), [composerSegments]);
  const hasLocalEdits = composerPlainText.length > 0 || attachments.length > 0
    || rejectedDrafts.length > 0 || recoveryBlocked || sessionReferences.length > 0;
  useLayoutEffect(() => {
    onLocalEditsChange?.(hasLocalEdits);
  }, [hasLocalEdits, onLocalEditsChange]);
  const [dismissedPrompt, setDismissedPrompt] = useState<string | null>(null);
  const showSuggestion = suggestedPrompt && suggestedPrompt.anchorKey !== dismissedPrompt
    && isVisible && !disabled && !isSubmitting && !triggerPanelState && !composerPlainText
    && !attachments.length && !annotations.length && !queuedMessages.length && !rejectedDrafts.length;
  const dismissSuggestion = () => {
    if (suggestedPrompt) setDismissedPrompt(suggestedPrompt.anchorKey);
  };
  const acceptSuggestion = () => {
    const editor = promptAreaRef.current;
    if (!showSuggestion || !editor || editor.getPlainText() || attachmentsRef.current.length) return;
    dismissSuggestion();
    editor.focus();
    editor.setSegments([{ type: 'text', text: suggestedPrompt.prompt }]);
    const input = composerShellRef.current?.querySelector('[contenteditable="true"]');
    if (input) window.getSelection()?.collapse(input, input.childNodes.length);
  };
  const previewingImage = useMemo(
    () => attachments.find((attachment): attachment is ComposerImageAttachment => (
      attachment.kind === 'image' && attachment.id === previewingImageId
    )) ?? null,
    [attachments, previewingImageId],
  );
  const previewingImageSrc = previewingImage ? getComposerImageAttachmentSrc(previewingImage) : null;
  const previewImageFrameStyle = useMemo<CSSProperties | undefined>(() => {
    if (!previewImageSize) {
      return undefined;
    }

    return {
      aspectRatio: `${previewImageSize.width} / ${previewImageSize.height}`,
      width: `min(${previewImageSize.width}px, min(92vw, 960px), calc(min(78vh, 720px) * ${previewImageSize.width} / ${previewImageSize.height}))`,
    };
  }, [previewImageSize]);
  const canSubmitWithAttachments = canSubmit
    || composerPlainText.trim().length > 0
    || attachments.length > 0
    || annotations.length > 0;
  const escInterruptArmedLabel = t('workspace.composerEscInterruptArmed');
  const resolvedActionLabel = escInterruptArmed
    ? escInterruptArmedLabel
    : isSubmitting ? loadingLabel : (primaryActionLabel ?? submitLabel);
  const resolvedPrimaryDisabled = escInterruptArmed
    ? false
    : primaryActionDisabled ?? (!canSubmitWithAttachments || disabled);
  const resolvedPrimaryIcon = escInterruptArmed
    ? <Square className="h-3.5 w-3.5 fill-current stroke-[2.5]" />
    : isSubmitting
      ? <LoaderCircle className="h-4 w-4 animate-spin" />
      : (primaryActionIcon ?? <ArrowUp className="h-4 w-4" />);
  const capabilities = getComposerCapabilities(provider);
  const planButtonVisible = planModeAvailable ?? Boolean(onPlanModeEnabledChange);
  const routeDraftPillVisible = isRouteDraftPillVisible(routeDraft, provider);
  const routeShortcutAvailable = provider === 'claude'
    && routeDraft != null
    && onRouteDraftChange != null
    && !disabled
    && !isSubmitting;
  const handleRouteShortcut = useMemo(
    () => buildComposerRouteShortcutHandler({
      provider,
      routeDraft,
      onRouteDraftEnable: routeDraft && onRouteDraftChange
        ? () => onRouteDraftChange(toggleComposerRouteDraft(true))
        : undefined,
      disabled,
      isSubmitting,
    }),
    [provider, routeDraft, onRouteDraftChange, disabled, isSubmitting],
  );
  const recentFileSuggestions = useMemo<ComposerSuggestion[]>(
    () => recentFiles.map((entry) => ({
      id: `recent-file-${entry.path}`,
      kind: 'file' as const,
      label: entry.relativePath ? `@${entry.relativePath}` : entry.displayPath,
      replacement: entry.relativePath ? `@${entry.relativePath}` : entry.path,
      subtitle: entry.path,
      path: entry.path,
    })),
    [recentFiles],
  );
  const selectedSkillTokens = useMemo(
    () => {
      const chipTokens = composerSegments
        .filter((segment): segment is ChipSegment => segment.type === 'chip')
        .map(selectedTokenFromPromptChip)
        .filter((token): token is ComposerToken => Boolean(token));
      const parsedTokens = composerTextMayContainSkillReference(composerPlainText)
        ? parseComposerTokens(composerPlainText, provider, installedSkills)
          .filter((token) => token.kind === 'skill' && token.path)
        : [];
      const seen = new Set<string>();
      return [...chipTokens, ...parsedTokens].filter((token) => {
        const key = token.path ?? token.raw;
        if (seen.has(key)) {
          return false;
        }
        seen.add(key);
        return true;
      });
    },
    [composerPlainText, composerSegments, installedSkills, provider],
  );

  useEffect(() => {
    if (!inlineSkillPopover) {
      return;
    }

    const selectedKey = inlineSkillPopover.token.path ?? inlineSkillPopover.token.raw;
    const stillSelected = selectedSkillTokens.some((token) => (token.path ?? token.raw) === selectedKey);
    if (!stillSelected) {
      setInlineSkillPopover(null);
    }
  }, [inlineSkillPopover, selectedSkillTokens]);

  useEffect(() => {
    setPreviewImageSize(null);
  }, [previewingImageSrc]);

  useEffect(() => {
    if (
      value === syncedPlainTextRef.current
      && valueRevision === syncedValueRevisionRef.current
    ) {
      return;
    }
    draftEditRevisionRef.current += 1;
    syncedValueRevisionRef.current = valueRevision;
    syncedPlainTextRef.current = value;
    setComposerSegments(restoreComposerSessionReferences(value));
    setReferencePreview(null);
  }, [value, valueRevision]);

  useEffect(() => {
    setRecentFiles(loadComposerRecentFiles(workingDir));
    setRejectedDrafts(readRejectedRecoveryDrafts(recoveryDraftKey, isRecoveringWebcontent()).map(toRecoveredComposerDraft));
    const recovered = readRecoveryDraft(recoveryDraftKey, isRecoveringWebcontent());
    const restored = recovered?.attachments ?? [];
    // React can replay state updaters after an input edit; keep draft identity
    // changes outside the updater so they cannot invalidate that newer edit.
    revokeComposerImageUrls(attachmentsRef.current);
    recoveryDraftIdRef.current = recovered?.id ?? null;
    attachmentsRef.current = restored;
    setAttachments(restored);
    setIsDragTarget(false);
    setDraggedFileCount(0);
  }, [recoveryDraftKey, workingDir]);

  useEffect(() => {
    return () => {
      revokeComposerImageUrls(attachmentsRef.current);
    };
  }, []);

  const addAttachments = useCallback((nextAttachments: ComposerAttachment[]) => {
    if (nextAttachments.length === 0) {
      return;
    }

    const next = mergeComposerAttachments(attachmentsRef.current, nextAttachments);
    attachmentsRef.current = next;
    setAttachments(next);
    recoveryDraftIdRef.current = writeRecoveryDraft(recoveryDraftKey, syncedPlainTextRef.current, next);
    for (const attachment of nextAttachments) {
      if (attachment.kind !== 'file') {
        continue;
      }
      saveComposerRecentFile(workingDir, attachment);
    }
    setRecentFiles(loadComposerRecentFiles(workingDir));
  }, [recoveryDraftKey, workingDir]);

  const syncComposerSegments = useCallback((segments: Segment[]) => {
    draftEditRevisionRef.current += 1;
    setComposerSegments(segments);
    const plainText = serializeComposerSessionReferences(segments);
    syncedPlainTextRef.current = plainText;
    recoveryDraftIdRef.current = writeRecoveryDraft(recoveryDraftKey, plainText, attachmentsRef.current);
    onValueChange(plainText);
  }, [onValueChange, recoveryDraftKey]);

  const pruneUnreferencedImageAttachments = useCallback((segments: Segment[]) => {
    let changed = false;
    const next = attachmentsRef.current.filter((attachment) => {
      if (attachment.kind !== 'image') {
        return true;
      }
      if (composerSegmentsReferenceImageAttachment(segments, attachment)) {
        return true;
      }
      changed = true;
      if (attachment.objectUrl) {
        URL.revokeObjectURL(attachment.objectUrl);
      }
      return false;
    });
    if (changed) {
      attachmentsRef.current = next;
      setAttachments(next);
      recoveryDraftIdRef.current = writeRecoveryDraft(recoveryDraftKey, syncedPlainTextRef.current, next);
    }
  }, [recoveryDraftKey]);

  const handlePromptSegmentsChange = useCallback((segments: Segment[]) => {
    syncComposerSegments(segments);
    pruneUnreferencedImageAttachments(segments);
  }, [pruneUnreferencedImageAttachments, syncComposerSegments]);

  const handleImagePaste = useCallback(async (files: File[], source: 'paste' | 'picker' = 'paste') => {
    if (!capabilities.supportsImages || files.length === 0) {
      return;
    }

    const imageAttachments: ComposerImageAttachment[] = [];
    const firstImageIndex = getNextComposerImagePlaceholderIndex(attachmentsRef.current);
    for (const file of files) {
      const validation = validateComposerImageFile(file);
      if (!validation.valid) {
        const errorMessage = t(validation.errorKey);
        toast.error(errorMessage);
        console.warn(`Image paste rejected: ${errorMessage}`);
        continue;
      }

      try {
        const placeholder = createComposerImagePlaceholder(firstImageIndex + imageAttachments.length);
        const imageName = source === 'picker'
          ? (file.name || t('workspace.composerImagePastedName'))
          : t('workspace.composerImagePastedName');
        const attachment = await createComposerImageAttachment(
          file,
          imageName,
          source,
          placeholder,
        );
        imageAttachments.push(attachment);
      } catch (error) {
        console.error('Failed to read pasted image:', error);
        toast.error(t('workspace.composerImageReadFailed'));
      }
    }

    if (imageAttachments.length > 0) {
      for (const attachment of imageAttachments) {
        promptAreaRef.current?.insertChip({
          trigger: '',
          value: attachment.placeholder,
          displayText: attachment.placeholder,
          data: {
            kind: 'image',
            attachmentId: attachment.id,
            placeholder: attachment.placeholder,
            name: attachment.name,
          } satisfies ComposerPromptChipData,
        });
      }
      addAttachments(imageAttachments);
    }
  }, [addAttachments, capabilities.supportsImages, t]);

  const handleBeforeTextPaste = useCallback((text: string) => {
    if (!isLargeComposerPaste(text)) {
      return false;
    }
    addAttachments([createComposerTextAttachment(
      text,
      t('workspace.composerPastedTextName'),
      'paste',
    )]);
    return true;
  }, [addAttachments, t]);

  const handleAttachFilesFromDialog = useCallback(async () => {
    if (disabled) {
      return;
    }
    try {
      const paths = await invoke<string[]>('open_files_dialog', {
        defaultDir: workingDir ?? null,
      });
      const validPaths = (paths ?? []).filter((entry) => entry.trim().length > 0);
      if (validPaths.length > 0) {
        addAttachments(validPaths.map((entry) => createComposerFileAttachment(entry, workingDir, 'picker')));
      }
      promptAreaRef.current?.focus();
    } catch (error) {
      console.error('Failed to attach files from dialog:', error);
    }
  }, [addAttachments, disabled, isVisible, workingDir]);

  const handleSelectSessionReference = useCallback((session: ComposerSessionReference) => {
    if (disabled) {
      return;
    }
    promptAreaRef.current?.insertChip({
      trigger: '@',
      value: session.runtime_id,
      displayText: session.title,
      data: { kind: 'session', session },
    });
    promptAreaRef.current?.focus();
  }, [disabled]);

  const promptAreaTriggers = useMemo<TriggerConfig[]>(() => {
    const suggestionQuery = (kind: ComposerTokenKind, trigger: '$' | '/' | '@', query: string, files: WorkspaceFileSuggestion[] = []) => (
      buildComposerSuggestions({
        activeQuery: {
          kind,
          trigger,
          query,
          range: { start: 0, end: query.length + 1 },
        },
        provider,
        installedSkills,
        workspaceCommands,
        fileSuggestions: files,
      }).map(composerSuggestionToTriggerSuggestion)
    );

    return [
      {
        char: '/',
        position: 'any',
        mode: 'dropdown',
        chipStyle: 'pill',
        chipClassName: 'ccem-prompt-chip',
        accessibilityLabel: 'command or skill',
        onSearch: (query) => suggestionQuery('command', '/', query),
        onSelect: (suggestion) => {
          const data = readComposerPromptChipData(suggestion.data);
          return data?.suggestion ? displayTextForComposerSuggestion(data.suggestion) : suggestion.label.replace(/^\//, '');
        },
      },
      {
        char: '$',
        position: 'any',
        mode: 'dropdown',
        chipStyle: 'pill',
        chipClassName: 'ccem-prompt-chip',
        accessibilityLabel: 'skill',
        onSearch: (query) => suggestionQuery('skill', '$', query),
        onSelect: (suggestion) => {
          const data = readComposerPromptChipData(suggestion.data);
          return data?.suggestion ? displayTextForComposerSuggestion(data.suggestion) : suggestion.label.replace(/^\$/, '');
        },
      },
      {
        char: '@',
        position: 'any',
        mode: 'dropdown',
        chipStyle: 'pill',
        chipClassName: 'ccem-prompt-chip',
        accessibilityLabel: t('workspace.sessionReferenceMentionLabel'),
        onSearch: async (query, { signal }) => {
          if (!workingDir) return [];
          const [sessionResult, fileResult] = await Promise.allSettled([
            provider === 'claude'
              ? sessionReferencesClient.list(workingDir, currentRuntimeId)
              : Promise.resolve([]),
            !query && attachments.length === 0 && recentFileSuggestions.length > 0
              ? Promise.resolve(recentFileSuggestions.map(composerSuggestionToTriggerSuggestion))
              : searchWorkspaceFiles
                ? searchWorkspaceFiles(workingDir, query, 8).then((files) => suggestionQuery('file', '@', query, files))
                : Promise.resolve([]),
          ]);
          if (signal.aborted) return [];
          const sessions = sessionResult.status === 'fulfilled' ? sessionResult.value : [];
          const files = fileResult.status === 'fulfilled' ? fileResult.value : [];
          return [
            ...sessionReferenceSuggestions(sessions, query, t('workspace.sessionReferenceGroup')),
            ...files.map((suggestion) => ({ ...suggestion, group: t('workspace.sessionReferenceFileGroup') })),
          ];
        },
        onSelect: (suggestion) => {
          const data = readComposerPromptChipData(suggestion.data);
          return data?.suggestion ? displayTextForComposerSuggestion(data.suggestion) : suggestion.label.replace(/^@/, '');
        },
      },
    ];
  }, [attachments.length, currentRuntimeId, installedSkills, provider, recentFileSuggestions, searchWorkspaceFiles, workingDir, workspaceCommands, t, sessionReferencesClient]);

  const handlePromptChipAdd = useCallback((chip: ChipSegment) => {
    const data = readComposerPromptChipData(chip.data);
    if (data?.kind === 'file' && data.path) {
      saveComposerRecentFile(workingDir, createComposerFileAttachment(data.path, workingDir, 'search'));
      setRecentFiles(loadComposerRecentFiles(workingDir));
    }
  }, [workingDir]);

  const handlePromptChipClick = useCallback((chip: ChipSegment, context: ChipClickContext) => {
    const session = sessionReferenceFromChip(chip);
    if (session) {
      setReferencePreview(session);
      setInlineSkillPopover(null);
      return;
    }
    const token = selectedTokenFromPromptChip(chip);
    if (!token) {
      setInlineSkillPopover(null);
      return;
    }

    const shell = composerShellRef.current;
    const shellRect = shell?.getBoundingClientRect();
    const rect = context.element.getBoundingClientRect();
    if (!shellRect) {
      return;
    }

    setInlineSkillPopover({
      token,
      anchor: {
        left: rect.left - shellRect.left,
        top: rect.top - shellRect.top,
        width: rect.width,
        height: rect.height,
      },
    });
  }, []);

  const removeAttachment = useCallback((id: string) => {
    const previous = attachmentsRef.current;
    const removed = previous.find((attachment) => attachment.id === id);
    if (removed?.kind === 'image' && removed.objectUrl) {
      URL.revokeObjectURL(removed.objectUrl);
    }
    if (removed?.kind === 'image') {
      setPreviewingImageId((current) => (current === removed.id ? null : current));
    }
    if (removed?.kind === 'image') {
      setComposerSegments((segments) => {
        const nextSegments = removeImageAttachmentFromSegments(segments, removed);
        const plainText = serializeComposerSessionReferences(nextSegments);
        syncedPlainTextRef.current = plainText;
        onValueChange(plainText);
        return nextSegments;
      });
    }
    const next = previous.filter((attachment) => attachment.id !== id);
    attachmentsRef.current = next;
    setAttachments(next);
    recoveryDraftIdRef.current = writeRecoveryDraft(recoveryDraftKey, syncedPlainTextRef.current, next);
  }, [onValueChange, recoveryDraftKey]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    setIsDragTarget(false);
    setDraggedFileCount(0);
    if (disabled || !isVisible) return;

    // Tauri's `unstable` feature hosts the main page as a child webview, so
    // drag-drop events target the webview; window listeners never see them.
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const shell = composerDropTargetRef.current;
        if (cancelled || !shell) {
          return;
        }
        const payload = event.payload;

        const insideComposer = (() => {
          if (payload.type === 'leave') {
            return false;
          }
          return isComposerFileDropInside(shell.getBoundingClientRect(), payload.position, {
            platform: navigator.platform,
            devicePixelRatio: window.devicePixelRatio,
            appZoom: readNativeWebviewZoom(),
          });
        })();

        if (payload.type === 'enter') {
          setDraggedFileCount(payload.paths.length);
          setIsDragTarget(insideComposer);
          return;
        }

        if (payload.type === 'over') {
          setIsDragTarget(insideComposer);
          return;
        }

        if (payload.type === 'leave') {
          setIsDragTarget(false);
          setDraggedFileCount(0);
          return;
        }

        setIsDragTarget(false);
        setDraggedFileCount(0);
        if (!insideComposer) {
          return;
        }

        const paths = payload.paths.filter((path) => path.trim().length > 0);
        if (paths.length === 0) return;
        addAttachments(paths.map((path) => createComposerFileAttachment(path, workingDir, 'drop')));
        promptAreaRef.current?.focus();
      })
      .then((dispose) => {
        if (cancelled) {
          dispose();
          return;
        }
        unlisten = dispose;
      })
      .catch((error) => {
        console.error('Failed to subscribe to workspace composer drag and drop:', error);
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [addAttachments, disabled, isVisible, workingDir]);

  const runComposerSubmit = useCallback(async () => {
    setSkillReadError(null);
    const submittedRevision = draftEditRevisionRef.current;
    const capturedRecoveryDraftId = recoveryDraftIdRef.current;
    const submittedSegments = promptAreaRef.current?.getSegments() ?? composerSegments;
    const submittedAnnotations = annotations.slice();
    const promptValue = segmentsToPlainText(submittedSegments);
    const recoveryDraftText = serializeComposerSessionReferences(submittedSegments);
    const currentAttachments = attachmentsRef.current;
    let submissionId: string | null = null;
    // Only definite non-admission reaches this exit. Preparation failures and
    // explicit submit rejection must preserve the same captured draft.
    const rejectUnadmittedDraft = () => {
      if (draftEditRevisionRef.current !== submittedRevision
        || attachmentsRef.current !== currentAttachments
        || JSON.stringify(annotationsRef.current) !== JSON.stringify(submittedAnnotations)) {
        if (!submissionId) {
          submissionId = beginRecoveryDraftSubmission(
            recoveryDraftKey, recoveryDraftText, currentAttachments, capturedRecoveryDraftId, undefined, submittedAnnotations,
          );
          finishRecoveryDraftSubmission(recoveryDraftKey, submissionId, false);
        }
        setRejectedDrafts((previous) => [...previous, {
          ...(submissionId ? { recoveryId: submissionId } : {}),
          segments: submittedSegments,
          annotations: submittedAnnotations,
          attachments: currentAttachments.map((attachment) => attachment.kind === 'image'
            ? { ...attachment, objectUrl: null } : attachment),
        }]);
      }
      return false;
    };
    let text = ensureComposerImagePlaceholders(promptValue, currentAttachments);
    let displayText = ensureComposerImagePlaceholders(buildComposerDisplayText(promptValue), currentAttachments);
    let latestInstalledSkills = installedSkills;
    if (onRefreshSkills && composerTextMayContainSkillReference(promptValue)) {
      try {
        const refreshedSkills = await onRefreshSkills();
        if (refreshedSkills.length > 0) {
          latestInstalledSkills = refreshedSkills;
        }
      } catch (error) {
        console.error('Failed to refresh skills before composer submit:', error);
      }
    }
    const selectedSkillFiles = Array.from(new Set([
      ...submittedSegments
        .filter((segment): segment is ChipSegment => segment.type === 'chip')
        .map(selectedTokenFromPromptChip)
        .filter((token): token is ComposerToken => Boolean(token?.path))
        .map((token) => token.path as string),
      ...selectedSkillFilesFromComposerText(promptValue, provider, latestInstalledSkills, workspaceCommands),
    ]));
    if (selectedSkillFiles.length > 0) {
      try {
        const selectedSkills = await invoke<SelectedSkillContent[]>('read_skill_files', {
          skillFiles: selectedSkillFiles,
        });
        const unreadableSkills = selectedSkills.filter((skill) => (
          skill.content.trim().length === 0
          && skill.diagnostics.some((diagnostic) => diagnostic.trim().length > 0)
        ));
        if (unreadableSkills.length > 0) {
          console.error('Unreadable selected skill files aborted composer submit:', unreadableSkills.map(
            (skill) => ({ skillFile: skill.skillFile, diagnostics: skill.diagnostics }),
          ));
          setSkillReadError(unreadableSkills.map(
            (skill) => skillReadErrorLabel(skill.skillFile, skill.name),
          ));
          toast.error(t('workspace.composerSkillReadFailed'));
          return rejectUnadmittedDraft();
        }
        text = buildComposerPromptWithSelectedSkills(displayText, selectedSkills);
      } catch (error) {
        console.error('Failed to read selected skill files for composer prompt:', error);
        setSkillReadError([]);
        toast.error(t('workspace.composerSkillReadFailed'));
        return rejectUnadmittedDraft();
      }
    }
    const carriesTeam = teamDraft !== null && canCarryTeamRequest(text);
    if (carriesTeam) text = withTeamRequest(text, teamDraft);
    const promptAnnotations = parseWorkspacePromptAnnotations(annotations);
    if (promptAnnotations == null) {
      toast.error(t('workspace.messageAnnotationsInvalid'));
      return rejectUnadmittedDraft();
    }
    if (promptAnnotations.length > 0) {
      text = buildComposerPromptWithAnnotations(text, promptAnnotations);
      if (!displayText.trim()) {
        displayText = t('workspace.composerAnnotationsOnly')
          .replace('{count}', String(promptAnnotations.length));
      }
    }

    if (selectedSessionReferences(submittedSegments).length > 0) {
      if (!workingDir || provider !== 'claude'
        || selectedSessionReferences(submittedSegments).length > MAX_SESSION_REFERENCES) {
        toast.error(t('workspace.sessionReferenceLimit'));
        return rejectUnadmittedDraft();
      }
      try {
        text += await resolveComposerSessionReferences(submittedSegments, (runtimeId) => {
          if (runtimeId === currentRuntimeId) return Promise.reject(new Error('self_reference'));
          return sessionReferencesClient.read(workingDir, runtimeId);
        });
      } catch {
        toast.error(t('workspace.sessionReferenceReadFailed'));
        return rejectUnadmittedDraft();
      }
    }

    const payload: ComposerSubmitPayload = {
      text,
      displayText,
      attachments: currentAttachments,
      annotations: promptAnnotations.length > 0 ? promptAnnotations : undefined,
    };

    if (!payload.text && payload.attachments.length === 0) {
      return rejectUnadmittedDraft();
    }

    submissionId = beginRecoveryDraftSubmission(
      recoveryDraftKey, recoveryDraftText, currentAttachments, capturedRecoveryDraftId, undefined, submittedAnnotations,
    );
    // A thrown transport error can mean admission succeeded before ACK loss.
    // Only an explicit false result is a definite rejection.
    // The queue row may appear before onSubmit resolves, so capture the text's
    // position now; the dock consumes it only if a queue row actually appears.
    queueFlightRef.current = captureQueueFlightSource(composerShellRef.current, payload.text);
    let result: ComposerSubmitResult;
    try {
      result = await onSubmit(payload);
    } catch {
      console.warn('Composer submission acknowledgement unavailable', { uncertain: 1 });
      toast.warning(t('workspace.composerDeliveryUncertain'), { id: COMPOSER_DELIVERY_UNCERTAIN_TOAST_ID });
      return 'delivery_uncertain';
    }
    if (result === 'delivery_uncertain') {
      // Keep the live editor intact, but never restore an unacknowledged input
      // as a sendable draft after document loss.
      toast.warning(t('workspace.composerDeliveryUncertain'), { id: COMPOSER_DELIVERY_UNCERTAIN_TOAST_ID });
      return result;
    }
    finishRecoveryDraftSubmission(recoveryDraftKey, submissionId, result !== false);
    if (result === false) {
      recoveryDraftIdRef.current = readRecoveryDraft(recoveryDraftKey, true)?.id ?? null;
      return rejectUnadmittedDraft();
    } else {
      // Admission only consumes this submission's snapshot. Edits made while
      // the IPC (or skill expansion) awaited remain a separate, unsent draft.
      if (draftEditRevisionRef.current === submittedRevision) {
        promptAreaRef.current?.clear();
      }
      const submittedIds = new Set(currentAttachments.map((attachment) => attachment.id));
      const liveSegments = promptAreaRef.current?.getSegments() ?? [];
      const remaining = attachmentsRef.current.filter((attachment) => !submittedIds.has(attachment.id)
        || (attachment.kind === 'image' && composerSegmentsReferenceImageAttachment(liveSegments, attachment)));
      const retainedIds = new Set(remaining.map((attachment) => attachment.id));
      revokeComposerImageUrls(currentAttachments.filter((attachment) => !retainedIds.has(attachment.id)));
      attachmentsRef.current = remaining;
      setAttachments(remaining);
      recoveryDraftIdRef.current = writeRecoveryDraft(
        recoveryDraftKey,
        draftEditRevisionRef.current === submittedRevision ? '' : syncedPlainTextRef.current,
        remaining,
      );
      setIsDragTarget(false);
      setDraggedFileCount(0);
      setInlineSkillPopover(null);
      setTriggerPanelState(null);
      onAnnotationsSent?.(submittedAnnotations);
      if (carriesTeam) setTeamRequest(null);
    }
    return result;
  }, [
    composerSegments,
    installedSkills,
    annotations,
    onAnnotationsSent,
    onRefreshSkills,
    onSubmit,
    recoveryDraftKey,
    provider,
    t,
    workspaceCommands,
    workingDir,
    currentRuntimeId,
    sessionReferencesClient,
    teamDraft,
  ]);

  const handleComposerSubmit = useCallback(async () => {
    const guard = submitGuardRef.current;
    if (!guard || !guard.begin()) {
      return false;
    }
    try {
      return await runComposerSubmit();
    } finally {
      guard.end();
    }
  }, [runComposerSubmit]);

  const [queueRows, setQueueRows] = useState<QueuePresenceRow<ComposerQueuedMessage>[]>(
    () => queuedMessages.map((message) => ({ message, leaving: false })),
  );
  useLayoutEffect(() => {
    setQueueRows((previous) => mergeQueuePresenceRows(previous, queuedMessages));
  }, [queuedMessages]);
  const handleQueueRowLeft = useCallback((id: string) => {
    setQueueRows((previous) => {
      const next = previous.filter((row) => !(row.leaving && row.message.id === id));
      return next.length === previous.length ? previous : next;
    });
  }, []);
  const hasComposerAttentionPanel = queueRows.length > 0;
  const hasInterruptionPanel = Boolean(aboveComposer);

  const triggerAttentionPanel = useMemo(() => (
    triggerPanelState ? <ComposerTriggerSuggestionPanel state={triggerPanelState} /> : null
  ), [triggerPanelState]);

  const composerAttentionPanel = useMemo(() => {
    if (!hasComposerAttentionPanel) {
      return null;
    }

    return (
      <ComposerQueueDock
        rows={queueRows}
        canFlush={queueCanFlush}
        onFlush={onFlushQueuedMessages}
        onRemove={onRemoveQueuedMessage}
        canSteer={queueCanSteer}
        onSteer={onSteerQueuedMessages}
        flightSourceRef={queueFlightRef}
        onRowLeft={handleQueueRowLeft}
        listMaxHeightClassName={hasInterruptionPanel ? 'max-h-[86px]' : 'max-h-[min(26vh,190px)]'}
      />
    );
  }, [
    handleQueueRowLeft,
    hasComposerAttentionPanel,
    onFlushQueuedMessages,
    onRemoveQueuedMessage,
    onSteerQueuedMessages,
    queueCanFlush,
    queueCanSteer,
    queueRows,
    hasInterruptionPanel,
  ]);

  const combinedAboveComposer = useMemo(() => {
    if (!aboveComposer && !triggerAttentionPanel && !composerAttentionPanel) {
      return null;
    }

    const hasInterruption = Boolean(aboveComposer);

    // One height budget, one scroller per section, never nested: the
    // interruption flexes and scrolls, while the trigger list (own ScrollArea)
    // and the queue keep their natural height so their actions stay visible.
    return (
      <div
        data-attention-state={hasInterruption ? 'interruption' : 'auxiliary'}
        className={cn(
          'rounded-t-[18px] rounded-b-none border-x border-t bg-surface-raised px-2.5 pt-2 pb-6 transition-[border-color,box-shadow] duration-300',
          'motion-reduce:transition-none',
          hasInterruption
            ? 'border-border/70 shadow-[0_2px_4px_rgba(0,0,0,0.06),0_10px_28px_-12px_rgba(0,0,0,0.16),inset_0_0.5px_0_hsl(30_8%_82%/0.06)]'
            : 'border-border/40 shadow-[0_1px_3px_rgba(0,0,0,0.05),0_4px_12px_rgba(0,0,0,0.07),inset_0_0.5px_0_hsl(30_8%_82%/0.04)]',
        )}
        style={{ transitionTimingFunction: 'cubic-bezier(0.25, 1, 0.5, 1)' }}
      >
        <div className="flex max-h-[min(45vh,400px)] flex-col gap-1">
          {aboveComposer ? (
            <div
              data-composer-attention-scroll="interruption"
              className="workspace-attention-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain"
            >
              {aboveComposer}
            </div>
          ) : null}
          {aboveComposer && (triggerAttentionPanel || composerAttentionPanel) ? (
            <div className="h-px shrink-0 bg-border/35" aria-hidden="true" />
          ) : null}
          {triggerAttentionPanel ? (
            <div className="shrink-0">{triggerAttentionPanel}</div>
          ) : null}
          {triggerAttentionPanel && composerAttentionPanel ? (
            <div className="h-px shrink-0 bg-border/35" aria-hidden="true" />
          ) : null}
          {composerAttentionPanel ? (
            <div className="shrink-0">{composerAttentionPanel}</div>
          ) : null}
        </div>
      </div>
    );
  }, [
    aboveComposer,
    composerAttentionPanel,
    triggerAttentionPanel,
  ]);
  const attentionMotionKey = [
    aboveComposer ? 'interrupt' : 'base',
    triggerPanelState ? 'trigger' : 'no-trigger',
    combinedAboveComposer ? 'dock' : 'no-dock',
  ].join(':');
  const attachmentMotionKey = useMemo(
    () => attachments.map((attachment) => attachment.id).join('|'),
    [attachments],
  );

  useGSAP(() => {
    const dock = attentionDockRef.current;
    if (!dock) {
      return;
    }

    if (shouldReduceMotion()) {
      clearMotionProps(dock);
      return;
    }

    gsap.killTweensOf(dock);
    gsap.fromTo(
      dock,
      { autoAlpha: 0, y: 12, scale: 0.985 },
      {
        autoAlpha: 1,
        y: 0,
        scale: 1,
        duration: ccemMotion.duration.base,
        ease: ccemMotion.ease.standard,
        clearProps: 'opacity,visibility,transform',
      },
    );
  }, { dependencies: [attentionMotionKey], scope: composerShellRef, revertOnUpdate: true });

  useGSAP(() => {
    const strip = attachmentStripRef.current;
    const currentIds = attachments.map((attachment) => attachment.id);
    const previousIds = previousAttachmentIdsRef.current;
    previousAttachmentIdsRef.current = currentIds;
    if (!strip) {
      return;
    }

    const newChips = gsap.utils.toArray<HTMLElement>('[data-composer-attachment-chip]', strip)
      .filter((element) => {
        const id = element.dataset.attachmentId;
        return id ? !previousIds.includes(id) : false;
      });

    if (shouldReduceMotion() || newChips.length === 0) {
      return;
    }

    gsap.fromTo(
      newChips,
      { autoAlpha: 0, y: 8, scale: 0.96 },
      {
        autoAlpha: 1,
        y: 0,
        scale: 1,
        duration: ccemMotion.duration.base,
        ease: ccemMotion.ease.standard,
        stagger: 0.035,
        clearProps: 'opacity,visibility,transform',
      },
    );
  }, { dependencies: [attachmentMotionKey, isDragTarget], scope: composerShellRef, revertOnUpdate: true });

  const previousActionRef = useRef({ resolvedActionLabel, isSubmitting });
  useGSAP(() => {
    const previous = previousActionRef.current;
    if (previous.resolvedActionLabel === resolvedActionLabel && previous.isSubmitting === isSubmitting) return;
    previousActionRef.current = { resolvedActionLabel, isSubmitting };
    const button = primaryActionButtonRef.current;
    if (!button || shouldReduceMotion()) {
      return;
    }

    gsap.fromTo(
      button,
      { scale: 0.94 },
      {
        scale: 1,
        duration: ccemMotion.duration.quick,
        ease: ccemMotion.ease.standard,
        clearProps: 'transform',
      },
    );
  }, { dependencies: [resolvedActionLabel, isSubmitting], scope: composerShellRef, revertOnUpdate: true });

  // Compact (split-view panes) puts the prompt inline in the footer row,
  // between the icon-only options and the send button.
  const defaultEditorMinHeight = compact ? 24 : hero ? 68 : 40;
  const promptAreaNode = (<div
    onCompositionStartCapture={dismissSuggestion}
    onInputCapture={dismissSuggestion}
    className={cn('relative', compact ? 'min-h-[24px] min-w-0 flex-1 py-1' : hero ? 'min-h-[68px]' : 'min-h-[40px]')}>
      <PromptArea
        ref={promptAreaRef}
        value={composerSegments}
        onChange={handlePromptSegmentsChange}
        triggers={promptAreaTriggers}
        placeholder={showSuggestion ? '' : promptPlaceholder}
        disabled={disabled}
        minHeight={defaultEditorMinHeight}
        maxHeight={compact ? 160 : 260}
        autoGrow
        markdown={false}
        onSubmit={() => void handleComposerSubmit()}
        onChipClick={handlePromptChipClick}
        onChipAdd={handlePromptChipAdd}
        onImagePaste={(files) => void handleImagePaste(files)}
        onBeforeTextPaste={handleBeforeTextPaste}
        onTriggerPanelChange={setTriggerPanelState}
        triggerPanelPlacement="external"
        onKeyDown={(event) => {
          textareaProps?.onKeyDown?.(event as unknown as ReactKeyboardEvent<HTMLTextAreaElement>);
          if (event.defaultPrevented) {
            return;
          }

          if (showSuggestion && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229
            && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey
            && (event.key === 'Tab' || event.key === 'Escape' || event.key === 'Enter')) {
            event.preventDefault();
            if (event.key === 'Tab') acceptSuggestion();
            else if (event.key === 'Escape') dismissSuggestion();
            return;
          }
          const escInterruptDecision = decideComposerEscInterrupt({
            key: event.key,
            isArmed: escInterruptArmed,
            available: escInterruptAvailable,
            triggerPanelOpen: triggerPanelState != null,
            isComposing: event.nativeEvent.isComposing,
            keyCode: event.nativeEvent.keyCode,
            repeat: event.nativeEvent.repeat,
            defaultPrevented: event.defaultPrevented,
          });
          if (escInterruptDecision.kind === 'arm') {
            event.preventDefault();
            armEscInterrupt();
            return;
          }
          if (escInterruptDecision.kind === 'confirm') {
            event.preventDefault();
            disarmEscInterrupt();
            void onEscInterrupt?.();
            return;
          }
          if (escInterruptDecision.kind === 'disarm') {
            disarmEscInterrupt();
          }

          if (event.key === 'Tab' && event.shiftKey && planButtonVisible && onPlanModeEnabledChange) {
            event.preventDefault();
            onPlanModeEnabledChange(!planModeEnabled);
          }

          // Shift+~: Dynamic Routing opt-in for routing-capable composers
          // (idempotent enable). Local to the focused composer input.
          handleRouteShortcut(event);
        }}
        className="ccem-prompt-area"
        aria-label={promptPlaceholder}
        aria-keyshortcuts={routeShortcutAvailable ? 'Shift+Backquote' : undefined}
      />
      {showSuggestion && (
        <Button
          type="button"
          variant="ghost"
          data-composer-suggestion
          title={suggestedPrompt.prompt}
          onMouseDown={(event) => event.preventDefault()}
          onClick={acceptSuggestion}
          className={cn('absolute left-0 h-auto max-w-full justify-start gap-2 p-0 text-left font-normal text-muted-foreground hover:translate-y-0 hover:bg-transparent', compact ? 'top-1' : 'top-0')}
        >
          <span className="truncate">{suggestedPrompt.prompt}</span>
          <kbd className="shrink-0 rounded border px-1 text-[10px]">Tab</kbd>
        </Button>
      )}
    </div>
  );

  return (
    <div className={cn('shrink-0', compact ? 'px-3 pb-3 pt-1' : 'px-2 pb-3 pt-2 sm:px-4')}>
      <div ref={composerShellRef} className="relative mx-auto w-full max-w-5xl">
        {floatingAboveComposer ? (
          <div data-composer-attention-layout="overlay" className="workspace-attention-dock pointer-events-none absolute inset-x-0 bottom-[calc(100%-18px)] z-30 flex justify-center">
            <div style={{ maxHeight: `min(60vh, 440px, ${floatingAttentionMaxHeight}px)` }} className="pointer-events-auto w-[95%] overflow-y-auto overscroll-contain rounded-t-[18px] border-x border-t border-border/70 bg-surface-raised px-2.5 pt-2 pb-6 shadow-lg">
              {floatingAboveComposer}
            </div>
          </div>
        ) : null}
        {teamSessionKey && TeamParts && !combinedAboveComposer && !floatingAboveComposer ? (
          <TeamParts.Dock sessionKey={teamSessionKey} compact={compact} />
        ) : null}
        {combinedAboveComposer ? (
          <div ref={attentionDockRef} data-composer-attention-layout="inline" className="workspace-attention-dock relative z-10 -mb-[18px] flex justify-center">
            <div className="pointer-events-auto w-[95%]">
              {combinedAboveComposer}
            </div>
          </div>
        ) : null}

        {inlineSkillPopover ? (
          <Popover open onOpenChange={(open) => {
            if (!open) {
              setInlineSkillPopover(null);
            }
          }}>
            <PopoverAnchor asChild>
              <span
                aria-hidden="true"
                className="pointer-events-none absolute"
                style={{
                  left: inlineSkillPopover.anchor.left,
                  top: inlineSkillPopover.anchor.top,
                  width: inlineSkillPopover.anchor.width,
                  height: inlineSkillPopover.anchor.height,
                }}
              />
            </PopoverAnchor>
            <PopoverContent
              align="start"
              side="bottom"
              sideOffset={8}
              collisionPadding={12}
              className="z-[70] w-[360px] max-w-[calc(100vw-24px)] rounded-xl border-border/45 bg-popover p-0 shadow-md"
            >
              <ComposerSkillInfoPanel
                token={inlineSkillPopover.token}
                onClose={() => setInlineSkillPopover(null)}
              />
            </PopoverContent>
          </Popover>
        ) : null}

        <div
          ref={composerDropTargetRef}
          data-composer-shell-card
          data-composer-drop-active={isDragTarget || undefined}
          className={cn(
            'relative z-20 border border-border/40 bg-surface-raised shadow-[0_40px_120px_-70px_rgba(0,0,0,0.38)] transition-[border-color,box-shadow] duration-300',
            // Compact: corner radius = 32px action button radius (16) + inset (6px padding + 1px border),
            // with equal insets on every side, so the round buttons sit concentric in the corners.
            compact
              ? 'rounded-[23px] p-1.5 shadow-[0_1px_2px_hsl(var(--glass-shadow-base)/0.06)]'
              : hero
                ? 'rounded-[22px] px-5 pt-4 pb-3'
                : 'rounded-[20px] px-4 pt-3.5 pb-2.5',
            isDragTarget && 'border-primary/45 ring-4 ring-primary/10',
            planModeEnabled && 'border-primary/15',
          )}
        >
          {planModeEnabled || routeRuntimeId || routeDraftPillVisible || teamDraft ? (
            <div className="mb-3 flex items-center gap-2 empty:hidden">
              {planModeEnabled ? (
                <span className="inline-flex items-center gap-1.5 rounded-[6px] bg-primary/[0.06] px-2 py-0.5 text-[10px] font-medium leading-5 text-primary/70">
                  <ListChecks className="h-3 w-3" />
                  {t('workspace.composerPlanModeShort')}
                </span>
              ) : null}
              {teamDraft && TeamParts ? <TeamParts.DraftPill draft={teamDraft} onDraftChange={setTeamRequest} /> : null}
              {routeRuntimeId ? (
                <WorkspaceRoutePill
                  runtimeId={routeRuntimeId}
                  onNavigateEnvironments={onNavigateEnvironments}
                />
              ) : null}
              {routeDraftPillVisible && routeDraft && onRouteDraftChange ? (
                <ComposerRouteDraftPill draft={routeDraft} onDraftChange={onRouteDraftChange} />
              ) : null}
            </div>
          ) : null}
          <ComposerSessionReferenceStrip references={sessionReferences} disabled={disabled} onSelect={setReferencePreview} />
          {referencePreview && workingDir ? (
            <ComposerSessionReferencePanel key={referencePreview.runtime_id} session={referencePreview} client={sessionReferencesClient}
              workingDir={workingDir} sourceRuntimeId={currentRuntimeId}
              draftText={handoffDraftText(composerSegments)} onClose={() => setReferencePreview(null)} />
          ) : null}
          {annotations.length > 0 && onUpdateAnnotation && onRemoveAnnotation && onClearAnnotations ? (
            <div className={cn(aboveTextarea ? 'mb-2' : 'mb-3')}>
              <WorkspaceComposerAnnotations
                annotations={annotations}
                onUpdate={onUpdateAnnotation}
                onRemove={onRemoveAnnotation}
                onClear={onClearAnnotations}
              />
            </div>
          ) : null}
          {aboveTextarea ? (
            <div className="mb-3">
              {aboveTextarea}
            </div>
          ) : null}

          {isDragTarget ? (
            <div
              data-composer-drop-overlay
              className="pointer-events-none absolute inset-1.5 z-30 flex items-center justify-center gap-2.5 rounded-[16px] border-2 border-dashed border-primary/45 bg-surface-raised/95 text-primary backdrop-blur-sm"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/10">
                <Paperclip className="h-4 w-4" />
              </span>
              <span className="text-sm font-medium">{t('workspace.composerAttachmentDropHint')}</span>
              {draggedFileCount > 1 ? (
                <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium tabular-nums">{draggedFileCount}</span>
              ) : null}
            </div>
          ) : null}

          {attachments.length > 0 ? (
            <div ref={attachmentStripRef} className="mb-3 flex flex-wrap gap-2">
              {attachments.map((attachment) => (
                <ComposerAttachmentChip
                  key={attachment.id}
                  attachment={attachment}
                  onRemove={removeAttachment}
                  onImageClick={(image) => setPreviewingImageId(image.id)}
                />
              ))}
            </div>
          ) : null}

          {rejectedDrafts.map((rejectedDraft, index) => (
            <div key={index} className="mb-2 flex items-center gap-2" data-composer-rejected-draft>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{segmentsToPlainText(rejectedDraft.segments)}</span>
              <Button size="sm" variant="outline" onClick={() => {
                if (recoveredDraftsRef.current.has(rejectedDraft)) return;
                if (onAnnotationsRestore?.(rejectedDraft.annotations) === false) {
                  setRecoveryBlocked(true);
                  return;
                }
                recoveredDraftsRef.current.add(rejectedDraft);
                setRecoveryBlocked(false);
                const currentSegments = promptAreaRef.current?.getSegments() ?? composerSegments;
                const presentIds = new Set(attachmentsRef.current.map((attachment) => attachment.id));
                let imageIndex = getNextComposerImagePlaceholderIndex(attachmentsRef.current);
                const restored = rejectedDraft.attachments.filter((attachment) => !presentIds.has(attachment.id))
                  .map((attachment) => attachment.kind === 'image'
                    ? { ...attachment, placeholder: createComposerImagePlaceholder(imageIndex++) }
                    : attachment);
                const restoredImages = new Map(restored.filter((attachment) => attachment.kind === 'image')
                  .map((attachment) => [attachment.id, attachment]));
                const restoredSegments = rejectedDraft.segments.map((segment) => {
                  if (segment.type !== 'chip') return segment;
                  const data = segment.data as ComposerPromptChipData | undefined;
                  if (data?.kind !== 'image' || !data.attachmentId) return segment;
                  const attachment = restoredImages.get(data.attachmentId);
                  return attachment ? { ...segment, value: attachment.placeholder, displayText: attachment.placeholder,
                    data: { ...data, placeholder: attachment.placeholder } } : segment;
                });
                const sameText = JSON.stringify(currentSegments) === JSON.stringify(restoredSegments);
                const recoveredSegments: Segment[] = sameText ? currentSegments : [...currentSegments, { type: 'text', text: '\n\n' }, ...restoredSegments];
                if (promptAreaRef.current) promptAreaRef.current.setSegments(recoveredSegments);
                else syncComposerSegments(recoveredSegments);
                addAttachments(restored);
                if (rejectedDraft.recoveryId && recoveryDraftIdRef.current) {
                  discardRejectedRecoveryDraft(recoveryDraftKey, rejectedDraft.recoveryId);
                }
                setRejectedDrafts((previous) => previous.filter((snapshot) => snapshot !== rejectedDraft));
              }}>{t('workspace.composerRecoverRejected')}</Button>
            </div>
          ))}

          {recoveryBlocked ? <p role="alert" className="mb-2 text-xs text-destructive">{t('workspace.composerRecoveryLimit')}</p> : null}
          {skillReadError !== null ? (
            <div
              role="alert"
              data-composer-skill-read-error
              className="mb-2 flex items-start justify-between gap-3 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2"
            >
              <div className="flex min-w-0 items-start gap-2">
                <AlertCircle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
                <div className="min-w-0">
                  <p className="text-xs font-medium leading-5 text-destructive">
                    {t('workspace.composerSkillReadErrorTitle')}
                    {skillReadError.length > 0 ? (
                      <span className="font-normal text-muted-foreground">：{skillReadError.join(' / ')}</span>
                    ) : null}
                  </p>
                  <p className="text-xs leading-5 text-muted-foreground">
                    {t('workspace.composerSkillReadErrorHint')}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  data-composer-skill-read-retry
                  variant="outline"
                  size="sm"
                  className="h-6 rounded-full px-2.5 text-[11px] text-destructive hover:bg-destructive/10 hover:text-destructive"
                  disabled={disabled || isSubmitting}
                  onClick={() => void handleComposerSubmit()}
                >
                  {t('common.retry')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6 rounded-full text-muted-foreground hover:text-foreground"
                  aria-label={t('common.close')}
                  onClick={() => setSkillReadError(null)}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          ) : null}
          <input
            ref={imagePickerInputRef}
            data-testid="composer-image-picker-input"
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            multiple
            className="hidden"
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              if (files.length > 0) {
                void handleImagePaste(files, 'picker');
              }
              promptAreaRef.current?.focus();
            }}
          />
          {compact ? null : promptAreaNode}

          <div
            ref={composerFooterRef}
            data-compact={compact || composerFooterCompact || undefined}
            data-narrow={!compact && !composerFooterCompact && composerFooterNarrow ? '' : undefined}
            className={cn(
              'group/composer-footer flex items-center',
              compact
                ? 'flex-nowrap items-end gap-1'
                : cn(hero ? 'mt-2' : 'mt-1.5', 'flex-wrap gap-1.5 data-[compact]:gap-1'),
            )}
          >
            <ComposerQuickMenu
                hidePickSessionAction={hidePickSessionAction}
                provider={provider}
                disabled={disabled}
                supportsImages={capabilities.supportsImages}
                workingDir={workingDir}
                currentRuntimeId={currentRuntimeId}
                sessionReferencesClient={sessionReferencesClient}
                selectedSessionIds={selectedSessionIds}
                onAttachFiles={handleAttachFilesFromDialog}
                onAttachImages={() => imagePickerInputRef.current?.click()}
                onSelectSessionReference={handleSelectSessionReference}
                planModeEnabled={planModeEnabled}
                planButtonVisible={planButtonVisible}
                planModeHint={planModeHint}
                planModeKind={capabilities.planModeKind}
                onPlanModeEnabledChange={onPlanModeEnabledChange}
                triggerClassName={!compact ? (hero ? '-ml-2' : '-ml-1.5') : 'rounded-full'}
                teamRows={canFormTeam && TeamParts ? (close) => (
                  <TeamParts.MenuRows draft={teamDraft} onDraftChange={setTeamRequest} onPicked={() => { close(); promptAreaRef.current?.focus(); }} />
                ) : undefined}
                routeDraftRow={routeDraft != null && onRouteDraftChange && isRouteDraftRowVisible(provider) ? (
                  <ComposerRouteDraftRow
                    draft={routeDraft}
                    onDraftChange={onRouteDraftChange}
                    showSeparator={false}
                  />
                ) : null}
              />

            {onLaunchNewSession ? (
              <ComposerEnginePicker
                provider={provider}
                codexInstalled={codexInstalled}
                agyInstalled={agyInstalled}
                opencodeInstalled={opencodeInstalled}
                disabled={disabled}
                onLaunchNewSession={onLaunchNewSession}
              />
            ) : null}

            {controls}

            {compact ? promptAreaNode : null}

            <div className={cn('flex shrink-0 items-center', compact ? 'gap-1' : cn('ml-auto gap-1.5', hero ? '-mr-2' : '-mr-1.5'))}>
              {secondaryActions}

              <Button
                ref={primaryActionButtonRef}
                data-workspace-composer-submit={onPrimaryAction ? undefined : ''}
                data-esc-interrupt={escInterruptArmed ? 'armed' : undefined}
                type="button"
                size="icon"
                variant={primaryActionVariant}
                aria-label={resolvedActionLabel}
                title={resolvedActionLabel}
                disabled={resolvedPrimaryDisabled}
                onClick={() => {
                  if (escInterruptArmed) {
                    disarmEscInterrupt();
                    void onEscInterrupt?.();
                    return;
                  }
                  if (onPrimaryAction) {
                    void onPrimaryAction();
                    return;
                  }
                  void handleComposerSubmit();
                }}
                className={cn(
                  'h-8 w-8 rounded-full shadow-[0_14px_36px_-18px_rgba(0,0,0,0.42)]',
                  primaryActionClassName,
                )}
              >
                {resolvedPrimaryIcon}
              </Button>
            </div>
          </div>
        </div>
      </div>

      <Dialog
        open={previewingImage !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPreviewingImageId(null);
            setPreviewImageSize(null);
          }
        }}
      >
        <DialogContent
          className="w-fit max-w-[calc(100vw-2rem)] border-border/45 bg-popover p-0 sm:max-w-[calc(100vw-3rem)] sm:rounded-2xl"
        >
          <DialogTitle className="sr-only">
            {t('workspace.composerImagePreview')}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {previewingImage?.name ?? ''}
          </DialogDescription>
          {previewingImage && previewingImageSrc ? (
            <div className="flex w-fit max-w-full flex-col items-center gap-3 p-2">
              <div
                className="flex max-h-[min(78vh,720px)] max-w-[min(92vw,960px)] items-center justify-center overflow-hidden rounded-xl bg-black/85"
                style={previewImageFrameStyle}
              >
                <img
                  src={previewingImageSrc}
                  alt={previewingImage.name}
                  className={cn(
                    'block object-contain',
                    previewImageSize
                      ? 'h-full w-full'
                      : 'max-h-[min(78vh,720px)] max-w-[min(92vw,960px)]',
                  )}
                  onLoad={(event) => {
                    const { naturalHeight, naturalWidth } = event.currentTarget;
                    if (naturalWidth > 0 && naturalHeight > 0) {
                      setPreviewImageSize({ width: naturalWidth, height: naturalHeight });
                    }
                  }}
                />
              </div>
              <div className="flex w-full items-center justify-between gap-3 px-1 pb-1 text-[11px] text-muted-foreground">
                <span className="min-w-0 truncate font-medium text-foreground/85">
                  {previewingImage.name}
                </span>
                <span className="shrink-0 tabular-nums">
                  {formatImageSize(previewingImage.byteSize)}
                </span>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

const MemoizedWorkspaceSessionComposer = memo(WorkspaceSessionComposer);
export { MemoizedWorkspaceSessionComposer as WorkspaceSessionComposer };
