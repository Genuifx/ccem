import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { RelayCommands, RelayStatus } from '@/lib/tauri-ipc';

const STATUS_EVENT = 'relay-status-changed';

type StatusCommand = {
  [K in keyof RelayCommands]: RelayCommands[K][1] extends RelayStatus ? K : never;
}[keyof RelayCommands];

/** Relay host status, kept live by the backend's `relay-status-changed` event. */
export function useRelayHost() {
  const [status, setStatus] = useState<RelayStatus | null>(null);

  useEffect(() => {
    let disposed = false;
    void invoke<RelayStatus>('relay_get_status').then((next) => {
      if (!disposed) setStatus(next);
    });
    const unlisten = listen<RelayStatus>(STATUS_EVENT, (event) => setStatus(event.payload));
    return () => {
      disposed = true;
      void unlisten.then((dispose) => dispose());
    };
  }, []);

  const call = useCallback(async <K extends StatusCommand>(command: K, args?: RelayCommands[K][0]) => {
    const next = await invoke<RelayStatus>(command, (args ?? undefined) as Record<string, unknown> | undefined);
    setStatus(next);
    return next;
  }, []);

  return { status, call };
}
