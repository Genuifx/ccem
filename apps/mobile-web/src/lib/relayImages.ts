import type { ComposerImagePayload } from '@/components/workspace/composerAttachments';

/**
 * A relay frame is capped at 1 MiB and the encrypted JSON is base64url-encoded
 * again on the wire (~1.33x), so all image base64 in one message must stay
 * well under ~700 KB. Phone photos are 3–6 MB, so they are always re-encoded.
 */
export const RELAY_IMAGE_BUDGET_CHARS = 640_000;
const MAX_EDGE = 1568; // Claude's recommended long edge; larger gains nothing.
const QUALITIES = [0.82, 0.7, 0.58, 0.46];

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('image decode failed'));
    image.src = src;
  });
}

async function shrinkOne(image: ComposerImagePayload, budget: number): Promise<ComposerImagePayload> {
  if (image.base64Data.length <= budget && image.mediaType !== 'image/gif') return image;
  const source = await loadImage(`data:${image.mediaType};base64,${image.base64Data}`);
  let edge = MAX_EDGE;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const scale = Math.min(1, edge / Math.max(source.naturalWidth, source.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(source.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(source.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('canvas unavailable');
    context.fillStyle = '#fff'; // JPEG has no alpha; avoid black backgrounds.
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    for (const quality of QUALITIES) {
      const data = canvas.toDataURL('image/jpeg', quality).split(',')[1] ?? '';
      if (data.length <= budget) return { ...image, mediaType: 'image/jpeg', base64Data: data };
    }
    edge = Math.round(edge * 0.7);
  }
  throw new Error('image too large');
}

/** Re-encode images so the whole message fits one relay frame. */
export async function shrinkImagesForRelay(images: ComposerImagePayload[]): Promise<ComposerImagePayload[]> {
  if (images.length === 0) return images;
  const perImage = Math.floor(RELAY_IMAGE_BUDGET_CHARS / images.length);
  return Promise.all(images.map((image) => shrinkOne(image, perImage)));
}
