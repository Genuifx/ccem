import type { SharedMemoryRef as MemoryRef } from '@/lib/tauri-ipc';

export const memoryKinds = ['project', 'preference', 'experience', 'task'] as const;
export type MemoryKind = typeof memoryKinds[number];
export type SharedMemory = MemoryRef & {
  kind: MemoryKind;
  text: string;
  enabled: boolean;
  updatedAt: number;
};

export type MemoryChange =
  | { action: 'add'; kind: MemoryKind; text: string }
  | { action: 'edit'; item: MemoryRef; text: string; enabled: boolean }
  | { action: 'delete'; item: MemoryRef };

export function reference({ id, revision }: SharedMemory): MemoryRef {
  return { id, revision };
}

// Prefer explicit terms and adjacent Han characters over single-character matches.
// The backend already limits scope. Equal scores retain most-recent-first order.
function terms(text: string): Set<string> {
  const parts = text.toLowerCase().match(/[\p{Script=Han}]+|[a-z0-9_]{2,}/gu) ?? [];
  const result = new Set<string>();
  for (const part of parts) {
    if (/^[a-z0-9_]/.test(part)) result.add(part);
    else for (let i = 1; i < part.length; i++) result.add(part.slice(i - 1, i + 1));
  }
  return result;
}

export function recall(memories: SharedMemory[], prompt: string): SharedMemory[] {
  if (prompt.trimStart().startsWith('/')) return [];
  const query = terms(prompt.slice(0, 4000));
  return memories.filter(m => m.enabled).map(m => {
    let score = 0;
    for (const word of terms(m.text)) if (query.has(word)) score++;
    return { m, score };
  }).filter(({ m, score }) => m.kind !== 'experience' || score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6).map(({ m }) => m);
}
