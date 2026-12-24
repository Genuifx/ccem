import { createContext, useContext, type ComponentType } from 'react';
import type { TeamView } from '@/types/team';
import type { TeamDraft } from './teamRequest';

interface TeamDraftProps {
  onDraftChange: (draft: TeamDraft | null) => void;
}

export interface TeamsContextValue {
  /** Newest first. */
  teams: TeamView[];
  onOpenSessionLink: (link: string) => void;
  /** The team in the conversation that formed it. */
  Flow: ComponentType<{ team: TeamView; onOpenSessionLink: (link: string) => void }>;
  /**
   * What the composer shows of teams. Like `Flow`, handed over rather than imported: the
   * phone bundles the same views without the desktop store behind these.
   */
  composer: {
    DraftPill: ComponentType<TeamDraftProps & { draft: TeamDraft }>;
    MenuRows: ComponentType<TeamDraftProps & { draft: TeamDraft | null; onPicked: () => void }>;
  };
}

/** Null where teams do not exist, such as the phone's composer. */
export const TeamsContext = createContext<TeamsContextValue | null>(null);
export const useTeamsContext = () => useContext(TeamsContext);
