import { useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { shallow } from 'zustand/shallow';
import { LeadAvatar } from '@/components/lead/LeadAvatar';
import {
  followersOf,
  MAX_LEAD_PROJECTS,
  projectCandidates,
  projectKey,
  projectLabel,
  projectPath,
  type ProjectFollower,
} from '@/components/lead/leadProjects';
import { LEAD_MENU_ITEM, LEAD_QUIET_BUTTON, LEAD_SECTION_TITLE } from '@/components/lead/leadStyles';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { FolderClosed, FolderSearch, Plus, X } from '@/lib/lucide-react';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import { useAppStore } from '@/store';

interface LeadProjectListProps {
  /** The draft list; saved with the roles. */
  projects: string[];
  onChange: (projects: string[]) => void;
  /** The other leads with their saved projects. */
  others: ProjectFollower[];
  disabled?: boolean;
}

/** Small faces of the other leads that also look after a folder. */
function Followers({ leads }: { leads: ProjectFollower[] }) {
  const { t } = useLocale();
  if (leads.length === 0) return null;
  return (
    <span
      className="flex shrink-0 -space-x-1"
      title={t('lead.projectAlsoFollowed', { names: leads.map((lead) => lead.name).join('、') })}
      data-testid="lead-project-followers"
    >
      {leads.slice(0, 3).map((lead) => (
        <LeadAvatar key={lead.id} avatar={lead.avatar} className="h-4 w-4 rounded-full ring-1 ring-popover" />
      ))}
    </span>
  );
}

function FolderName({ path, names }: { path: string; names: ReadonlyMap<string, string> }) {
  const label = projectLabel(path, names);
  return (
    <span className="min-w-0 flex-1 truncate text-xs">
      <span className="font-medium text-foreground">{label.name}</span>
      <span className="ml-1.5 text-[11px] text-muted-foreground">{label.parent}</span>
    </span>
  );
}

/** The projects a lead focuses on: picked from favorites and recent folders, or any folder. */
export function LeadProjectList({ projects, onChange, others, disabled }: LeadProjectListProps) {
  const { t } = useLocale();
  const { favorites, recent } = useAppStore(
    (state) => ({ favorites: state.favorites, recent: state.recent }),
    shallow,
  );
  const names = useMemo(
    () => new Map(favorites.map((favorite) => [projectKey(favorite.path), favorite.name])),
    [favorites],
  );
  const candidates = useMemo(() => projectCandidates(favorites, recent, projects), [favorites, recent, projects]);
  const full = projects.length >= MAX_LEAD_PROJECTS;

  const add = (path: string) => {
    const folder = projectPath(path);
    if (folder && !projects.some((project) => projectKey(project) === projectKey(folder))) onChange([...projects, folder]);
  };

  const browse = async () => {
    try {
      const path = await invoke<string | null>('open_directory_dialog');
      if (path) add(path);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <section aria-label={t('lead.projects')} data-testid="lead-projects">
      <div className="flex h-6 items-center justify-between pb-1">
        <span className={LEAD_SECTION_TITLE}>{t('lead.projects')}</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled || full}
              className={cn(LEAD_QUIET_BUTTON, '-mr-1.5 h-6 gap-1 rounded-md px-1.5 text-[11px] data-[state=open]:bg-foreground/[0.05] data-[state=open]:text-foreground')}
              data-testid="lead-projects-add"
            >
              <Plus className="h-3 w-3" />
              {t('lead.addProject')}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" sideOffset={6} collisionPadding={12} className="w-72">
            {candidates.map((path) => (
              <DropdownMenuItem
                key={path}
                title={path}
                className={cn(LEAD_MENU_ITEM, 'gap-2')}
                data-testid="lead-projects-option"
                onSelect={() => add(path)}
              >
                <FolderClosed className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <FolderName path={path} names={names} />
                <Followers leads={followersOf(path, others)} />
              </DropdownMenuItem>
            ))}
            {candidates.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem className={cn(LEAD_MENU_ITEM, 'gap-2')} data-testid="lead-projects-browse" onSelect={() => void browse()}>
              <FolderSearch className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              {t('lead.pickFolder')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {projects.length === 0 ? (
        <div className="text-xs text-muted-foreground/70">{t('lead.projectsNone')}</div>
      ) : (
        <ul className="-mx-1.5 space-y-px">
          {projects.map((path) => {
            const name = projectLabel(path, names).name;
            return (
              <li
                key={path}
                title={path}
                className="group/project flex h-8 items-center gap-2 rounded-lg px-1.5 transition-colors hover:bg-foreground/[0.04]"
                data-testid="lead-project"
              >
                <FolderClosed className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <FolderName path={path} names={names} />
                <Followers leads={followersOf(path, others)} />
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={t('lead.removeProject', { name })}
                  title={t('lead.removeProject', { name })}
                  onClick={() => onChange(projects.filter((project) => project !== path))}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-foreground/[0.06] hover:text-foreground focus-visible:opacity-100 group-hover/project:opacity-100"
                  data-testid="lead-project-remove"
                >
                  <X className="h-3 w-3" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
