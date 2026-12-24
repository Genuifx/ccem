import { useRef } from 'react';
import { ModelIcon, resolveIcon } from '@/components/history/ModelIcon';
import { LEAD_ART } from '@/components/lead/LeadAvatar';
import type { LeadAvatarKey } from '@/components/lead/leadAvatars';
import type { SessionActivity } from '@/components/team/teamModel';
import { resolveEnvironmentIconHint } from '@/components/workspace/sessionTreeIcons';
import { gsap, shouldReduceMotion, useGSAP } from '@/lib/gsapMotion';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/store';
import type { TeamSession } from '@/types/team';
import { CRITTER_FACES } from './critters';

/** The drawing's grid: a 64-unit head behind its laptop. */
export const CRITTER_WIDTH = 84;
const HEIGHT = 74;

type Brand = Pick<TeamSession, 'provider' | 'model' | 'envName'>;
const PLATFORM_ICON: Record<TeamSession['provider'], string> = { agy: 'antigravity', codex: 'codex', claude: 'claude' };

/** Whose model a session runs, as an icon hint. */
function useModelHint(session: Brand | null): string | null {
  const environment = useAppStore((state) =>
    session?.provider === 'claude' ? state.environments.find((item) => item.name === session.envName) : undefined);
  if (!session) return null;
  return [session.model, environment && resolveEnvironmentIconHint(environment), session.provider === 'claude' ? session.envName : null]
    .find((value): value is string => Boolean(value && resolveIcon(value))) ?? PLATFORM_ICON[session.provider];
}

/** Where each state puts the head (grid units, degrees), the lid (1 open) and the paw. */
const POSE: Record<SessionActivity, { y: number; turn: number; lid: number; paw: number }> = {
  working: { y: 0, turn: 0, lid: 1, paw: 0 },
  approval: { y: -7, turn: -4, lid: 1, paw: 1 },
  error: { y: 11, turn: 15, lid: 0.1, paw: 0 },
  idle: { y: 13, turn: -5, lid: 0.1, paw: 0 },
  gone: { y: 15, turn: -5, lid: 0.1, paw: 0 },
};

interface TeamCritterProps {
  avatar: LeadAvatarKey;
  /** Null leaves the laptop without a logo. */
  session: Brand | null;
  /** Wears the lead's crown. */
  crowned?: boolean;
  activity: SessionActivity;
  /** Pixels per grid unit. */
  unit: number;
  /** Its turn in the entrance. */
  seat?: number;
  /** The work is done: everyone jumps up once. */
  cheering?: boolean;
  className?: string;
}

/**
 * A teammate at its laptop, cut off at the edge it sits behind. Typing,
 * asking, napping and passed out are the session's real states.
 */
export function TeamCritter({ avatar, session, crowned, activity, unit, seat = 0, cheering, className }: TeamCritterProps) {
  const root = useRef<HTMLDivElement>(null);
  const arrived = useRef(false);
  const hint = useModelHint(session);
  const look = CRITTER_FACES[avatar];
  const shut = activity === 'idle' || activity === 'gone';

  useGSAP(() => {
    const find = gsap.utils.selector(root);
    const pose = POSE[activity];
    const to = { y: pose.y * unit, rotation: pose.turn };
    const still = shouldReduceMotion();
    if (still) {
      gsap.set(find('[data-part=pose]'), to);
      gsap.set(find('[data-part=lid]'), { scaleY: pose.lid });
      gsap.set(find('[data-part=arm]'), { y: pose.paw ? 0 : 60 * unit });
      gsap.set(find('[data-part=lids]'), { opacity: shut ? 1 : 0 });
      return;
    }
    if (!arrived.current) {
      arrived.current = true;
      gsap.set(find('[data-part=pose]'), { y: HEIGHT * unit });
      gsap.set(find('[data-part=lid]'), { scaleY: 0.1 });
      gsap.set(find('[data-part=arm]'), { y: 60 * unit });
      gsap.to(find('[data-part=pose]'), { ...to, duration: 0.75, delay: 0.12 + seat * 0.09, ease: 'back.out(1.9)' });
      gsap.to(find('[data-part=lid]'), { scaleY: pose.lid, duration: 0.45, delay: 0.5 + seat * 0.09, ease: 'back.out(1.6)' });
    } else {
      const rising = pose.y <= 0;
      gsap.to(find('[data-part=pose]'), { ...to, duration: rising ? 0.6 : 0.95, ease: rising ? 'back.out(2.4)' : 'power2.inOut', overwrite: 'auto' });
      gsap.to(find('[data-part=lid]'), { scaleY: pose.lid, duration: 0.4, ease: rising ? 'back.out(1.6)' : 'power2.in', overwrite: 'auto' });
    }
    gsap.to(find('[data-part=arm]'), { y: pose.paw ? 0 : 60 * unit, duration: 0.5, delay: pose.paw ? 0.15 : 0, ease: pose.paw ? 'back.out(2)' : 'power2.in', overwrite: 'auto' });
    gsap.to(find('[data-part=lids]'), { opacity: shut ? 1 : 0, duration: 0.12, delay: shut ? 0.55 : 0 });
  }, { scope: root, dependencies: [activity, unit] });

  // Life between the states: nothing here repeats on a beat.
  useGSAP((_, contextSafe) => {
    if (shouldReduceMotion() || !contextSafe) return;
    const find = gsap.utils.selector(root);
    const busy = find('[data-part=busy]');
    const after = (seconds: number, run: () => void) => gsap.delayedCall(seconds, contextSafe(run));
    const { random } = gsap.utils;
    gsap.to(busy, { x: 0, y: 0, rotation: 0, scaleY: 1, duration: 0.3 });

    if (!shut && activity !== 'error') {
      const blink = () => {
        gsap.timeline().set(find('[data-part=lids]'), { opacity: 1 }).set(find('[data-part=lids]'), { opacity: 0 }, 0.11);
        after(random(1.8, 6), blink);
      };
      after(random(1.2, 4), blink);
    }
    if (activity === 'working') {
      const paws = find('[data-part=paw]');
      const type = () => {
        const keys = Math.round(random(5, 16));
        const line = gsap.timeline({ onComplete: contextSafe(() => {
          // A pause to read, sometimes with a glance at the neighbour.
          gsap.to(busy, { rotation: random(-7, 7), x: random(-2.4, 2.4) * unit, duration: 0.35, ease: 'power3.out' });
          after(random(0.5, 2.4), type);
        }) });
        line.to(busy, { rotation: 0, x: 0, duration: 0.2 }, 0);
        for (let key = 0; key < keys; key += 1) {
          const at = 0.12 + key * 0.115;
          line.to(paws[key % 2]!, { y: -2.6 * unit, duration: 0.05, yoyo: true, repeat: 1 }, at);
          line.to(busy, { y: (key % 2 ? 1.1 : 0.2) * unit, duration: 0.09 }, at);
        }
      };
      after(random(0.6, 1.4), type);
    } else if (activity === 'approval') {
      const wave = () => {
        gsap.timeline()
          .to(find('[data-part=wave]'), { rotation: 15, duration: 0.16, yoyo: true, repeat: 5, ease: 'sine.inOut' })
          .to(find('[data-part=wave]'), { rotation: 0, duration: 0.2 });
        gsap.to(busy, { y: -2.5 * unit, duration: 0.16, yoyo: true, repeat: 3, ease: 'sine.inOut' });
        after(random(2.2, 4.5), wave);
      };
      after(0.6, wave);
    } else if (activity === 'idle') {
      const breathe = () => {
        gsap.to(busy, { scaleY: 1.035, y: -0.8 * unit, duration: 1.5, yoyo: true, repeat: 1, ease: 'sine.inOut', onComplete: () => { after(random(0.2, 0.9), breathe); } });
      };
      after(random(0.8, 2), breathe);
    }
  }, { scope: root, dependencies: [activity, unit], revertOnUpdate: true });

  useGSAP(() => {
    if (!cheering || shouldReduceMotion()) return;
    const find = gsap.utils.selector(root);
    gsap.timeline({ delay: 0.25 + seat * 0.11 })
      .set(find('[data-part=lids]'), { opacity: 0 })
      .to(find('[data-part=cheer]'), { y: -17 * unit, scaleY: 1.06, duration: 0.24, ease: 'power2.out' })
      .to(find('[data-part=cheer]'), { y: 0, scaleY: 1, duration: 0.5, ease: 'bounce.out' })
      .set(find('[data-part=lids]'), { opacity: shut ? 1 : 0 }, '+=0.5');
  }, { scope: root, dependencies: [cheering] });

  const box = (x: number, y: number, w: number, h: number) => ({ left: x * unit, top: y * unit, width: w * unit, height: h * unit });
  return (
    <div
      ref={root}
      aria-hidden
      data-avatar={avatar}
      data-activity={activity}
      className={cn('team-critter relative shrink-0 select-none', activity === 'gone' && 'opacity-55', className)}
      style={{ width: CRITTER_WIDTH * unit, height: HEIGHT * unit }}
    >
      <div data-part="arm" className="absolute" style={box(58, 14, 20, 64)}>
        <svg data-part="wave" viewBox="0 0 20 64" className="h-full w-full overflow-visible" style={{ transformOrigin: '30% 95%' }}>
          <path d="M5 64 Q9 44 12.5 24" stroke={look.fur} strokeWidth="9" strokeLinecap="round" fill="none" />
          <ellipse cx="13.2" cy="18" rx="7.4" ry="7.8" fill={look.fur} stroke="#000" strokeOpacity=".16" strokeWidth=".7" />
          <ellipse cx="13.4" cy="20.4" rx="3.1" ry="2.5" fill="#FFB9B0" />
          <circle cx="9.2" cy="16.2" r="1.35" fill="#FFB9B0" />
          <circle cx="13.2" cy="14.4" r="1.45" fill="#FFB9B0" />
          <circle cx="17.2" cy="16" r="1.35" fill="#FFB9B0" />
        </svg>
      </div>
      <div data-part="pose" className="absolute" style={{ ...box(10, 6, 64, 64), transformOrigin: '50% 100%' }}>
        <div data-part="lean" className="h-full w-full" style={{ transformOrigin: '50% 100%' }}>
          <div data-part="cheer" className="h-full w-full" style={{ transformOrigin: '50% 100%' }}>
            <svg data-part="busy" viewBox="0 0 64 64" className="team-critter-head h-full w-full overflow-visible" style={{ transformOrigin: '50% 100%' }}>
              {/* Shoulders, so that nobody is only a head when they jump. */}
              <path d="M14 96 Q14 50 32 50 Q50 50 50 96 Z" fill={look.fur} />
              {LEAD_ART[avatar].art}
              {crowned && <path d="M23.5 18.5 22 7.5l5.8 4.6L32 5l4.2 7.1L42 7.5l-1.5 11q-8.5 2.6-17 0Z" fill="#FFC93C" stroke="#B9770E" strokeWidth="1.3" strokeLinejoin="round" />}
              <g data-part="lids" opacity={0}>
                {look.eyes.map(([x, y], at) => (
                  <g key={x}>
                    <ellipse cx={x} cy={y} rx={look.cover[0]} ry={look.cover[1]} fill={look.lids[at]} />
                    <path d={`M${x - 3} ${y + 0.6}q3 2.6 6 0`} stroke={look.line} strokeWidth="1.8" strokeLinecap="round" fill="none" />
                  </g>
                ))}
              </g>
              {activity === 'error' && look.eyes.map(([x, y], at) => (
                <g key={x}>
                  <ellipse cx={x} cy={y} rx={look.cover[0]} ry={look.cover[1]} fill={look.lids[at]} />
                  <path d={`M${x - 2.3} ${y - 2.3}l4.6 4.6m0 -4.6l-4.6 4.6`} stroke={look.line} strokeWidth="1.9" strokeLinecap="round" />
                </g>
              ))}
            </svg>
          </div>
        </div>
      </div>
      <div data-part="lid" className="team-critter-lid absolute flex items-center justify-center" style={{ ...box(21, 47, 42, 25), borderRadius: 4 * unit, transformOrigin: '50% 100%' }}>
        {hint && <ModelIcon model={hint} size={Math.round(14.5 * unit)} disableContrastBg />}
      </div>
      <div className="team-critter-base absolute" style={{ ...box(17, 71, 50, 3), borderRadius: 1.5 * unit }} />
      {[13, 62].map((x) => (
        <div key={x} data-part="paw" className="absolute rounded-full" style={{ ...box(x, 67.5, 9.5, 6.5), background: look.fur, boxShadow: 'inset 0 0 0 0.5px rgb(0 0 0 / .18)' }} />
      ))}
    </div>
  );
}
