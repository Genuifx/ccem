import { useEffect, useRef, useState } from 'react';
import { MacFullscreenWindowControls } from './MacFullscreenWindowControls';
import { ccemMotion, gsap, shouldReduceMotion, useGSAP } from '@/lib/gsapMotion';
import { Progress } from '@/components/ui/progress';
import { useLocale } from '@/locales';
import type { StartupPhase } from '@/hooks/useStartup';

interface StartupSplashProps {
  exiting?: boolean;
  phase?: StartupPhase;
  onExitComplete?: () => void;
}

const EXIT_FALLBACK_MS = 800;

export function StartupSplash({ exiting = false, phase = 'preparing', onExitComplete }: StartupSplashProps) {
  const { t } = useLocale();
  const [showProgress, setShowProgress] = useState(false);
  const splashRef = useRef<HTMLDivElement | null>(null);
  const centerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (exiting) return;
    const timer = window.setTimeout(() => setShowProgress(true), 3000);
    return () => window.clearTimeout(timer);
  }, [exiting]);

  // WebKit suspends requestAnimationFrame for hidden windows. GSAP's ticker
  // then cannot finish the exit timeline, which used to leave the loaded app
  // permanently covered by the splash. Timers still advance in that state, so
  // keep animation as progressive enhancement and make removal deterministic.
  useEffect(() => {
    if (!exiting || !showProgress) {
      return;
    }
    const fallbackId = window.setTimeout(() => {
      onExitComplete?.();
    }, EXIT_FALLBACK_MS);
    return () => window.clearTimeout(fallbackId);
  }, [exiting, onExitComplete, showProgress]);

  useGSAP(() => {
    if (!exiting) return;
    const splash = splashRef.current;
    const center = centerRef.current;
    if (!splash || !center) {
      return;
    }

    // Most launches are ready before progress appears. Remove the static
    // cover in the layout phase, before WebKit composites two whole windows.
    if (!showProgress || shouldReduceMotion()) {
      onExitComplete?.();
      return;
    }

    gsap.timeline({ onComplete: onExitComplete })
      .to(center, {
        autoAlpha: 0,
        y: -14,
        scale: 0.98,
        duration: ccemMotion.duration.quick,
        ease: ccemMotion.ease.soft,
      })
      .to(splash, {
        autoAlpha: 0,
        duration: ccemMotion.duration.quick,
        ease: ccemMotion.ease.standard,
      }, '<');
  }, { dependencies: [exiting, onExitComplete, showProgress], scope: splashRef });

  return (
    <div
      ref={splashRef}
      className="startup-splash"
      data-tauri-drag-region
      data-exiting={exiting ? 'true' : undefined}
      aria-label="CCEM loading"
    >
      <MacFullscreenWindowControls />

      <div ref={centerRef} className="startup-splash-center">
        <div className="startup-logo-aura" aria-hidden="true" />
        <img src="/logo.png" alt="CCEM" className="startup-logo" />
        <div className="startup-brand" aria-hidden="true">CCEM</div>
        {!exiting && (showProgress || phase === 'failed') ? (
          <div className="startup-progress" data-startup-phase={phase}>
            {phase !== 'failed' ? <Progress aria-label={t(`startup.${phase}`)} /> : null}
            <p role={phase === 'failed' ? 'alert' : 'status'} aria-live="polite">
              {t(`startup.${phase}`)}
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
