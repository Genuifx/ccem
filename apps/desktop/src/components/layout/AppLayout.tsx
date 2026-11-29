import { ReactNode, useEffect } from 'react';
import { LayoutGrid } from '@/lib/lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SideRail } from './SideRail';
import { MacFullscreenWindowControls } from './MacFullscreenWindowControls';
import { AppZoomHud } from './AppZoomHud';
import { GlobalUpdateIndicator } from '@/components/app-update/GlobalUpdateIndicator';
import {
  SidebarInset,
  SidebarProvider,
  useSidebar,
} from '@/components/ui/sidebar';
import { useLocale } from '@/locales';
import { useNativeBrowserBackdropRef } from '@/lib/nativeBrowserOverlay';

interface AppLayoutProps {
  children: ReactNode;
  activeTab: string;
  onTabChange: (tab: string) => void;
  onTabPrefetch?: (tab: string) => void;
  pageActions?: ReactNode;
  fullBleed?: boolean;
}

export function AppLayout({
  children,
  activeTab,
  onTabChange,
  onTabPrefetch,
  pageActions,
  fullBleed = false,
}: AppLayoutProps) {
  return (
    <SidebarProvider
      mode="floating"
      className="h-screen flex overflow-hidden relative"
      data-active-tab={activeTab}
    >
      <MacFullscreenWindowControls />
      <AppLayoutBody
        activeTab={activeTab}
        onTabChange={onTabChange}
        onTabPrefetch={onTabPrefetch}
        pageActions={pageActions}
        fullBleed={fullBleed}
      >
        {children}
      </AppLayoutBody>
    </SidebarProvider>
  );
}

function AppLayoutBody({
  children,
  activeTab,
  onTabChange,
  onTabPrefetch,
  pageActions,
  fullBleed = false,
}: AppLayoutProps) {
  const { t } = useLocale();
  const backdropRef = useNativeBrowserBackdropRef<HTMLDivElement>();
  const ambientRef = useNativeBrowserBackdropRef<HTMLDivElement>();
  const isWorkspace = activeTab === 'workspace';
  const titleKeyMap: Record<string, string> = {
    'proxy-debug': 'sideRail.proxyDebug',
    'chat-app': 'sideRail.chatApp',
  };
  const pageTitleKey = titleKeyMap[activeTab] || `sideRail.${activeTab}`;
  const pageTitle = isWorkspace ? undefined : (t(pageTitleKey) || t('sideRail.workspace'));

  const subtitleKeyMap: Record<string, string> = {
    workspace: 'workspace.subtitle',
    environments: 'environments.description',
    skills: 'skills.subtitle',
    history: 'history.subtitle',
    analytics: 'analytics.subtitle',
    cron: 'cron.subtitle',
    'chat-app': 'chatApp.subtitle',
    'proxy-debug': 'proxyDebug.subtitle',
    settings: 'settings.subtitle',
  };
  const subtitle = subtitleKeyMap[activeTab] && !isWorkspace ? t(subtitleKeyMap[activeTab]) : undefined;

  return (
    <>
      <AppNavigation activeTab={activeTab} onTabChange={onTabChange} onTabPrefetch={onTabPrefetch} />
      <GlobalUpdateIndicator />
      <AppZoomHud />

      {/* Main content area — semi-transparent so ambient orbs bleed through glass panels */}
      <SidebarInset ref={backdropRef} className="app-content-shell flex-1 flex flex-col min-w-0 relative z-10 overflow-hidden">
        {/* Ambient background — lives inside content area only */}
        <div ref={ambientRef} className="ambient-bg" aria-hidden="true">
          <div className="ambient-orb-3" />
          <div className="ambient-orb-4" />
        </div>

        {/* Titlebar spacer + page title — also serves as drag region for non-workspace pages */}
        {!isWorkspace && (
          <div data-tauri-drag-region className="app-titlebar-row h-12 shrink-0 flex items-center gap-3 relative z-10">
            <div className="flex items-baseline gap-3 min-w-0">
              {pageTitle && (
                <h1 className="text-lg font-semibold text-foreground truncate">{pageTitle}</h1>
              )}
              {subtitle && (
                <span className="text-sm text-muted-foreground truncate">{subtitle}</span>
              )}
            </div>
            {pageActions && (
              <div className="flex items-center gap-3 ml-auto relative z-[110]">
                {pageActions}
              </div>
            )}
            <div id="page-actions-slot" className="flex items-center gap-2.5 ml-auto relative z-[110] empty:hidden" />
          </div>
        )}
        <main
          className={fullBleed
            ? 'scroll-glass-root flex-1 overflow-hidden relative z-10'
            : 'scroll-glass-root flex-1 overflow-y-auto px-8 py-4 relative z-10'}
        >
          <div className={fullBleed ? 'w-full h-full' : 'w-full min-w-0'}>
            {children}
          </div>
        </main>
      </SidebarInset>
    </>
  );
}

// One navigation model for every page: global destinations live in this menu,
// so the left column stays free for each page's own list (sessions, settings sections).
function AppNavigation({ activeTab, onTabChange, onTabPrefetch }: Pick<AppLayoutProps, 'activeTab' | 'onTabChange' | 'onTabPrefetch'>) {
  const { t } = useLocale();
  const { open, setOpen } = useSidebar();
  const label = t('sideRail.navigation');

  // Route changes can also come from shortcuts; never leave a stale menu open.
  useEffect(() => {
    setOpen(false);
  }, [activeTab, setOpen]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <div className="app-sidebar-toggle-anchor absolute z-[120]">
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            data-testid="workspace-navigation-trigger"
            aria-label={label}
            title={label}
            className="h-7 w-7 rounded-md border-none bg-transparent p-0 text-muted-foreground/75 shadow-none hover:bg-foreground/[0.06] hover:text-foreground"
          >
            <LayoutGrid className="h-[15px] w-[15px]" />
          </Button>
        </PopoverTrigger>
      </div>
      <PopoverContent
        align="start"
        sideOffset={8}
        collisionPadding={8}
        aria-label={label}
        data-testid="workspace-navigation-menu"
        className="z-[125] w-56 overflow-hidden rounded-xl p-0 shadow-xl"
      >
        <SideRail
          activeTab={activeTab}
          floating
          onTabChange={(tab) => {
            setOpen(false);
            onTabChange(tab);
          }}
          onTabPrefetch={onTabPrefetch}
        />
      </PopoverContent>
    </Popover>
  );
}
