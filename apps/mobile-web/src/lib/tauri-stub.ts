// The H5 renders desktop transcript components that import `invoke`. There is
// no Tauri backend in the browser: a few read-only commands are routed over
// the relay (see `setRemoteInvoke`), everything else rejects so those extras
// fall back to their non-desktop path.

type RemoteCall = <T>(method: string, params: Record<string, unknown>) => Promise<T>;

let remoteCall: RemoteCall | null = null;

/** The open session screen registers its relay connection here. */
export function setRemoteInvoke(call: RemoteCall | null) {
  remoteCall = call;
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
