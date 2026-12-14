// The H5 renders desktop transcript components that import `invoke` for
// desktop-only extras (local image previews, language persistence). There is
// no Tauri backend in the browser, so every call rejects and those extras
// fall back to their non-desktop path.
export async function invoke<T = unknown>(command: string, _args?: unknown): Promise<T> {
  throw new Error(`${command} is not available on the remote client`);
}
