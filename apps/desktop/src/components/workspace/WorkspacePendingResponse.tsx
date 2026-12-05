import { memo, useRef } from 'react';
import type { TurnLiveProgress } from './workspaceEventTranscript';
import { ccemMotion, clearMotionProps, gsap, shouldReduceMotion, useGSAP } from '@/lib/gsapMotion';
import { useLocale } from '@/locales';

/** Progress below this much streaming time gives a noisy rate; hide it. */
const MIN_RATE_GENERATION_MS = 500;

const formatTtft = (ttftMs: number) => (ttftMs < 1000 ? `${Math.round(ttftMs)}ms` : `${(ttftMs / 1000).toFixed(1)}s`);

function resolvePendingDisplay(progress?: TurnLiveProgress) {
  const rawTokens = progress && progress.outputTokens > 0 ? progress.outputTokens : undefined;
  const roundedTokens = rawTokens !== undefined ? Math.round(rawTokens) : undefined;
  const ttftMs = progress && Number.isSafeInteger(progress.ttftMs) && progress.ttftMs! >= 0
    ? progress.ttftMs! : undefined;
  const roundedRate = rawTokens !== undefined && progress?.generationMs !== undefined
    && progress.generationMs >= MIN_RATE_GENERATION_MS
    ? Math.round(rawTokens * 1000 / progress.generationMs) : undefined;
  return { rawTokens, roundedTokens, ttftMs, roundedRate };
}

export const WorkspacePendingResponse = memo(function WorkspacePendingResponse({
  progress,
}: { progress?: TurnLiveProgress }) {
  const { t } = useLocale();
  const pendingRef = useRef<HTMLDivElement | null>(null);

  useGSAP(() => {
    const pending = pendingRef.current;
    if (!pending) return;
    if (shouldReduceMotion()) {
      clearMotionProps(pending);
      return;
    }
    gsap.fromTo(
      pending,
      { autoAlpha: 0, y: 6 },
      {
        autoAlpha: 1,
        y: 0,
        duration: ccemMotion.duration.base,
        ease: ccemMotion.ease.standard,
        clearProps: 'opacity,visibility,transform',
      },
    );
  }, { scope: pendingRef });

  const { rawTokens, roundedTokens, ttftMs, roundedRate } = resolvePendingDisplay(progress);
  const ttft = ttftMs !== undefined ? formatTtft(ttftMs) : undefined;

  return (
    <div
      ref={pendingRef}
      className="flex items-center gap-1.5 py-1 text-[12px]"
      data-turn-progress={rawTokens ?? ''}
      {...(ttftMs !== undefined ? { 'data-turn-ttft': ttftMs } : {})}
    >
      <span className="workspace-thinking-shimmer">{t('workspace.nativeThinking')}</span>
      {roundedTokens !== undefined || ttft !== undefined ? (
        <span className="flex items-center gap-1.5 text-muted-foreground/50">
          {ttft !== undefined ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{t('workspace.turnTtft', { ttft })}</span>
            </>
          ) : null}
          {roundedTokens !== undefined ? (
            <>
              <span aria-hidden="true">·</span>
              <span><span className="tabular-nums">{roundedTokens.toLocaleString()}</span> tokens</span>
            </>
          ) : null}
          {roundedRate !== undefined ? (
            <>
              <span aria-hidden="true">·</span>
              <span><span className="tabular-nums">{roundedRate}</span> tok/s</span>
            </>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}, (prevProps, nextProps) => {
  const prev = resolvePendingDisplay(prevProps.progress);
  const next = resolvePendingDisplay(nextProps.progress);
  return prev.rawTokens === next.rawTokens
    && prev.roundedTokens === next.roundedTokens
    && prev.ttftMs === next.ttftMs
    && prev.roundedRate === next.roundedRate;
});
