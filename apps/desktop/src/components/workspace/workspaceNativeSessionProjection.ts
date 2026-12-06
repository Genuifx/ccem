import type { NativeLifecycleProjection } from '@/lib/tauri-ipc';

/**
 * Returns true when the native runtime uses the coordinator-owned input queue
 * and mid-turn steering lifecycle rather than legacy busy-blocking submission.
 */
export function supportsManagedInputQueue(provider: string = 'claude'): boolean {
  return provider === 'claude' || provider === 'agy';
}

/**
 * The coordinator projection is authoritative for queue-managed runtimes only.
 * Other providers retain their runtime status even if an older backend emits
 * an empty coordinator projection. Older runtimes omit it, in which case the event/status heuristic stays
 * available as an explicit compatibility fallback.
 */
export function selectNativeSessionProcessing(
  lifecycle: NativeLifecycleProjection | null | undefined,
  fallback: () => boolean,
  provider: string = 'claude',
): boolean {
  if (supportsManagedInputQueue(provider) && lifecycle != null) {
    return lifecycle.active_command_id != null;
  }

  return fallback();
}
