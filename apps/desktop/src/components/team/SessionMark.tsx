import { ModelIcon, resolveIcon } from '@/components/history/ModelIcon';
import { sessionActivity, type SessionActivity } from '@/components/team/teamModel';
import { resolveEnvironmentIconHint } from '@/components/workspace/sessionTreeIcons';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/store';
import type { TeamSession } from '@/types/team';

const PLATFORM_ICON: Record<TeamSession['provider'], string> = { agy: 'antigravity', codex: 'codex', claude: 'claude' };

const ACTIVITY_TONE: Record<SessionActivity, string | null> = {
  working: 'bg-primary',
  approval: 'bg-warning',
  error: 'bg-destructive',
  idle: null,
  gone: null,
};

/** Whose model a member is, with a dot while it works, waits or has failed. */
export function SessionMark({ session }: { session: TeamSession }) {
  const environment = useAppStore((state) =>
    session.provider === 'claude' ? state.environments.find((item) => item.name === session.envName) : undefined);
  const hint = [session.model, environment && resolveEnvironmentIconHint(environment), session.provider === 'claude' ? session.envName : null]
    .find((value) => value && resolveIcon(value));
  const activity = sessionActivity(session);
  const tone = ACTIVITY_TONE[activity];
  return (
    <span
      aria-hidden
      className={cn(
        'relative flex h-4 w-4 shrink-0 items-center justify-center transition-opacity duration-300',
        activity === 'gone' && 'opacity-45',
      )}
    >
      <ModelIcon model={hint ?? PLATFORM_ICON[session.provider]} size={14} disableContrastBg />
      <span
        className={cn(
          'absolute -bottom-0.5 -right-0.5 h-[7px] w-[7px] rounded-full ring-[1.5px] ring-surface-raised',
          'transition-transform duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] motion-reduce:transition-none',
          tone ? cn('scale-100', tone) : 'scale-0',
        )}
      />
    </span>
  );
}
