import type { WorkspaceFileSuggestion } from '@/lib/tauri-ipc';

export interface FileTreeRow {
  entry: WorkspaceFileSuggestion;
  depth: number;
  /** Position among its siblings, for the staggered entrance. */
  order: number;
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Folders first, then names the way people count: sq-2 before sq-10. */
export function sortFileEntries(entries: WorkspaceFileSuggestion[]): WorkspaceFileSuggestion[] {
  return [...entries].sort((left, right) => (
    Number(right.is_dir) - Number(left.is_dir) || byName.compare(left.display_name, right.display_name)
  ));
}

export function flattenFileTree(
  children: ReadonlyMap<string, WorkspaceFileSuggestion[]>,
  expanded: ReadonlySet<string>,
): FileTreeRow[] {
  const rows: FileTreeRow[] = [];
  const visit = (directory: string, depth: number) => {
    children.get(directory)?.forEach((entry, order) => {
      rows.push({ entry, depth, order });
      if (entry.is_dir && expanded.has(entry.relative_path)) visit(entry.relative_path, depth + 1);
    });
  };
  visit('', 0);
  return rows;
}

/** "a/b/c" → ["a", "a/b", "a/b/c"] */
export function directoryChain(directory: string): string[] {
  if (!directory) return [];
  const parts = directory.split('/');
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'));
}

/** Splits "report.md" so the extension can step back; dotfiles stay whole. */
export function splitExtension(name: string): [string, string] {
  const index = name.lastIndexOf('.');
  return index > 0 ? [name.slice(0, index), name.slice(index)] : [name, ''];
}

/** Every folder that contains a changed file. */
export function changedDirectories(paths: Iterable<string>): Set<string> {
  const directories = new Set<string>();
  for (const path of paths) {
    const index = path.lastIndexOf('/');
    if (index > 0) directoryChain(path.slice(0, index)).forEach((directory) => directories.add(directory));
  }
  return directories;
}
