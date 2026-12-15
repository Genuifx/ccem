import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { t } from '../lib/i18n';

/**
 * In-app camera scanner. A Home Screen web app on iOS has its own storage, and
 * the system camera opens QR links in Safari, so the installed app has to read
 * the pairing QR itself.
 */
export function QrScanner({ onResult, onCancel }: { onResult: (text: string) => void; onCancel: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let frame = 0;
    let stopped = false;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });

    const tick = () => {
      if (stopped) return;
      const video = videoRef.current;
      if (video && context && video.readyState >= video.HAVE_ENOUGH_DATA && video.videoWidth > 0) {
        // Downscale: decoding a 640px frame is plenty for a screen-sized QR.
        const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const image = context.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' });
        if (code?.data) {
          stopped = true;
          onResult(code.data);
          return;
        }
      }
      frame = requestAnimationFrame(tick);
    };

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        if (stopped) return;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        frame = requestAnimationFrame(tick);
      } catch (cameraError) {
        setError(`${t('scanCameraFailed')}: ${(cameraError as Error).message || cameraError}`);
      }
    })();

    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [onResult]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white" data-testid="qr-scanner">
      <div className="relative flex-1 overflow-hidden">
        <video ref={videoRef} className="absolute inset-0 h-full w-full object-cover" playsInline muted />
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="h-60 w-60 rounded-3xl border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" />
        </div>
        <p className="absolute inset-x-0 top-[max(1.5rem,env(safe-area-inset-top))] px-6 text-center text-sm text-white/85">
          {error ?? t('scanHint')}
        </p>
      </div>
      <div className="flex justify-center px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-4">
        <button type="button" className="h-11 rounded-full bg-white/15 px-8 text-[15px] font-medium active:bg-white/25" onClick={onCancel}>
          {t('cancel')}
        </button>
      </div>
    </div>
  );
}
