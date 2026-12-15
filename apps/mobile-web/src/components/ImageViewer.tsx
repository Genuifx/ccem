import { useEffect, useState } from 'react';
import { readWorkspaceImage } from '../lib/tauri-stub';
import { t } from '../lib/i18n';

/** Full-screen view of an image an agent linked from the Mac's project. */
export function ImageViewer({ path, onClose }: { path: string; onClose: () => void }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    readWorkspaceImage(path)
      .then((url) => { if (!cancelled) setSrc(url); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [path]);
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/95 text-white" role="dialog" onClick={onClose} data-testid="image-viewer">
      <div className="flex flex-1 items-center justify-center overflow-auto p-3">
        {src ? <img src={src} alt={path} className="max-h-full max-w-full object-contain" /> : (
          <span className="text-sm text-white/70">{failed ? path : '…'}</span>
        )}
      </div>
      <div className="flex justify-center pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-2">
        <button type="button" className="h-10 rounded-full bg-white/15 px-6 text-sm" onClick={onClose}>{t('back')}</button>
      </div>
    </div>
  );
}
