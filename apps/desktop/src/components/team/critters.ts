import { LEAD_AVATARS, type LeadAvatarKey } from '@/components/lead/leadAvatars';

export interface CritterFace {
  /** Arms and paws. */
  fur: string;
  /** Eye centres on the 64-unit head. */
  eyes: [[number, number], [number, number]];
  /** Half size of what covers an open eye. */
  cover: [number, number];
  /** What covers each eye: the colour around it. */
  lids: [string, string];
  /** Closed eyes and crosses. */
  line: string;
}

const INK = '#2E2A28';
const face = (fur: string, x: [number, number], y: number, cover: [number, number], lid: string | [string, string], line = INK): CritterFace => ({
  fur,
  eyes: [[x[0], y], [x[1], y]],
  cover,
  lids: typeof lid === 'string' ? [lid, lid] : lid,
  line,
});

export const CRITTER_FACES: Record<LeadAvatarKey, CritterFace> = {
  owl: face('#8E6A4E', [24.4, 40.4], 35.2, [4.9, 4.9], '#F3E4CF'),
  fox: face('#EF7D3C', [24, 40], 34.5, [3.2, 3.8], '#EF7D3C'),
  panda: face('#2F3133', [23.7, 40.3], 35.1, [3.3, 3.3], '#2F3133', '#fff'),
  cat: face('#F4A253', [23.6, 40.4], 36.2, [4.6, 3.2], '#F4A253'),
  rabbit: face('#F3E9E7', [24.5, 39.5], 40, [3.4, 3.9], '#FBF7F6'),
  bear: face('#A0714D', [23, 41], 35, [3.4, 3.9], '#A0714D'),
  penguin: face('#33425A', [25, 39], 37, [3, 3.6], '#fff'),
  frog: face('#78C46A', [20.2, 44.2], 23, [6.6, 6.6], '#78C46A'),
  puppy: face('#F0D9BC', [24.5, 39.5], 35, [3.3, 3.8], ['#F7E6CF', '#C98E5C']),
  robot: face('#B5C3DB', [25.5, 38.5], 32, [3.5, 4.1], '#2C3650', '#73E6D8'),
};

/** Outlines that tell apart at a glance come first. */
const CAST: readonly LeadAvatarKey[] = ['fox', 'panda', 'frog', 'cat', 'penguin', 'rabbit', 'bear', 'puppy', 'robot', 'owl'];

const hash = (text: string) => {
  let value = 2166136261;
  for (let at = 0; at < text.length; at += 1) value = Math.imul(value ^ text.charCodeAt(at), 16777619);
  return value >>> 0;
};

/** One animal per seat, starting somewhere of the team's own: nobody looks alike until all ten are out. */
export const critterFor = (teamId: string, seat: number): LeadAvatarKey =>
  CAST[(hash(teamId) + seat) % LEAD_AVATARS.length]!;

/** The lead's own seat, so that no member of a usual team looks like it. */
export const LEAD_SEAT = LEAD_AVATARS.length - 1;
