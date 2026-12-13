import { invoke } from '@tauri-apps/api/core';
import type { CodexModelOption, LeadOverview, LeadSettings, LeadStartResult } from '@/types/lead';

export const getLeadOverview = () => invoke<LeadOverview>('lead_overview');

/** Empty when Codex has no model list cached yet. */
export const listCodexModels = () => invoke<CodexModelOption[]>('lead_codex_models');

/** Resolves to the new lead's id. */
export const createLead = (avatar: string, name?: string | null) =>
  invoke<string>('lead_create', { avatar, name: name ?? null });

export const updateLead = (leadId: string, change: { name?: string; avatar?: string }) =>
  invoke<void>('lead_update', { leadId, name: change.name ?? null, avatar: change.avatar ?? null });

export const removeLead = (leadId: string) => invoke<void>('lead_remove', { leadId });

export const startLead = (leadId: string, prompt?: string | null) =>
  invoke<LeadStartResult>('lead_start', { leadId, prompt: prompt?.trim() || null });

export const saveLeadSettings = (leadId: string, settings: LeadSettings) =>
  invoke<{ notified: boolean }>('lead_save_settings', { leadId, settings });

export const answerLeadAsk = (id: string, text: string) =>
  invoke<void>('lead_answer_ask', { id, text });

export const dismissLeadAsk = (id: string) => invoke<void>('lead_dismiss_ask', { id });
