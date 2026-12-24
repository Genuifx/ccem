import { useState } from 'react';
import { TeamBoard } from '@/components/team/TeamBoard';
import { badgeCount, badgeTeam, isTeamOpen, teamNeedsUser } from '@/components/team/teamModel';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Users, Workflow } from '@/lib/lucide-react';
import { cn } from '@/lib/utils';
import { useLocale } from '@/locales';
import type { TeamView } from '@/types/team';

interface TeamBadgeProps {
  /** The teams this session leads, newest first. */
  teams: TeamView[];
  onOpenSessionLink: (link: string) => void;
}

/** On a lead's sidebar row: how far its team is. Opens the board. */
export function TeamBadge({ teams, onOpenSessionLink }: TeamBadgeProps) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const team = badgeTeam(teams);
  if (!team) return null;
  const Icon = team.mode === 'swarm' ? Workflow : Users;
  const needsUser = teams.some(teamNeedsUser);
  const label = t(team.mode === 'swarm' ? 'team.openSwarm' : 'team.openTeam', { name: team.name });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="team-badge"
          data-team-id={team.id}
          aria-label={needsUser ? `${label} · ${t('team.needsApproval')}` : label}
          title={needsUser ? `${label} · ${t('team.needsApproval')}` : label}
          // The row underneath opens, renames and drags its session.
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          className={cn(
            'relative z-10 inline-flex h-[18px] shrink-0 items-center gap-1 rounded-full px-1.5 text-[11px] font-medium tabular-nums leading-none',
            'outline-none transition-colors duration-150 focus-visible:ring-1 focus-visible:ring-primary/40',
            needsUser || team.status === 'paused'
              ? 'bg-[var(--ccem-sys-approval-soft)] text-[var(--ccem-sys-approval-text)] ring-1 ring-inset ring-[var(--ccem-sys-approval-border)]'
              : isTeamOpen(team)
                ? 'bg-primary/10 text-primary hover:bg-primary/[0.16]'
                : 'bg-foreground/[0.05] text-muted-foreground hover:bg-foreground/[0.09]',
          )}
        >
          <Icon className="h-3 w-3" />
          {badgeCount(team)}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={10}
        collisionPadding={12}
        data-testid="team-board"
        className="flex max-h-[min(560px,var(--radix-popover-content-available-height))] w-[360px] flex-col overflow-hidden rounded-xl border-border/50 bg-popover p-0 shadow-dialog"
        onOpenAutoFocus={(event) => event.preventDefault()}
        // React events bubble through the portal into the row.
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') event.stopPropagation();
        }}
      >
        <TeamBoard
          teams={teams}
          initialTeamId={team.id}
          onOpenSessionLink={(link) => {
            setOpen(false);
            onOpenSessionLink(link);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
