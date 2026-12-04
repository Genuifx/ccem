import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Card, CardDescription, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Clock } from '@/lib/lucide-react';
import type { NativeQuotaResume } from '@/lib/tauri-ipc';
import { useLocale } from '@/locales';

/** Mounted only for the visible live runtime (including its history view). */
export function WorkspaceQuotaResumeCard({ runtimeId }: { runtimeId: string }) {
  const { t, lang } = useLocale();
  const [incident, setIncident] = useState<NativeQuotaResume | null>(null);
  const [saving, setSaving] = useState(false);
  const [failedIncident, setFailedIncident] = useState<number | null>(null);
  const revision = useRef(0);
  const writing = useRef(false);

  useEffect(() => {
    let cancelled = false;
    let timer: number;
    async function refresh() {
      const version = revision.current;
      if (!writing.current) {
        try {
          const snapshot = await invoke<NativeQuotaResume | null>('get_native_quota_resume', { runtimeId });
          if (!cancelled && version === revision.current) setIncident(snapshot);
        } catch {
          // Keep the last confirmed setting while the backend is unavailable.
        }
      }
      if (!cancelled) timer = window.setTimeout(refresh, 2000);
    }
    void refresh();
    return () => {
      cancelled = true;
      revision.current++;
      window.clearTimeout(timer);
    };
  }, [runtimeId]);

  async function toggle(enabled: boolean) {
    if (!incident || writing.current) return;
    const version = ++revision.current;
    writing.current = true;
    setSaving(true);
    setFailedIncident(null);
    try {
      const snapshot = await invoke<NativeQuotaResume | null>('set_native_quota_resume', {
        runtimeId, incidentSeq: incident.incident_seq, enabled,
      });
      if (version === revision.current) setIncident(snapshot);
    } catch {
      if (version === revision.current) setFailedIncident(incident.incident_seq);
    } finally {
      writing.current = false;
      if (version === revision.current) setSaving(false);
    }
  }

  if (!incident) return null;
  const resetTime = new Date(incident.reset_at).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US', {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  return (
    <Card data-workspace-quota-resume="true" className="mt-3 max-w-[680px] bg-muted/35 px-3.5 py-3">
      <CardTitle className="flex items-center gap-1.5 text-[13px] font-medium">
        <Clock aria-hidden="true" className="h-3.5 w-3.5 text-muted-foreground" />
        {t('workspace.quotaReached')}
      </CardTitle>
      <CardDescription className="mt-1 text-xs">
        <time dateTime={incident.reset_at}>{t('workspace.quotaResetAt', { time: resetTime })}</time>
      </CardDescription>
      <Label className="mt-3 inline-flex cursor-pointer items-center gap-2 text-xs">
        <input
          type="checkbox"
          className="h-3.5 w-3.5 accent-foreground"
          checked={incident.enabled}
          disabled={saving}
          onChange={(event) => void toggle(event.currentTarget.checked)}
        />
        {t('workspace.quotaAutoResume')}
      </Label>
      {failedIncident === incident.incident_seq && (
        <p role="alert" className="mt-1 text-xs text-destructive">{t('workspace.quotaUpdateFailed')}</p>
      )}
    </Card>
  );
}
