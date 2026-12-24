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
  /**
   * What the composer shows of teams. Handed over rather than imported: the
   * phone bundles the same composer without the desktop store behind these.
   */
  composer: {
    Dock: ComponentType<{ sessionKey: string; compact?: boolean }>;
    DraftPill: ComponentType<TeamDraftProps & { draft: TeamDraft }>;
    MenuRows: ComponentType<TeamDraftProps & { draft: TeamDraft | null; onPicked: () => void }>;
  };
}

/** Null where teams do not exist, such as the phone's composer. */
export const TeamsContext = createContext<TeamsContextValue | null>(null);
export const useTeamsContext = () => useContext(TeamsContext);
