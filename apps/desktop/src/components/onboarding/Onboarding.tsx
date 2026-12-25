import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { invoke } from '@tauri-apps/api/core';
import { ENV_PRESETS, ENV_PRESET_METADATA } from '@ccem/core/browser';
import { MacFullscreenWindowControls } from '@/components/layout/MacFullscreenWindowControls';
import { Button } from '@/components/ui/button';
import { createDotField, type DotField } from '@/lib/dotField';
import { shouldReduceMotion } from '@/lib/gsapMotion';
import { ChevronLeft, ChevronRight } from '@/lib/lucide-react';
import { useNativeBrowserOverlayRef } from '@/lib/nativeBrowserOverlay';
import { getPerformanceMode } from '@/lib/performance';
import { useLocale } from '@/locales';
import {
  BRAND_LENGTH,
  providerMask,
  toolMarkOrigin,
  toolsMask,
  typedMask,
  workspaceMask,
  type ToolState,
} from './dotShapes';
import './onboarding.css';

const TOOLS = [
  { name: 'Claude Code', command: 'check_claude_installed' },
  { name: 'Codex', command: 'check_codex_installed' },
  { name: 'OpenCode', command: 'check_opencode_installed' },
  { name: 'Antigravity', command: 'check_agy_installed' },
] as const;

const SPELLED_HOLD_MS = 1100;
const LEAVE_MS = 520;

type Phase = 'type' | 'tools' | 'provider' | 'leaving';

interface OnboardingProps {
  /** Receives the preset to connect, or null to go straight to the workspace. */
  onComplete: (preset: string | null) => void;
}

export function Onboarding({ onComplete }: OnboardingProps) {
  const { t, lang } = useLocale();
  const [phase, setPhase] = useState<Phase>('type');
  const [typed, setTyped] = useState(0);
  const [tools, setTools] = useState<ToolState[]>(() => TOOLS.map(() => 'checking'));
  const [selected, setSelected] = useState(0);
  const [grid, setGrid] = useState({ gap: 10, cols: 0, rows: 0 });
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const fieldRef = useRef<DotField | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const leavingRef = useRef(false);
  const overlayRef = useNativeBrowserOverlayRef<HTMLDivElement>(contentRef);

  const providers = useMemo(() => [
    { preset: null, name: 'Claude', description: t('onboarding.officialDescription') },
    ...Object.keys(ENV_PRESETS).map((preset) => ({
      preset,
      name: ENV_PRESET_METADATA[preset]?.displayName[lang] ?? preset,
      description: ENV_PRESET_METADATA[preset]?.description[lang] ?? '',
    })),
  ], [lang, t]);
  const provider = providers[selected];

  const center = () => ({ x: window.innerWidth / 2, y: window.innerHeight * 0.41 });

  useLayoutEffect(() => {
    const field = canvas && createDotField(canvas, shouldReduceMotion() || getPerformanceMode() === 'reduced');
    if (!field) return;
    fieldRef.current = field;
    const measure = () => setGrid({ gap: field.gap, cols: field.cols, rows: field.rows });
    const resize = () => { field.resize(); measure(); };
    field.show(typedMask(0));
    measure();
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('resize', resize);
      field.destroy();
      fieldRef.current = null;
    };
  }, [canvas]);

  // Look for the tools while the user is still playing with the first screen.
  useEffect(() => {
    let cancelled = false;
    TOOLS.forEach(({ command }, index) => {
      invoke<boolean>(command).catch(() => false).then((found) => {
        if (cancelled) return;
        setTools((states) => states.map((state, i) => (i === index ? (found ? 'found' : 'missing') : state)));
      });
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (typed < BRAND_LENGTH) return;
    const timer = window.setTimeout(() => setPhase((now) => (now === 'type' ? 'tools' : now)), SPELLED_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [typed]);

  useEffect(() => {
    if (phase === 'tools') fieldRef.current?.show(toolsMask(tools), center());
  }, [phase, tools]);

  // Buttons appear with each step; focus follows so Enter always moves on.
  useEffect(() => {
    if (phase === 'tools' || phase === 'provider') primaryRef.current?.focus({ preventScroll: true });
  }, [phase]);

  const type = () => {
    if (typed >= BRAND_LENGTH) return;
    const next = typed + 1;
    const x = window.innerWidth * (0.12 + 0.19 * next), { y } = center();
    fieldRef.current?.poke(x, y, 7, 3);
    fieldRef.current?.show(typedMask(next), { x, y });
    setTyped(next);
  };

  const showProvider = (index: number, direction: number) => {
    const { x: middle, y } = center();
    const x = middle + direction * window.innerWidth * 0.36;
    fieldRef.current?.poke(x, y, 3, 3);
    fieldRef.current?.show(providerMask(providers[index].name, index, providers.length), { x, y, speed: 150 });
    setSelected(index);
  };

  const turn = (direction: number) =>
    showProvider((selected + direction + providers.length) % providers.length, direction);

  const chooseProvider = () => {
    setPhase('provider');
    showProvider(selected, 0);
  };

  const leave = useCallback((preset: string | null) => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    setPhase('leaving');
    const field = fieldRef.current;
    if (!field || shouldReduceMotion()) {
      onComplete(preset);
      return;
    }
    const origin = { x: window.innerWidth / 2, y: window.innerHeight * 0.41 };
    field.poke(origin.x, origin.y, 6, 4);
    field.show(workspaceMask(field.gap), { ...origin, speed: 200 });
    window.setTimeout(() => onComplete(preset), LEAVE_MS);
  }, [onComplete]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Quit still works; every other app shortcut waits until the app is visible.
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'q') return;
    event.stopPropagation();
    if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
    const onButton = event.target instanceof HTMLElement && event.target.closest('button');
    if (phase === 'type' && !onButton && event.key.length === 1) {
      event.preventDefault();
      type();
    } else if (phase === 'provider' && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      turn(event.key === 'ArrowLeft' ? -1 : 1);
    }
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button, [data-tauri-drag-region]')) return;
    fieldRef.current?.poke(event.clientX, event.clientY, 5);
    if (phase === 'type') type();
  };

  const settled = !tools.includes('checking');
  const anyFound = tools.includes('found');
  const title = {
    type: t('onboarding.typeTitle'),
    tools: !settled ? t('onboarding.toolsChecking') : t(anyFound ? 'onboarding.toolsFound' : 'onboarding.toolsNone'),
    provider: t('onboarding.providerTitle'),
    leaving: '',
  }[phase];
  const hint = {
    type: t('onboarding.typeHint'),
    tools: settled && !anyFound ? t('onboarding.toolsNoneHint') : '',
    provider: provider.description,
    leaving: '',
  }[phase];
  const spelled = phase === 'type' && typed > 0;

  return (
    <DialogPrimitive.Root open>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          ref={overlayRef}
          className="dot-scene fixed inset-0 z-[240] select-none overflow-hidden outline-none"
          data-leaving={phase === 'leaving' ? 'true' : undefined}
          data-onboarding-phase={phase}
          tabIndex={-1}
          onOpenAutoFocus={(event) => { event.preventDefault(); contentRef.current?.focus({ preventScroll: true }); }}
          onEscapeKeyDown={(event) => { event.preventDefault(); leave(null); }}
          onKeyDown={handleKeyDown}
          onPointerDown={handlePointerDown}
          onPointerMove={(event) => { if (phase !== 'leaving') fieldRef.current?.poke(event.clientX, event.clientY, 0.5, 1); }}
        >
          <div className="dot-scene-backdrop" aria-hidden="true" />
          <canvas ref={setCanvas} className="dot-scene-canvas" aria-hidden="true" />
          <div data-tauri-drag-region className="absolute inset-x-0 top-0 h-12" />
          <MacFullscreenWindowControls />

          {phase === 'tools' ? (
            <ul>
              {TOOLS.map(({ name }, index) => {
                const { col, row } = toolMarkOrigin(index, TOOLS.length, grid.cols, grid.rows);
                return (
                  <li
                    key={name}
                    className="dot-focus-in absolute flex -translate-y-1/2 items-baseline gap-2.5 whitespace-nowrap text-sm font-medium"
                    style={{
                      left: (col + 9) * grid.gap,
                      top: (row + 2.5) * grid.gap,
                      animationDelay: `${120 + index * 90}ms`,
                    }}
                  >
                    <span className={tools[index] === 'missing' ? 'opacity-50' : undefined}>{name}</span>
                    <span className="text-xs font-normal text-muted-foreground">{t(`onboarding.tool_${tools[index]}`)}</span>
                  </li>
                );
              })}
            </ul>
          ) : null}

          {phase === 'provider' ? (
            <>
              <Button
                variant="ghost"
                size="icon"
                className="absolute left-6 top-[41%] -translate-y-1/2 rounded-full hover:bg-foreground/[0.06]"
                aria-label={t('onboarding.previous')}
                onClick={() => turn(-1)}
              >
                <ChevronLeft className="h-5 w-5" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="absolute right-6 top-[41%] -translate-y-1/2 rounded-full hover:bg-foreground/[0.06]"
                aria-label={t('onboarding.next')}
                onClick={() => turn(1)}
              >
                <ChevronRight className="h-5 w-5" />
              </Button>
              <span className="sr-only" aria-live="polite">{provider.name}</span>
            </>
          ) : null}

          <div className="absolute inset-x-0 bottom-8 flex flex-col items-center">
            <div className={spelled ? 'opacity-0 transition-opacity duration-300' : undefined}>
              <DialogPrimitive.Title key={`title-${title}`} className="dot-focus-in text-center text-[17px] font-medium leading-6">
                {title}
              </DialogPrimitive.Title>
              <DialogPrimitive.Description key={`hint-${hint}`} className="dot-focus-in mt-1 h-5 text-center text-[13px] leading-5 text-muted-foreground">
                {hint}
              </DialogPrimitive.Description>
            </div>
            <div className="mt-4 flex h-9 items-center gap-2">
              {phase === 'type' ? (
                <Button key="skip" variant="ghost" size="sm" className="font-normal text-muted-foreground hover:bg-foreground/[0.06]" onClick={() => leave(null)}>
                  {t('onboarding.skip')}
                </Button>
              ) : null}
              {phase === 'tools' ? (
                <Button key="continue" ref={primaryRef} size="sm" className="dot-focus-in px-5" onClick={chooseProvider}>
                  {t('onboarding.continue')}
                </Button>
              ) : null}
              {phase === 'provider' ? (
                <>
                  <Button key="start" ref={primaryRef} size="sm" className="px-5" onClick={() => leave(provider.preset)}>
                    {provider.preset ? t('onboarding.connect').replace('{name}', provider.name) : t('onboarding.start')}
                  </Button>
                  {provider.preset ? (
                    <Button key="later" variant="ghost" size="sm" className="font-normal text-muted-foreground hover:bg-foreground/[0.06]" onClick={() => leave(null)}>
                      {t('onboarding.later')}
                    </Button>
                  ) : null}
                </>
              ) : null}
            </div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
