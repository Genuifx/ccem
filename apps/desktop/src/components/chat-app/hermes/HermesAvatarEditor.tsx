import { useRef, useState } from 'react';
import { Pencil } from '@/lib/lucide-react';
import { useLocale } from '@/locales';
import type { HermesConnection, HermesRunAction } from '@/lib/hermes-ipc';
import { safeAvatarDataUrl } from './hermes-presentation';
import { HermesBotAvatar } from './HermesVisuals';

const SIZE = 128;

/** Center-crop to a small square; the store refuses anything over 32 KB. */
async function encodeAvatar(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    if (!side) throw new Error('invalid_bot_avatar');
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('invalid_bot_avatar');
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, SIZE, SIZE);
    // Browsers that cannot write WebP silently return a PNG, which may be too large.
    for (const [type, quality] of [['image/webp', 0.9], ['image/png', 1], ['image/jpeg', 0.85], ['image/jpeg', 0.6]] as const) {
      const encoded = safeAvatarDataUrl(canvas.toDataURL(type, quality));
      if (encoded) return encoded;
    }
    throw new Error('invalid_bot_avatar');
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function HermesAvatarEditor({ connection, name, disabled, run }: {
  connection: HermesConnection; name: string; disabled: boolean; run: HermesRunAction;
}) {
  const { t } = useLocale();
  const input = useRef<HTMLInputElement>(null);
  const [failed, setFailed] = useState(false);
  const { accountRef } = connection;
  return <div className="hermes-avatar-editor">
    <button type="button" className="hermes-avatar-button" disabled={disabled} aria-label={t('hermes.changeAvatar')} title={t('hermes.changeAvatar')}
      data-hermes-avatar-change onClick={() => input.current?.click()}>
      <HermesBotAvatar platform={connection.platform} avatarDataUrl={connection.botProfile?.avatarDataUrl} name={name} large />
      <span className="hermes-avatar-overlay" aria-hidden="true"><Pencil /></span>
    </button>
    <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden data-hermes-avatar-input onChange={(event) => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (!file) return;
      setFailed(false);
      void encodeAvatar(file).then((avatarDataUrl) => run('setBotAvatar', { accountRef, avatarDataUrl })).catch(() => setFailed(true));
    }} />
    {connection.customAvatar && <button type="button" className="hermes-avatar-reset" disabled={disabled} data-hermes-avatar-reset
      onClick={() => void run('setBotAvatar', { accountRef, avatarDataUrl: null })}>{t('hermes.resetAvatar')}</button>}
    {failed && <p role="alert" className="hermes-error">{t('hermes.avatarFailed')}</p>}
  </div>;
}
