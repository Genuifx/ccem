/** Mirrors MAX_PROJECTS in lead.rs. */
export const MAX_LEAD_PROJECTS = 20;
const MAX_OFFERED = 12;

/** Another lead, as far as the project list cares: who already looks after a folder. */
export interface ProjectFollower {
  id: string;
  name: string;
  avatar: string;
  projects: readonly string[];
}

/** `C:\work`, `C:/work` or `\\server\share`; elsewhere an absolute path starts with `/` and `\` is a name character. */
function isWindowsPath(path: string): boolean {
  return /^(?:[a-z]:[\\/]|\\\\)/i.test(path);
}

/** A folder as lead/settings.rs saves projects: trimmed, without a trailing slash; a drive root keeps its own. */
export function projectPath(path: string): string {
  const trimmed = path.trim();
  if (isWindowsPath(trimmed)) {
    const folder = trimmed.replace(/[\\/]+$/, '');
    return /^[a-z]:$/i.test(folder) ? trimmed.slice(0, 3) : folder;
  }
  return trimmed.length > 1 ? trimmed.replace(/\/+$/, '') || '/' : trimmed;
}

/** A folder as lead/settings.rs compares projects: Windows takes either slash and ignores case. */
export function projectKey(path: string): string {
  const folder = projectPath(path);
  return isWindowsPath(folder) ? folder.replace(/\//g, '\\').toLowerCase() : folder;
}

/** The folder's name (a favorite's own name if it has one, by `projectKey`) and its parent, home shown as `~`. */
export function projectLabel(path: string, favoriteNames: ReadonlyMap<string, string>): { name: string; parent: string } {
  const folder = projectPath(path);
  const windows = isWindowsPath(folder);
  const slash = Math.max(folder.lastIndexOf('/'), windows ? folder.lastIndexOf('\\') : -1);
  const name = favoriteNames.get(projectKey(folder))?.trim() || folder.slice(slash + 1) || folder;
  if (windows) {
    const parent = folder.slice(0, slash).replace(/^[a-z]:[\\/]Users[\\/][^\\/]+/i, '~');
    return { name, parent: /^[a-z]:$/i.test(parent) ? folder.slice(0, 3) : parent };
  }
  const parent = slash > 0 ? folder.slice(0, slash).replace(/^\/(?:Users|home)\/[^/]+/, '~') : '/';
  return { name, parent };
}

/** Folders to offer: favorites first, then recent ones, each once, minus those already chosen. */
export function projectCandidates(
  favorites: ReadonlyArray<{ path: string }>,
  recent: ReadonlyArray<{ path: string }>,
  chosen: readonly string[],
): string[] {
  const seen = new Set(chosen.map(projectKey));
  const offered: string[] = [];
  for (const entry of [...favorites, ...recent]) {
    const folder = projectPath(entry.path);
    const key = projectKey(folder);
    if (!(folder.startsWith('/') || isWindowsPath(folder)) || seen.has(key)) continue;
    seen.add(key);
    offered.push(folder);
    if (offered.length === MAX_OFFERED) break;
  }
  return offered;
}

export function followersOf(path: string, others: readonly ProjectFollower[]): ProjectFollower[] {
  const key = projectKey(path);
  return others.filter((lead) => lead.projects.some((project) => projectKey(project) === key));
}
