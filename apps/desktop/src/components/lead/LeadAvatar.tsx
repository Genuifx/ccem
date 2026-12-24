import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { leadAvatarKey, type LeadAvatarKey } from './leadAvatars';

// Original flat cartoon heads on a 64x64 grid, each on its own pastel disc.
const INK = '#2E2A28';
const BLUSH = '#FF8FA3';

function Eyes({ y, dx = 8, rx = 2.6, ry = 3.1 }: { y: number; dx?: number; rx?: number; ry?: number }) {
  return (
    <>
      <ellipse cx={32 - dx} cy={y} rx={rx} ry={ry} fill={INK} />
      <ellipse cx={32 + dx} cy={y} rx={rx} ry={ry} fill={INK} />
      <circle cx={32 - dx + 0.9} cy={y - 1.1} r={0.95} fill="#fff" />
      <circle cx={32 + dx + 0.9} cy={y - 1.1} r={0.95} fill="#fff" />
    </>
  );
}

function Blush({ y, dx = 14, opacity = 0.45 }: { y: number; dx?: number; opacity?: number }) {
  return (
    <>
      <ellipse cx={32 - dx} cy={y} rx={3.4} ry={2} fill={BLUSH} opacity={opacity} />
      <ellipse cx={32 + dx} cy={y} rx={3.4} ry={2} fill={BLUSH} opacity={opacity} />
    </>
  );
}

/** A little "w" mouth hanging under the nose. */
function Mouth({ y, color = INK }: { y: number; color?: string }) {
  return (
    <path
      d={`M32 ${y - 1.6}v1.6M29.4 ${y}q1.3 1.4 2.6 0q1.3 1.4 2.6 0`}
      stroke={color}
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  );
}

/** Also drawn without its disc where a team sits together. */
export const LEAD_ART: Record<LeadAvatarKey, { bg: string; art: ReactNode }> = {
  owl: {
    bg: '#EAE4FB',
    art: (
      <>
        <path d="M12 32 L14 11 L25 19 Z M52 32 L50 11 L39 19 Z" fill="#8E6A4E" strokeLinejoin="round" />
        <ellipse cx="32" cy="38" rx="22" ry="21" fill="#8E6A4E" />
        <ellipse cx="32" cy="56" rx="12" ry="8.5" fill="#B48E6C" />
        <path d="M27.5 53q1.5 1.6 3 0M33.5 56q1.5 1.6 3 0" stroke="#8E6A4E" strokeWidth={1.3} strokeLinecap="round" fill="none" />
        <circle cx="24" cy="35" r="9" fill="#F3E4CF" />
        <circle cx="40" cy="35" r="9" fill="#F3E4CF" />
        <circle cx="24.4" cy="35.4" r="4" fill={INK} />
        <circle cx="40.4" cy="35.4" r="4" fill={INK} />
        <circle cx="25.8" cy="34" r="1.3" fill="#fff" />
        <circle cx="41.8" cy="34" r="1.3" fill="#fff" />
        <path d="M29.6 41.2 L34.4 41.2 L32 45.6 Z" fill="#F2A33A" stroke="#F2A33A" strokeWidth={1} strokeLinejoin="round" />
      </>
    ),
  },
  fox: {
    bg: '#FFE6DA',
    art: (
      <>
        <path d="M12 33 L13 9 L27 20 Z M52 33 L51 9 L37 20 Z" fill="#EF7D3C" strokeLinejoin="round" />
        <path d="M15.5 27 L16 15 L23.5 20.5 Z M48.5 27 L48 15 L40.5 20.5 Z" fill="#FFD9C4" />
        <ellipse cx="32" cy="36" rx="22" ry="18" fill="#EF7D3C" />
        <path d="M10 38 C16 36 25 40 32 48 C39 40 48 36 54 38 C52 50 43 56 32 56 C21 56 12 50 10 38 Z" fill="#FFF7F0" />
        <Eyes y={34.5} rx={2.4} ry={3} />
        <ellipse cx="32" cy="47.4" rx="2.6" ry="1.9" fill={INK} />
        <Blush y={44} dx={14.5} />
      </>
    ),
  },
  panda: {
    bg: '#E3F4E5',
    art: (
      <>
        <circle cx="14" cy="18" r="7.5" fill="#2F3133" />
        <circle cx="50" cy="18" r="7.5" fill="#2F3133" />
        <ellipse cx="32" cy="37" rx="23" ry="20" fill="#fff" />
        <ellipse cx="23" cy="36" rx="6" ry="7.5" transform="rotate(-25 23 36)" fill="#2F3133" />
        <ellipse cx="41" cy="36" rx="6" ry="7.5" transform="rotate(25 41 36)" fill="#2F3133" />
        <circle cx="23.6" cy="35" r="2.6" fill="#fff" />
        <circle cx="40.4" cy="35" r="2.6" fill="#fff" />
        <circle cx="24" cy="35.4" r="1.5" fill={INK} />
        <circle cx="40" cy="35.4" r="1.5" fill={INK} />
        <ellipse cx="32" cy="43" rx="3" ry="2.1" fill="#2F3133" />
        <Mouth y={46.4} color="#2F3133" />
        <Blush y={45} dx={16} opacity={0.5} />
      </>
    ),
  },
  cat: {
    bg: '#FFEBD3',
    art: (
      <>
        <path d="M12 31 L14 9 L28 19 Z M52 31 L50 9 L36 19 Z" fill="#F4A253" strokeLinejoin="round" />
        <path d="M15.5 26 L16.5 14 L24.5 19.5 Z M48.5 26 L47.5 14 L39.5 19.5 Z" fill="#F9CDA6" />
        <ellipse cx="32" cy="37" rx="22" ry="19" fill="#F4A253" />
        <path d="M32 19.5v4.5M27.2 20.8l0.9 3.8M36.8 20.8l-0.9 3.8" stroke="#E07F2E" strokeWidth={2.2} strokeLinecap="round" />
        <path d="M20.6 37.2q3-3.6 6 0M37.4 37.2q3-3.6 6 0" stroke={INK} strokeWidth={1.9} strokeLinecap="round" fill="none" />
        <ellipse cx="28.6" cy="44.6" rx="4.6" ry="3.6" fill="#FFF4E6" />
        <ellipse cx="35.4" cy="44.6" rx="4.6" ry="3.6" fill="#FFF4E6" />
        <path d="M30.2 41.4h3.6l-1.8 2.2z" fill="#E86A72" stroke="#E86A72" strokeWidth={0.8} strokeLinejoin="round" />
        <path d="M13 42l6 1M13 46l6-0.6M51 42l-6 1M51 46l-6-0.6" stroke="#C9803F" strokeWidth={1} strokeLinecap="round" opacity={0.6} />
        <Blush y={42.6} dx={14.5} />
      </>
    ),
  },
  rabbit: {
    bg: '#FDE5EE',
    art: (
      <>
        <ellipse cx="23" cy="15" rx="5.6" ry="13" transform="rotate(-12 23 15)" fill="#FBF7F6" />
        <ellipse cx="41" cy="15" rx="5.6" ry="13" transform="rotate(12 41 15)" fill="#FBF7F6" />
        <ellipse cx="23" cy="15.5" rx="2.6" ry="9" transform="rotate(-12 23 15.5)" fill="#F7B6C8" />
        <ellipse cx="41" cy="15.5" rx="2.6" ry="9" transform="rotate(12 41 15.5)" fill="#F7B6C8" />
        <ellipse cx="32" cy="41" rx="20" ry="17" fill="#FBF7F6" />
        <Eyes y={40} dx={7.5} />
        <ellipse cx="32" cy="45.2" rx="2.1" ry="1.6" fill="#F08AA6" />
        <path d="M29.8 47.6q1.1 1.3 2.2 0q1.1 1.3 2.2 0" stroke={INK} strokeWidth={1.3} strokeLinecap="round" fill="none" />
        <Blush y={47} dx={13} opacity={0.55} />
      </>
    ),
  },
  bear: {
    bg: '#F6E7D7',
    art: (
      <>
        <circle cx="14.5" cy="20" r="7.5" fill="#A0714D" />
        <circle cx="49.5" cy="20" r="7.5" fill="#A0714D" />
        <circle cx="14.5" cy="20" r="4" fill="#D4A47C" />
        <circle cx="49.5" cy="20" r="4" fill="#D4A47C" />
        <ellipse cx="32" cy="38" rx="22" ry="19" fill="#A0714D" />
        <ellipse cx="32" cy="45" rx="9.5" ry="7.2" fill="#EBCDAE" />
        <Eyes y={35} dx={9} />
        <ellipse cx="32" cy="42.2" rx="3.2" ry="2.3" fill={INK} />
        <Mouth y={46.6} />
        <Blush y={43} dx={16} opacity={0.4} />
      </>
    ),
  },
  penguin: {
    bg: '#DCEEFB',
    art: (
      <>
        <ellipse cx="32" cy="40" rx="23" ry="23" fill="#33425A" />
        <path d="M32 30 C27 24 15 25 15 36 C15 46 23 54 32 54 C41 54 49 46 49 36 C49 25 37 24 32 30 Z" fill="#fff" />
        <Eyes y={37} dx={7} rx={2.3} ry={2.8} />
        <path d="M28.6 42 Q32 40.4 35.4 42 Q32 46 28.6 42 Z" fill="#F5A83A" />
        <Blush y={44} dx={12} />
      </>
    ),
  },
  frog: {
    bg: '#E7F6DB',
    art: (
      <>
        <circle cx="20" cy="23" r="9" fill="#78C46A" />
        <circle cx="44" cy="23" r="9" fill="#78C46A" />
        <ellipse cx="32" cy="40" rx="25" ry="17" fill="#78C46A" />
        <circle cx="20" cy="23" r="6" fill="#fff" />
        <circle cx="44" cy="23" r="6" fill="#fff" />
        <circle cx="20.8" cy="23.6" r="3.3" fill={INK} />
        <circle cx="44.8" cy="23.6" r="3.3" fill={INK} />
        <circle cx="21.8" cy="22.4" r="1.1" fill="#fff" />
        <circle cx="45.8" cy="22.4" r="1.1" fill="#fff" />
        <circle cx="29.5" cy="35.5" r="0.9" fill="#3F7A36" />
        <circle cx="34.5" cy="35.5" r="0.9" fill="#3F7A36" />
        <path d="M21 41 Q32 50 43 41" stroke="#2F5B2A" strokeWidth={1.8} strokeLinecap="round" fill="none" />
        <Blush y={42} dx={18} opacity={0.5} />
      </>
    ),
  },
  puppy: {
    bg: '#FFF0DC',
    art: (
      <>
        <ellipse cx="32" cy="37" rx="20" ry="19" fill="#F7E6CF" />
        <ellipse cx="38.5" cy="31" rx="7" ry="6.5" fill="#C98E5C" />
        <ellipse cx="13.5" cy="35" rx="6.5" ry="13" transform="rotate(14 13.5 35)" fill="#8B5E3C" />
        <ellipse cx="50.5" cy="35" rx="6.5" ry="13" transform="rotate(-14 50.5 35)" fill="#8B5E3C" />
        <ellipse cx="32" cy="46" rx="9" ry="6.5" fill="#FFF8EE" />
        <Eyes y={35} dx={7.5} />
        <ellipse cx="32" cy="42.6" rx="3.2" ry="2.4" fill={INK} />
        <Mouth y={47} />
        <path d="M30.2 48.6q1.8 3.6 3.6 0" fill="#F27D8C" />
        <Blush y={44} dx={12.5} />
      </>
    ),
  },
  robot: {
    bg: '#E2EBFF',
    art: (
      <>
        <path d="M32 16V9.5" stroke="#8796B0" strokeWidth={2.2} strokeLinecap="round" />
        <circle cx="32" cy="8.5" r="3" fill="#FF8A7A" />
        <rect x="22" y="51" width="20" height="16" rx="4" fill="#B5C3DB" />
        <rect x="7.5" y="29" width="6" height="13" rx="2.5" fill="#9AAAC4" />
        <rect x="50.5" y="29" width="6" height="13" rx="2.5" fill="#9AAAC4" />
        <rect x="12" y="16" width="40" height="36" rx="12" fill="#CCD7EA" />
        <rect x="17" y="23" width="30" height="21" rx="7" fill="#2C3650" />
        <ellipse cx="25.5" cy="32" rx="2.8" ry="3.4" fill="#73E6D8" />
        <ellipse cx="38.5" cy="32" rx="2.8" ry="3.4" fill="#73E6D8" />
        <path d="M28.5 38q3.5 2.6 7 0" stroke="#73E6D8" strokeWidth={1.6} strokeLinecap="round" fill="none" />
        <ellipse cx="19.5" cy="48" rx="2.6" ry="1.5" fill={BLUSH} opacity={0.6} />
        <ellipse cx="44.5" cy="48" rx="2.6" ry="1.5" fill={BLUSH} opacity={0.6} />
      </>
    ),
  },
};

interface LeadAvatarProps {
  avatar: string;
  className?: string;
  /** Read out instead of hidden, when the avatar alone names the lead. */
  label?: string;
}

/** A lead's cartoon avatar; unknown keys fall back to the default one. */
export function LeadAvatar({ avatar, className, label }: LeadAvatarProps) {
  const { bg, art } = LEAD_ART[leadAvatarKey(avatar)];
  const clipId = `lead-avatar-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg
      viewBox="0 0 64 64"
      className={cn('shrink-0 select-none', className)}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-avatar={leadAvatarKey(avatar)}
    >
      <defs>
        <clipPath id={clipId}>
          <circle cx="32" cy="32" r="32" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <rect width="64" height="64" fill={bg} />
        {art}
      </g>
    </svg>
  );
}
