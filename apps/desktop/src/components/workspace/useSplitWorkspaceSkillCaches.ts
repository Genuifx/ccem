import { useEffect, useMemo, useRef, useState } from 'react';
import type { WorkspaceLiveSessionsByRuntimeId } from '@/components/workspace/workspaceLiveSessions';
import type { NativeProvider, WorkspaceCommand } from '@/lib/tauri-ipc';
import type { InstalledSkill } from '@/store';

export interface WorkspaceSkillContext {
  workingDir: string | null;
  provider: NativeProvider;
  codexIsolated: boolean | null;
}

export const EMPTY_WORKSPACE_COMMANDS: WorkspaceCommand[] = [];
export const EMPTY_INSTALLED_SKILLS: InstalledSkill[] = [];

export function resolvePaneInstalledSkills(
  isSplitPane: boolean,
  skillsByContextKey: Record<string, InstalledSkill[]>,
  entrySkillsContextKey: string,
  activeSkillsContextKey: string,
  workspaceInstalledSkills: InstalledSkill[],
): InstalledSkill[] {
  return (isSplitPane ? skillsByContextKey[entrySkillsContextKey] : undefined)
    ?? (entrySkillsContextKey === activeSkillsContextKey
      ? workspaceInstalledSkills
      : EMPTY_INSTALLED_SKILLS);
}

export function toSkillsContextKey(context: WorkspaceSkillContext): string {
  return `${context.provider}:${context.codexIsolated ? '1' : '0'}:${context.workingDir ?? ''}`;
}

export function areSerializedListsEqual<T>(
  left: readonly T[] | undefined,
  right: readonly T[],
): boolean {
  if (left === right) return true;
  if (!left || left.length !== right.length) return false;
  if (left.length === 0) return true;
  return JSON.stringify(left) === JSON.stringify(right);
}

interface UseSplitWorkspaceSkillCachesParams {
  isSplitView: boolean;
  splitRuntimeIds: string[];
  liveSessionsByRuntimeId: WorkspaceLiveSessionsByRuntimeId;
  activeContext: WorkspaceSkillContext;
  activeInstalledSkills: InstalledSkill[];
  activeCommands: WorkspaceCommand[];
  installedSkills: InstalledSkill[];
  fetchSkills: (context: WorkspaceSkillContext) => Promise<InstalledSkill[]>;
  fetchCommands: (context: WorkspaceSkillContext) => Promise<WorkspaceCommand[]>;
}

/**
 * Keeps per-pane skills and commands structurally stable across split-view
 * focus transitions without disturbing single-pane reload semantics.
 */
export function useSplitWorkspaceSkillCaches({
  isSplitView,
  splitRuntimeIds,
  liveSessionsByRuntimeId,
  activeContext,
  activeInstalledSkills,
  activeCommands,
  installedSkills,
  fetchSkills,
  fetchCommands,
}: UseSplitWorkspaceSkillCachesParams) {
  const [skillsByContextKey, setSkillsByContextKey] = useState<Record<string, InstalledSkill[]>>({});
  const skillsByContextKeyRef = useRef<Record<string, InstalledSkill[]>>({});
  skillsByContextKeyRef.current = skillsByContextKey;

  const [commandsByContextKey, setCommandsByContextKey] = useState<Record<string, WorkspaceCommand[]>>({});
  const commandsByContextKeyRef = useRef<Record<string, WorkspaceCommand[]>>({});
  commandsByContextKeyRef.current = commandsByContextKey;

  const activeKey = toSkillsContextKey(activeContext);
  const prevSkillsSyncRef = useRef<{ key: string; list: InstalledSkill[] }>({
    key: activeKey,
    list: activeInstalledSkills,
  });
  const prevCommandsSyncRef = useRef<{ key: string; list: WorkspaceCommand[] }>({
    key: activeKey,
    list: activeCommands,
  });

  useEffect(() => {
    const prev = prevSkillsSyncRef.current;
    const settledSameContext = prev.key === activeKey && prev.list !== activeInstalledSkills;
    prevSkillsSyncRef.current = { key: activeKey, list: activeInstalledSkills };
    if (!settledSameContext) {
      return;
    }
    setSkillsByContextKey((previous) => (
      areSerializedListsEqual(previous[activeKey], activeInstalledSkills)
        ? previous
        : { ...previous, [activeKey]: activeInstalledSkills }
    ));
  }, [activeInstalledSkills, activeKey]);

  useEffect(() => {
    const prev = prevCommandsSyncRef.current;
    const settledSameContext = prev.key === activeKey && prev.list !== activeCommands;
    prevCommandsSyncRef.current = { key: activeKey, list: activeCommands };
    if (!settledSameContext) {
      return;
    }
    setCommandsByContextKey((previous) => (
      areSerializedListsEqual(previous[activeKey], activeCommands)
        ? previous
        : { ...previous, [activeKey]: activeCommands }
    ));
  }, [activeCommands, activeKey]);

  const splitContexts = useMemo<WorkspaceSkillContext[]>(() => {
    if (!isSplitView) {
      return [];
    }
    const byKey = new Map<string, WorkspaceSkillContext>();
    for (const runtimeId of splitRuntimeIds) {
      const entry = liveSessionsByRuntimeId[runtimeId];
      if (!entry) continue;
      const ctx: WorkspaceSkillContext = {
        workingDir: entry.session.project_dir || null,
        provider: entry.session.provider,
        codexIsolated: entry.session.provider === 'codex'
          ? entry.session.codex_isolated ?? false
          : null,
      };
      const key = toSkillsContextKey(ctx);
      if (!byKey.has(key)) {
        byKey.set(key, ctx);
      }
    }
    return Array.from(byKey.values());
  }, [isSplitView, liveSessionsByRuntimeId, splitRuntimeIds]);

  const splitContextsKey = useMemo(
    () => splitContexts.map(toSkillsContextKey).sort().join('\n'),
    [splitContexts],
  );
  const splitContextsRef = useRef(splitContexts);
  splitContextsRef.current = splitContexts;
  const prevInstalledForSkillsRef = useRef(installedSkills);
  const prevInstalledForCommandsRef = useRef(installedSkills);
  const freshSkillKeysRef = useRef<Set<string>>(new Set());
  const freshCommandKeysRef = useRef<Set<string>>(new Set());
  const skillsRevisionRef = useRef(0);
  const commandsRevisionRef = useRef(0);

  useEffect(() => {
    const installedChanged = prevInstalledForSkillsRef.current !== installedSkills;
    prevInstalledForSkillsRef.current = installedSkills;
    if (installedChanged) {
      skillsRevisionRef.current += 1;
      freshSkillKeysRef.current.clear();
    }
    if (!isSplitView) {
      if (installedChanged && Object.keys(skillsByContextKeyRef.current).length > 0) {
        skillsByContextKeyRef.current = {};
        setSkillsByContextKey({});
      }
      return;
    }
    const visibleKeys = new Set(splitContextsRef.current.map(toSkillsContextKey));
    if (installedChanged) {
      setSkillsByContextKey((previous) => {
        const next: Record<string, InstalledSkill[]> = {};
        let pruned = false;
        for (const [key, value] of Object.entries(previous)) {
          if (visibleKeys.has(key)) {
            next[key] = value;
          } else {
            pruned = true;
          }
        }
        if (pruned) {
          skillsByContextKeyRef.current = next;
          return next;
        }
        return previous;
      });
    }
    const missingOrStale = splitContextsRef.current.filter((ctx) => {
      const key = toSkillsContextKey(ctx);
      return installedChanged
        || !freshSkillKeysRef.current.has(key)
        || !(key in skillsByContextKeyRef.current);
    });
    if (missingOrStale.length === 0) {
      return;
    }

    const requestRevision = skillsRevisionRef.current;
    let cancelled = false;
    void Promise.all(
      missingOrStale.map(async (ctx) => {
        const key = toSkillsContextKey(ctx);
        try {
          const skills = await fetchSkills({
            workingDir: ctx.workingDir,
            provider: ctx.provider,
            codexIsolated: ctx.codexIsolated,
          });
          return [key, skills] as const;
        } catch {
          return [key, [] as InstalledSkill[]] as const;
        }
      }),
    ).then((results) => {
      if (cancelled || skillsRevisionRef.current !== requestRevision) return;
      for (const [key] of results) {
        freshSkillKeysRef.current.add(key);
      }
      setSkillsByContextKey((previous) => {
        let next = previous;
        for (const [key, skills] of results) {
          if (!areSerializedListsEqual(previous[key], skills)) {
            if (next === previous) next = { ...previous };
            next[key] = skills;
          }
        }
        return next;
      });
    });

    return () => {
      cancelled = true;
    };
  }, [fetchSkills, installedSkills, isSplitView, splitContextsKey]);

  useEffect(() => {
    const installedChanged = prevInstalledForCommandsRef.current !== installedSkills;
    prevInstalledForCommandsRef.current = installedSkills;
    if (installedChanged) {
      commandsRevisionRef.current += 1;
      freshCommandKeysRef.current.clear();
    }
    if (!isSplitView) {
      if (installedChanged && Object.keys(commandsByContextKeyRef.current).length > 0) {
        commandsByContextKeyRef.current = {};
        setCommandsByContextKey({});
      }
      return;
    }
    const visibleKeys = new Set(splitContextsRef.current.map(toSkillsContextKey));
    if (installedChanged) {
      setCommandsByContextKey((previous) => {
        const next: Record<string, WorkspaceCommand[]> = {};
        let pruned = false;
        for (const [key, value] of Object.entries(previous)) {
          if (visibleKeys.has(key)) {
            next[key] = value;
          } else {
            pruned = true;
          }
        }
        if (pruned) {
          commandsByContextKeyRef.current = next;
          return next;
        }
        return previous;
      });
    }
    const missingOrStale = splitContextsRef.current.filter((ctx) => {
      const key = toSkillsContextKey(ctx);
      return installedChanged
        || !freshCommandKeysRef.current.has(key)
        || !(key in commandsByContextKeyRef.current);
    });
    if (missingOrStale.length === 0) {
      return;
    }

    const requestRevision = commandsRevisionRef.current;
    let cancelled = false;
    void Promise.all(
      missingOrStale.map(async (ctx) => {
        const key = toSkillsContextKey(ctx);
        try {
          const commands = await fetchCommands({
            workingDir: ctx.workingDir,
            provider: ctx.provider,
            codexIsolated: ctx.codexIsolated,
          });
          return [key, commands] as const;
        } catch {
          return [key, [] as WorkspaceCommand[]] as const;
        }
      }),
    ).then((results) => {
      if (cancelled || commandsRevisionRef.current !== requestRevision) return;
      for (const [key] of results) {
        freshCommandKeysRef.current.add(key);
      }
      setCommandsByContextKey((previous) => {
        let next = previous;
        for (const [key, commands] of results) {
          if (!areSerializedListsEqual(previous[key], commands)) {
            if (next === previous) next = { ...previous };
            next[key] = commands;
          }
        }
        return next;
      });
    });

    return () => {
      cancelled = true;
    };
  }, [fetchCommands, installedSkills, isSplitView, splitContextsKey]);

  return {
    skillsByContextKey,
    commandsByContextKey,
  };
}
