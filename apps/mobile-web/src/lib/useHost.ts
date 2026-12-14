import { useEffect, useReducer } from 'react';
import { connectionFor, type HostConnection } from './connection';
import type { HostRecord } from './storage';

/** Live HostConnection for a host; re-renders on state changes. */
export function useHost(host: HostRecord): HostConnection {
  const connection = connectionFor(host);
  const [, force] = useReducer((n: number) => n + 1, 0);
  useEffect(() => connection.subscribe(force), [connection]);
  return connection;
}
