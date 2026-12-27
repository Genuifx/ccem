/** The tray panel's messages, both ways. Mirrors tray_panel.rs. */

export interface TrayAsk {
  id: string;
  title: string;
  body: string;
  options: string[];
  runtimeId: string;
}

export interface TrayLead {
  id: string;
  name: string;
  avatar: string;
  running: boolean;
  asks: TrayAsk[];
}

export type TraySessionState = 'needsYou' | 'running' | 'starting' | 'waiting' | 'interrupted' | 'failed' | 'ended';

export interface TraySession {
  id: string;
  title: string;
  project: string;
  state: TraySessionState;
  need: string | null;
  updatedAt: number;
}

export interface TrayProject {
  path: string;
  name: string;
}

export interface TraySnapshot {
  theme: string;
  english: boolean;
  leads: TrayLead[];
  sessions: TraySession[];
  projects: TrayProject[];
}

export interface TrayBucket {
  label: string;
  cost: number;
  tokens: number;
}

export interface TrayUsage {
  cost: number;
  tokens: number;
  monthCost: number;
  /** Some tokens have no known price, so the real cost is higher. */
  incomplete: boolean;
  hours: TrayBucket[];
  days: TrayBucket[];
}

/** One message carries any subset of these. */
export interface TrayMessage {
  snapshot?: TraySnapshot;
  usage?: TrayUsage;
  result?: { token: string; error: string | null };
}

export type TrayAction =
  | { type: 'opened' | 'close' }
  | { type: 'openSession' | 'openTab'; id: string }
  | { type: 'sendLead' | 'startSession' | 'answerAsk'; id: string; text: string; token: string };

export type TrayTarget = { kind: 'lead'; id: string } | { kind: 'project'; id: string };

/** The remembered target, or the first lead once it no longer exists. */
export function resolveTarget(saved: TrayTarget | null, snapshot: TraySnapshot): TrayTarget | null {
  if (saved?.kind === 'lead' && snapshot.leads.some((lead) => lead.id === saved.id)) return saved;
  if (saved?.kind === 'project' && snapshot.projects.some((project) => project.path === saved.id)) return saved;
  if (snapshot.leads[0]) return { kind: 'lead', id: snapshot.leads[0].id };
  if (snapshot.projects[0]) return { kind: 'project', id: snapshot.projects[0].path };
  return null;
}

/** The row the arrow keys land on; above the first one is the text field. */
export function moveSelection(ids: string[], current: string | null, step: 1 | -1): string | null {
  const index = current === null ? -1 : ids.indexOf(current);
  if (index < 0) return step > 0 ? ids[0] ?? null : null;
  const next = index + step;
  return next < 0 ? null : ids[Math.min(next, ids.length - 1)];
}

/** The translation key and count for how long ago something happened. */
export function age(updatedAt: number, now: number): [key: string, count: number] {
  const minutes = Math.floor(Math.max(0, now - updatedAt) / 60_000);
  if (minutes < 1) return ['now', 0];
  if (minutes < 60) return ['minutes', minutes];
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? ['hours', hours] : ['days', Math.floor(hours / 24)];
}
