import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MacFullscreenWindowControls } from './MacFullscreenWindowControls';
import { shouldReduceMotion } from '@/lib/gsapMotion';
import { getPerformanceMode } from '@/lib/performance';
import { createDotField, type DotField } from '@/lib/dotField';
import { typedMask, wordMask, workspaceMask } from '@/components/onboarding/dotShapes';
import { isFirstRunCandidate } from '@/components/onboarding/firstRun';
import '@/components/onboarding/onboarding.css';
import { Progress } from '@/components/ui/progress';
import { useLocale } from '@/locales';
import type { StartupPhase } from '@/hooks/useStartup';

interface StartupSplashProps {
  exiting?: boolean;
  /** Another dot scene takes over in this commit, so leave without a farewell. */
  handoff?: boolean;
  phase?: StartupPhase;
  onExitComplete?: () => void;
}

const EXIT_MS = 480;
/** How long the word needs to form and be read. A slow start never waits extra. */
const WORD_MS = 480;

export function StartupSplash({ exiting = false, handoff = false, phase = 'preparing', onExitComplete }: StartupSplashProps) {
  const { t } = useLocale();
  const [showProgress, setShowProgress] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fieldRef = useRef<DotField | null>(null);
  const wordReadyAtRef = useRef(0);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (exiting) return;
    const timer = window.setTimeout(() => setShowProgress(true), 3000);
    return () => window.clearTimeout(timer);
  }, [exiting]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const field = canvas && createDotField(canvas, shouldReduceMotion() || getPerformanceMode() === 'reduced');
    if (!field) return;
    fieldRef.current = field;
    if (isFirstRunCandidate()) {
      field.show(typedMask(0));
    } else {
      const origin = { x: window.innerWidth / 2, y: window.innerHeight * 0.41, speed: 260 };
      // The surface wave trails far behind the word, so keep it a faint ripple.
      field.poke(origin.x, origin.y, 2, 3);
      field.show(wordMask('CCEM'), origin);
      wordReadyAtRef.current = performance.now() + WORD_MS;
    }
    window.addEventListener('resize', field.resize);
    return () => {
      window.removeEventListener('resize', field.resize);
      field.destroy();
      fieldRef.current = null;
    };
  }, []);

  // The workspace mounts under this layer as soon as it can, but the word gets
  // to finish first: a fast start used to cut it off after a few dots. Timers
  // end the farewell because WebKit suspends animation frames for hidden
  // windows, which once left the loaded app covered for good.
  useLayoutEffect(() => {
    if (!exiting) return;
    const field = fieldRef.current;
    if (!field || handoff || shouldReduceMotion() || getPerformanceMode() === 'reduced') {
      onExitComplete?.();
      return;
    }
    let timer = window.setTimeout(() => {
      setLeaving(true);
      // No poke here: a strong wave bends the outline away from the real edges.
      field.show(workspaceMask(field.gap), { x: window.innerWidth / 2, y: window.innerHeight * 0.41, speed: 240 });
      timer = window.setTimeout(() => onExitComplete?.(), EXIT_MS);
    }, Math.max(0, wordReadyAtRef.current - performance.now()));
    return () => window.clearTimeout(timer);
  }, [exiting, handoff, onExitComplete]);

  return (
    <div
      className="startup-splash dot-scene"
      data-tauri-drag-region
      data-exiting={exiting ? 'true' : undefined}
      data-leaving={leaving ? 'true' : undefined}
      aria-label="CCEM loading"
    >
      <div className="dot-scene-backdrop pointer-events-none" aria-hidden="true" />
      <canvas ref={canvasRef} className="dot-scene-canvas pointer-events-none" aria-hidden="true" />
      <MacFullscreenWindowControls />

      {!exiting && (showProgress || phase === 'failed') ? (
        <div className="startup-progress dot-focus-in" data-startup-phase={phase}>
          {phase !== 'failed' ? <Progress aria-label={t(`startup.${phase}`)} /> : null}
          <p role={phase === 'failed' ? 'alert' : 'status'} aria-live="polite">
            {t(`startup.${phase}`)}
          </p>
        </div>
      ) : null}
    </div>
  );
}
