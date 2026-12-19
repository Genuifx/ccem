import { useEffect, useMemo, useRef, useState } from 'react';
import type { ConversationMessageData } from '@/features/conversations/types';
import type { NativeSessionSummary, SessionEventRecord } from '@/lib/tauri-ipc';
import type { WorkspaceTodos } from './workspaceTodos';
import {
  buildNextStepsContext, completedUserTurn, nextStepsAnchorKey,
  type WorkspaceSuggestions, type WorkspaceNextSteps,
} from './workspaceNextSteps';

interface Options {
  session: NativeSessionSummary;
  events: SessionEventRecord[];
  messages: ConversationMessageData[];
  todos: WorkspaceTodos | null;
  awaiting: boolean;
  visible: boolean;
  blocked: boolean;
  hasDraft: boolean;
  enabled: boolean;
  suggest: (request: { runtimeId: string; context: string }) => Promise<WorkspaceSuggestions>;
}

export function useWorkspaceNextSteps({
  session, events, messages, todos, awaiting, visible, blocked, hasDraft, enabled, suggest,
}: Options) {
  const runtimeId = session.runtime_id;
  const [nextSteps, setNextSteps] = useState<WorkspaceNextSteps | null>(null);
  const anchor = useMemo(() => nextStepsAnchorKey(messages), [messages]);
  const turn = useMemo(() => awaiting || !enabled ? null : completedUserTurn(events), [awaiting, enabled, events]);
  const latest = useRef({ messages, todos, hasDraft });
  latest.current = { messages, todos, hasDraft };
  // Only arm on a live run. Opening a historical transcript or replaying
  // an idle snapshot must never spend tokens. A hidden run can wait for open.
  const pending = useRef<string | null>(null);
  const lastIdle = useRef<string | null>(null);
  const turnKey = turn === null ? null : `${runtimeId}:${turn}`;
  const eligible = enabled && !session.report_to && !awaiting && !blocked
    && (session.status === 'ready' || session.status === 'idle')
    && !session.lifecycle?.queue_count && !session.lifecycle?.delivery_uncertain_count;

  // Changing panes can hide the result, but should not throw away a paid
  // request. Only a different turn, transcript or unmount invalidates it.
  const inFlight = useRef<string | null>(null);
  useEffect(() => () => {
    inFlight.current = null;
  }, [turnKey, anchor]);

  useEffect(() => {
    if (awaiting) {
      pending.current = enabled && !session.report_to ? runtimeId : null;
      return;
    }
    if (pending.current !== runtimeId) {
      lastIdle.current = turnKey;
      return;
    }
    if (!visible || !eligible || hasDraft || !turnKey || !anchor || lastIdle.current === turnKey) return;
    const timer = window.setTimeout(() => {
      const built = buildNextStepsContext(latest.current.messages, latest.current.todos);
      if (!built || built.anchorKey !== anchor) return;
      pending.current = null;
      lastIdle.current = turnKey;
      inFlight.current = turnKey;
      void suggest({ runtimeId, context: built.context }).then((result) => {
        if (inFlight.current !== turnKey) return;
        setNextSteps({
          anchorKey: anchor,
          composerPrompt: latest.current.hasDraft ? null : result.composerPrompt,
          suggestions: result.suggestions,
        });
      }).catch(() => { /* Optional suggestion. Never retry or switch provider. */ });
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [anchor, awaiting, eligible, enabled, hasDraft, runtimeId, session.report_to, suggest, turnKey, visible]);

  return eligible && visible && turn !== null && nextSteps?.anchorKey === anchor ? nextSteps : null;
}
