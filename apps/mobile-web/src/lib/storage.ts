// Paired hosts live in IndexedDB on this device only: the device's X25519
// secret, the relay credentials and a last-known session snapshot for the
// offline view. Nothing here is ever sent to the relay in the clear.
export interface HostRecord {
  hostId: string;
  hostLabel: string;
  relayOrigin: string;
  hostPublicKey: string;
  deviceId: string;
  deviceSecret: string;
  deviceSecretKey: string;
  deviceLabel: string;
  pairedAt: number;
  snapshot?: { at: number; sessions: unknown[] } | null;
}

const DB_NAME = 'ccem-remote';
const STORE = 'hosts';

let dbPromise: Promise<IDBDatabase> | null = null;

const openDb = () => {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'hostId' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
};

const run = async <T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>) => {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(tx.error);
  });
};

export const listHosts = () => run<HostRecord[]>('readonly', (s) => s.getAll() as IDBRequest<HostRecord[]>);
export const saveHost = (host: HostRecord) => run('readwrite', (s) => s.put(host));
export const deleteHost = (hostId: string) => run('readwrite', (s) => s.delete(hostId));

export const updateSnapshot = async (hostId: string, sessions: unknown[]) => {
  const hosts = await listHosts();
  const host = hosts.find((h) => h.hostId === hostId);
  if (host) await saveHost({ ...host, snapshot: { at: Date.now(), sessions } });
};

/** Ask the browser not to evict our keys (Safari clears idle site data). */
export const requestPersistence = async () => {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
};
