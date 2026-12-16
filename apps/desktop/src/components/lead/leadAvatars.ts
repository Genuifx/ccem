/** The built-in cartoon set a lead's avatar comes from (art in LeadAvatar.tsx). */
export const LEAD_AVATARS = [
  'owl',
  'fox',
  'panda',
  'cat',
  'rabbit',
  'bear',
  'penguin',
  'frog',
  'puppy',
  'robot',
] as const;

export type LeadAvatarKey = (typeof LEAD_AVATARS)[number];

/** Mirrors DEFAULT_AVATAR in lead.rs: the first lead's avatar. */
export const DEFAULT_LEAD_AVATAR: LeadAvatarKey = 'owl';

export function isLeadAvatar(key: string): key is LeadAvatarKey {
  return (LEAD_AVATARS as readonly string[]).includes(key);
}

export function leadAvatarKey(key: string): LeadAvatarKey {
  return isLeadAvatar(key) ? key : DEFAULT_LEAD_AVATAR;
}

/** `fox` -> `lead.avatarFox`: the character's name, the default lead name. */
export function avatarNameKey(key: string): string {
  const avatar = leadAvatarKey(key);
  return `lead.avatar${avatar.charAt(0).toUpperCase()}${avatar.slice(1)}`;
}

/** A lead without a name of its own is called after its avatar. */
export function leadDisplayName(
  lead: { name: string; avatar: string },
  t: (key: string) => string,
): string {
  return lead.name.trim() || t(avatarNameKey(lead.avatar));
}

/** The name to store for what was typed: typing the avatar's own name back (or nothing) keeps it following the avatar. */
export function nameToStore(typed: string, avatar: string, t: (key: string) => string): string {
  const name = typed.trim().replace(/\s+/g, ' ');
  return name === t(avatarNameKey(avatar)) ? '' : name;
}

/** A new lead gets an avatar no other lead wears, while any is left. */
export function pickNewAvatar(used: readonly string[], random: () => number = Math.random): LeadAvatarKey {
  const free = LEAD_AVATARS.filter((avatar) => !used.includes(avatar));
  const pool = free.length > 0 ? free : LEAD_AVATARS;
  return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
}
