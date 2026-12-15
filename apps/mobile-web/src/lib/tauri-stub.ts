// The H5 renders desktop transcript/composer components that import `invoke`.
// There is no Tauri backend in the browser: a few commands are routed over the
// relay (see `setRemoteInvoke`), everything else rejects so those extras fall
// back to their non-desktop path.
import { toast } from 'sonner';

type RemoteCall = <T>(method: string, params: Record<string, unknown>) => Promise<T>;
interface RemoteInvoke {
  call: RemoteCall;
  /** Idempotent mutation (adds a clientRequestId). */
  mutate: RemoteCall;
  /** The open session; workspace file reads are confined to its project. */
  runtimeId: string;
}

let remote: RemoteInvoke | null = null;
const waiters = new Set<() => void>();

/** The open session screen registers its relay connection here. */
export function setRemoteInvoke(next: RemoteInvoke | null) {
  remote = next;
  if (next) {
    waiters.forEach((wake) => wake());
    waiters.clear();
  }
}

// Transcript images can mount before (or while) the relay connects; wait a
// little instead of failing them for good.
function connected(timeoutMs = 15000): Promise<RemoteInvoke | null> {
  if (remote) return Promise.resolve(remote);
  return new Promise((resolve) => {
    const wake = () => { clearTimeout(timer); resolve(remote); };
    const timer = setTimeout(() => { waiters.delete(wake); resolve(remote); }, timeoutMs);
    waiters.add(wake);
  });
}

// Must match relay_host/uploads.rs MAX_CHUNK_BYTES: phone → Mac frames are
// capped at 720 KiB sealed, and each chunk is base64'd twice on the way.
const UPLOAD_CHUNK_BYTES = 360 * 1024;
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Phone-side file picker. Must run synchronously inside the tap gesture. */
function pickPhoneFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.addEventListener('change', () => resolve(Array.from(input.files ?? [])), { once: true });
    input.addEventListener('cancel', () => resolve([]), { once: true });
    input.click();
  });
}

/** Stream one file to the Mac; resolves to its absolute path there. */
async function uploadFile(client: RemoteInvoke, file: File): Promise<string> {
  const uploadId = crypto.randomUUID();
  let offset = 0;
  for (;;) {
    const slice = new Uint8Array(await file.slice(offset, offset + UPLOAD_CHUNK_BYTES).arrayBuffer());
    const result = await client.mutate<{ complete: boolean; received: number; path?: string }>(
      'ccem.workspace.uploadFile',
      { uploadId, name: file.name || 'file', totalBytes: file.size, offset, data: bytesToBase64(slice) },
    );
    if (result.complete && result.path) return result.path;
    offset = result.received;
  }
}

/** Send composer images to the Mac as files (new sessions take paths, not inline images). */
export async function uploadImagesAsFiles(images: Array<{ mediaType: string; base64Data: string }>): Promise<string[]> {
  const client = await connected();
  if (!client) throw new Error('offline');
  const paths: string[] = [];
  for (const [index, image] of images.entries()) {
    const bytes = Uint8Array.from(atob(image.base64Data), (char) => char.charCodeAt(0));
    const ext = image.mediaType.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
    paths.push(await uploadFile(client, new File([bytes], `image-${index + 1}.${ext}`, { type: image.mediaType })));
  }
  return paths;
}

/** `open_files_dialog` on the phone: pick local files, upload, return Mac paths. */
async function openPhoneFilesDialog(client: RemoteInvoke): Promise<string[]> {
  const files = await pickPhoneFiles();
  const accepted = files.filter((file) => {
    if (file.size === 0 || file.size > MAX_UPLOAD_BYTES) {
      toast.error(`${file.name}: 1 B – 50 MB`);
      return false;
    }
    return true;
  });
  if (accepted.length === 0) return [];
  const toastId = toast.loading(`↑ ${accepted.map((file) => file.name).join(', ')}`);
  try {
    const paths: string[] = [];
    for (const file of accepted) paths.push(await uploadFile(client, file));
    toast.dismiss(toastId);
    return paths;
  } catch (error) {
    toast.error((error as Error).message, { id: toastId });
    return [];
  }
}

interface ImageChunk {
  mediaType: string;
  totalBytes: number;
  data: string;
}

// Stored images are immutable (named by content hash), so cache per path.
const imageCache = new Map<string, Promise<string>>();

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i;

export const isImagePath = (path: string) => IMAGE_EXT.test(path);

/** Reassemble a chunked image read into a data URL. */
async function readImageChunks(read: (offset: number) => Promise<ImageChunk>, mediaType: string): Promise<string> {
  const parts: string[] = [];
  let offset = 0;
  let resolvedType = mediaType;
  for (;;) {
    const chunk = await read(offset);
    resolvedType = chunk.mediaType;
    parts.push(atob(chunk.data));
    offset += parts[parts.length - 1]!.length;
    if (offset >= chunk.totalBytes || chunk.data.length === 0) break;
  }
  return `data:${resolvedType};base64,${btoa(parts.join(''))}`;
}

function cached(key: string, load: () => Promise<string>): Promise<string> {
  let pending = imageCache.get(key);
  if (!pending) {
    pending = load();
    imageCache.set(key, pending);
    pending.catch(() => imageCache.delete(key));
  }
  return pending;
}

/** Images an agent links from its reply, read from the session's project on the Mac. */
export async function readWorkspaceImage(path: string): Promise<string> {
  const client = await connected();
  if (!client) throw new Error('offline');
  const { call, runtimeId } = client;
  return cached(`ws:${runtimeId}:${path}`, () => readImageChunks(
    (offset) => call<ImageChunk>('ccem.workspace.readWorkspaceImage', { runtimeId, path, offset }),
    'image/png',
  ));
}

export async function invoke<T = unknown>(command: string, args?: unknown): Promise<T> {
  if (command === 'open_files_dialog' && remote) {
    return openPhoneFilesDialog(remote) as Promise<T>;
  }
  if (command === 'read_prompt_image_attachment' || command === 'get_workspace_media_preview') await connected();
  const remoteCall = remote?.call;
  if (command === 'read_prompt_image_attachment' && remoteCall) {
    const { storagePath, mediaType } = (args ?? {}) as { storagePath?: string; mediaType?: string };
    if (storagePath && mediaType) {
      return cached(storagePath, () => readImageChunks(
        (offset) => remoteCall<ImageChunk>('ccem.workspace.readPromptImage', { storagePath, mediaType, offset }),
        mediaType,
      )) as Promise<T>;
    }
  }
  if (command === 'get_workspace_media_preview' && remote) {
    const { filePath } = (args ?? {}) as { filePath?: string };
    if (filePath && isImagePath(filePath)) {
      const dataUrl = await readWorkspaceImage(filePath);
      return { path: filePath, kind: 'image', media_type: dataUrl.slice(5, dataUrl.indexOf(';')), data_url: dataUrl, byte_size: 0, error: null } as T;
    }
  }
  throw new Error(`${command} is not available on the remote client`);
}
