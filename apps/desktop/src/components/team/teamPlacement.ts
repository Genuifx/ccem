import type { ConversationMessageData } from '@/features/conversations/types';
import type { ToolDigestEntry } from '@/components/workspace/WorkspaceMessageBubble';
import type { WorkspaceTranscriptItem } from '@/components/workspace/WorkspaceTranscriptList';
import type { TeamView } from '@/types/team';
import { isTeamOpen } from './teamModel';

/** A team the open session leads, and when it was formed. */
export interface TeamMark {
  id: string;
  createdAt: string;
}

/**
 * What runs, and the latest team even once it ended, stays below the last message.
 * Earlier teams go back to where they were formed, so finished cards never pile up there.
 * Takes the teams newest first; `tail` reads oldest first, like the conversation.
 */
export function splitTeams<T extends Pick<TeamView, 'status'>>(teams: readonly T[]): { tail: T[]; placed: T[] } {
  const atTail = (team: T, index: number) => index === 0 || isTeamOpen(team);
  return {
    tail: teams.filter(atTail).reverse(),
    placed: teams.filter((team, index) => !atTail(team, index)),
  };
}

const FORMS_TEAM = /\b(team\s+create|swarm\s+start)\b/;

/** A long run re-reads its transcript on every update: each command is looked at once. */
const formsTeam = new WeakMap<object, boolean>();
function mayForm(input: unknown): boolean {
  if (typeof input !== 'object' || input === null) return FORMS_TEAM.test(String(input ?? ''));
  const known = formsTeam.get(input);
  if (known !== undefined) return known;
  const forms = FORMS_TEAM.test(JSON.stringify(input));
  formsTeam.set(input, forms);
  return forms;
}

/** The command that formed the team answered with its id. */
const formed = (entries: ToolDigestEntry[], id: string) => entries.some(({ block }) => block
  && mayForm(block.input)
  && JSON.stringify(block._result ?? '').includes(id));

const messageTime = (message: ConversationMessageData) => {
  const time = typeof message.timestamp === 'number' ? message.timestamp : NaN;
  return Number.isFinite(time) ? time : null;
};

function itemTime(item: WorkspaceTranscriptItem): number | null {
  if (item.type === 'message') return messageTime(item.message);
  return item.type === 'turn-metrics' ? item.timestamp ?? null : null;
}

/** Where the team belongs: an index to insert before, or null while that part is not loaded. */
function placeOf(items: WorkspaceTranscriptItem[], mark: TeamMark): number | null {
  const digest = items.findIndex((item) => item.type === 'tool-digest' && formed(item.entries, mark.id));
  if (digest >= 0) return digest + 1;
  const born = Date.parse(mark.createdAt);
  const timed = items.flatMap((item, index) => {
    const time = itemTime(item);
    return time === null ? [] : [{ time, index }];
  });
  if (!Number.isFinite(born) || timed.length === 0 || timed[0]!.time > born) return null;
  return timed.find(({ time }) => time > born)?.index ?? items.length;
}

/** Puts each of these teams where the conversation formed it. */
export function withTeams(items: WorkspaceTranscriptItem[], marks: readonly TeamMark[]): WorkspaceTranscriptItem[] {
  const places = marks
    .map((mark) => ({ mark, at: placeOf(items, mark) }))
    .filter((place): place is { mark: TeamMark; at: number } => place.at !== null)
    // Oldest first where two share a place.
    .sort((a, b) => a.at - b.at || a.mark.createdAt.localeCompare(b.mark.createdAt));
  if (places.length === 0) return items;
  const placed = [...items];
  places.forEach(({ mark, at }, shift) => {
    placed.splice(at + shift, 0, { type: 'team', role: 'assistant', key: `team-${mark.id}`, teamId: mark.id });
  });
  return placed;
}
