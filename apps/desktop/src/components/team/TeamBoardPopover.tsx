import { useState, type ComponentProps, type ReactNode } from 'react';
import { TeamBoard } from '@/components/team/TeamBoard';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { TeamView } from '@/types/team';

interface TeamBoardPopoverProps extends Pick<ComponentProps<typeof PopoverContent>, 'side' | 'align' | 'sideOffset'> {
  teams: TeamView[];
  teamId: string;
  onOpenSessionLink: (link: string) => void;
  onOpenChange?: (open: boolean) => void;
  /** The button that opens it. */
  children: ReactNode;
}

export function TeamBoardPopover({ teams, teamId, onOpenSessionLink, onOpenChange, children, ...placement }: TeamBoardPopoverProps) {
  const [open, setOpen] = useState(false);
  const change = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        {...placement}
        collisionPadding={12}
        data-testid="team-board"
        className="flex max-h-[min(620px,var(--radix-popover-content-available-height))] w-[440px] flex-col overflow-hidden rounded-xl border-border/50 bg-popover p-0 shadow-dialog"
        onOpenAutoFocus={(event) => event.preventDefault()}
        // React events bubble through the portal into what holds the button.
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') event.stopPropagation();
        }}
      >
        <TeamBoard
          teams={teams}
          initialTeamId={teamId}
          onOpenSessionLink={(link) => {
            change(false);
            onOpenSessionLink(link);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
