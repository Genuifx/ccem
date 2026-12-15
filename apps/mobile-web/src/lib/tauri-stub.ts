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
}

let remote: RemoteInvoke | null = null;

/** The open session screen registers its relay connection here. */
export function setRemoteInvoke(next: RemoteInvoke | null) {
  remote = next;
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

async function readPromptImage(call: RemoteCall, storagePath: string, mediaType: string): Promise<string> {
  const parts: string[] = [];
  let offset = 0;
  let resolvedType = mediaType;
  for (;;) {
    const chunk = await call<ImageChunk>('ccem.workspace.readPromptImage', { storagePath, mediaType, offset });
    resolvedType = chunk.mediaType;
    parts.push(atob(chunk.data));
    offset += parts[parts.length - 1]!.length;
    if (offset >= chunk.totalBytes || chunk.data.length === 0) break;
  }
  return `data:${resolvedType};base64,${btoa(parts.join(''))}`;
}

export async function invoke<T = unknown>(command: string, args?: unknown): Promise<T> {
  if (command === 'open_files_dialog' && remote) {
    return openPhoneFilesDialog(remote) as Promise<T>;
  }
  const remoteCall = remote?.call;
  if (command === 'read_prompt_image_attachment' && remoteCall) {
    const { storagePath, mediaType } = (args ?? {}) as { storagePath?: string; mediaType?: string };
    if (storagePath && mediaType) {
      let pending = imageCache.get(storagePath);
      if (!pending) {
        pending = readPromptImage(remoteCall, storagePath, mediaType);
        imageCache.set(storagePath, pending);
        pending.catch(() => imageCache.delete(storagePath));
      }
      return pending as Promise<T>;
    }
  }
  throw new Error(`${command} is not available on the remote client`);
}
