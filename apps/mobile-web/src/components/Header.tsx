import type { ReactNode } from 'react';
import ArrowLeft01Icon from '@hugeicons/core-free-icons/ArrowLeft01Icon';
import { Icon } from './Icon';
import { t } from '../lib/i18n';

export function Header({ title, subtitle, onBack, actions }: { title: ReactNode; subtitle?: ReactNode; onBack?: () => void; actions?: ReactNode }) {
  return (
    <header className="sticky top-0 z-10 flex items-center gap-1 border-b border-border bg-background/95 px-2 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))] backdrop-blur">
      {onBack ? (
        <button type="button" aria-label={t('back')} onClick={onBack} className="flex h-10 w-10 items-center justify-center rounded-md hover:bg-muted">
          <Icon icon={ArrowLeft01Icon} />
        </button>
      ) : <div className="w-2" />}
      <div className="min-w-0 flex-1">
        <div className="truncate text-[15px] font-semibold">{title}</div>
        {subtitle ? <div className="truncate text-xs text-muted-foreground">{subtitle}</div> : null}
      </div>
      {actions}
    </header>
  );
}
