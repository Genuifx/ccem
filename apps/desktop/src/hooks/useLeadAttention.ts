import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { leadEntriesFromOverview } from '@/components/lead/leadSidebar';
import { getLeadOverview } from '@/lib/lead-ipc';
import { useAppStore } from '@/store';
import { LEAD_CHANGED_EVENT } from '@/types/lead';

/** Keeps the lead rows atop the workspace sidebar (who, which session, "waiting for you" count) in step with the lead state. */
export function useLeadAttention(enabled: boolean) {
  const setLeads = useAppStore((state) => state.setLeads);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    const refresh = () => {
      getLeadOverview()
        .then((overview) => {
          if (!disposed) setLeads(leadEntriesFromOverview(overview));
        })
        .catch(() => {});
    };
    refresh();
    const unlisten = listen(LEAD_CHANGED_EVENT, refresh);
    return () => {
      disposed = true;
      void unlisten.then((stop) => stop());
    };
  }, [enabled, setLeads]);
}
