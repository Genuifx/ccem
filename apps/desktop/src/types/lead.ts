/** Mirrors `apps/desktop/src-tauri/src/lead.rs` (camelCase serde). */

export type LeadProvider = 'agy' | 'claude' | 'codex';

export interface AgentChoice {
  provider: LeadProvider;
  model?: string | null;
  effort?: string | null;
  envName?: string | null;
}

export interface LeadSettings {
  lead: AgentChoice;
  /** The lead starts with the first and may pick another for a task. */
  implementers: AgentChoice[];
  /** Cross-review: every review round goes to each of them. */
  reviewers: AgentChoice[];
  /** Folders the lead focuses on (absolute paths); asks from sessions in them land on its row. */
  projects: string[];
}

/** A Codex model from the list Codex caches for the signed-in account. */
export interface CodexModelOption {
  id: string;
  name: string;
  efforts: string[];
  defaultEffort?: string | null;
}

/** The roles that may list several models. */
export type LeadWorkerRole = 'implementers' | 'reviewers';

export interface LeadSessionView {
  runtimeId: string;
  link: string;
  provider: LeadProvider;
  model: string | null;
  effort: string | null;
  envName: string;
  status: string;
  isActive: boolean;
  title: string | null;
  projectDir: string;
  updatedAt: string;
}

export type LeadAskStatus = 'open' | 'answered' | 'dismissed' | 'transferred';

export interface LeadAsk {
  id: string;
  /** The lead whose row shows it. */
  leadId: string;
  runtimeId: string;
  title: string;
  body: string;
  options: string[];
  createdAt: string;
  status: LeadAskStatus;
  answer?: string | null;
  closedAt?: string | null;
  source: LeadSessionView | null;
  fromLead: boolean;
}

export interface LeadView {
  id: string;
  /** Empty: called after its avatar. */
  name: string;
  avatar: string;
  notebookDir: string;
  settings: LeadSettings;
  lead: LeadSessionView | null;
  /** Open asks on this lead's row, newest first. */
  asks: LeadAsk[];
}

export interface LeadOverview {
  /** In the order the user added them; never empty. */
  leads: LeadView[];
}

export interface LeadStartResult {
  runtimeId: string;
  link: string;
  handedOver: number;
  warning?: string | null;
}

export const LEAD_CHANGED_EVENT = 'lead-changed';
