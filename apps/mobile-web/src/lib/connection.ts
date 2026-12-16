// One live connection per paired host, with reconnect, background pause and
// idempotent mutations. Screens subscribe to state and notifications.
import { RelayDeviceClient, RelayRpcError, fromBase64Url, generateKeyPair, randomToken } from '@ccem/relay-protocol';
import type { HostRecord } from './storage';

export type HostState = 'connecting' | 'waiting-host' | 'ready' | 'offline' | 'revoked';

type Listener = () => void;
type NotificationListener = (method: string, params: unknown) => void;

const DEAD_CREDENTIAL_CODES = new Set([4401, 4403]);
const PROBE_TIMEOUT_MS = 4_000;

/** Socket-level failures (timeout, not ready, closed) are safe to retry with
 *  the same clientRequestId; JSON-RPC errors (negative codes) are final. */
export const isTransportFailure = (error: unknown) => {
  const code = (error as RelayRpcError | undefined)?.code;
  return code === 'TIMEOUT' || code === 'NOT_READY' || code === 'CLOSED' || (typeof code === 'number' && code >= 1000);
};

export class HostConnection {
  state: HostState = 'connecting';
  hostInfo: Record<string, unknown> | null = null;
  private client: RelayDeviceClient | null = null;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private listeners = new Set<Listener>();
  private notificationListeners = new Set<NotificationListener>();
  private readyWaiters: Array<() => void> = [];

  private probing: Promise<void> | null = null;

  constructor(readonly host: HostRecord, private readonly WebSocketImpl: typeof WebSocket = WebSocket) {
    this.onVisibility = this.onVisibility.bind(this);
    this.onResume = this.onResume.bind(this);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onVisibility);
    if (typeof window !== 'undefined') {
      window.addEventListener('pageshow', this.onResume);
      window.addEventListener('online', this.onResume);
    }
  }

  start() {
    this.stopped = false;
    this.connect();
    return this;
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.client?.close();
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisibility);
    if (typeof window !== 'undefined') {
      window.removeEventListener('pageshow', this.onResume);
      window.removeEventListener('online', this.onResume);
    }
  }

  /** Drop the current socket (dead or not) and dial again right away. */
  reconnect() {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.attempt = 0;
    const old = this.client;
    this.client = null; // its late "closed" status is ignored
    old?.close();
    this.connect();
  }

  /**
   * After iOS suspends the app the socket can be dead without ever reporting
   * "closed", so "ready" lies. Probe it; on silence, reconnect. Resolves once
   * the connection is usable again (or the probe gives up).
   */
  revive(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.state !== 'ready') {
      if (this.state !== 'revoked') this.reconnect();
      return this.whenReady(10_000).catch(() => {});
    }
    this.probing ??= (async () => {
      try {
        await Promise.race([
          this.call('ccem.health'),
          new Promise((_, reject) => setTimeout(() => reject(new Error('probe timeout')), PROBE_TIMEOUT_MS)),
        ]);
      } catch {
        this.reconnect();
        await this.whenReady(10_000).catch(() => {});
      } finally {
        this.probing = null;
      }
    })();
    return this.probing;
  }

  subscribe(listener: Listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onNotification(listener: NotificationListener) {
    this.notificationListeners.add(listener);
    return () => {
      this.notificationListeners.delete(listener);
    };
  }

  whenReady(timeoutMs = 15_000) {
    if (this.state === 'ready') return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new RelayRpcError('NOT_READY', this.state)), timeoutMs);
      this.readyWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  get pushKey() {
    return this.client?.pushKey ?? null;
  }

  async setPushSubscription(subscription: { endpoint: string; keys: { p256dh: string; auth: string } } | null) {
    if (!this.client || this.state !== 'ready') throw new RelayRpcError('NOT_READY', this.state);
    return this.client.setPushSubscription(subscription);
  }

  async call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!this.client || this.state !== 'ready') throw new RelayRpcError('NOT_READY', this.state);
    try {
      return await this.client.call<T>(method, params);
    } catch (error) {
      // A timed-out request on a "ready" socket usually means it died silently.
      if ((error as RelayRpcError | undefined)?.code === 'TIMEOUT' && method !== 'ccem.health') void this.revive();
      throw error;
    }
  }

  /**
   * Mutating call with a clientRequestId. One retry after a reconnect reuses
   * the same id, so the desktop replays instead of running it twice.
   */
  async mutate<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const withId = { ...params, clientRequestId: `m-${randomToken(12)}` };
    try {
      return await this.call<T>(method, withId);
    } catch (error) {
      if (!isTransportFailure(error)) throw error;
      await this.whenReady();
      return this.call<T>(method, withId);
    }
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }

  private setState(state: HostState) {
    this.state = state;
    if (state === 'ready') this.readyWaiters.splice(0).forEach((resolve) => resolve());
    this.emit();
  }

  private connect() {
    if (this.stopped) return;
    const deviceKey = generateKeyPair(fromBase64Url(this.host.deviceSecretKey));
    this.setState('connecting');
    const client = new RelayDeviceClient({
      WebSocket: this.WebSocketImpl,
      relayOrigin: this.host.relayOrigin,
      hostId: this.host.hostId,
      hostPublicKey: this.host.hostPublicKey,
      deviceKey,
      credentials: { deviceId: this.host.deviceId, deviceSecret: this.host.deviceSecret },
      onNotification: (method, params) => this.notificationListeners.forEach((listener) => listener(method, params)),
      onStatus: (status, detail) => {
        if (client !== this.client) return;
        if (status === 'waiting-host') this.setState('waiting-host');
        if (status === 'ready') {
          this.attempt = 0;
          this.hostInfo = client.hostInfo;
          this.setState('ready');
        }
        if (status === 'closed') this.onClosed(detail as { code?: number; authError?: string });
      },
    });
    this.client = client;
    client.connect();
  }

  private onClosed(detail: { code?: number; authError?: string }) {
    if (this.stopped) return;
    if (DEAD_CREDENTIAL_CODES.has(detail?.code ?? 0) || detail?.authError === 'DEVICE_REVOKED' || detail?.authError === 'UNKNOWN_DEVICE') {
      this.setState('revoked');
      return;
    }
    this.setState('offline');
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    this.scheduleReconnect();
  }

  private scheduleReconnect() {
    if (this.timer) clearTimeout(this.timer);
    this.attempt += 1;
    const delay = Math.min(15_000, 500 * 2 ** Math.min(this.attempt, 5));
    this.timer = setTimeout(() => this.connect(), delay);
  }

  private onVisibility() {
    if (document.visibilityState !== 'visible' || this.stopped) return;
    void this.revive();
  }

  private onResume() {
    if (this.stopped || (typeof document !== 'undefined' && document.visibilityState !== 'visible')) return;
    void this.revive();
  }
}

const connections = new Map<string, HostConnection>();

export const connectionFor = (host: HostRecord) => {
  let connection = connections.get(host.hostId);
  if (!connection) {
    connection = new HostConnection(host).start();
    connections.set(host.hostId, connection);
  }
  return connection;
};

export const dropConnection = (hostId: string) => {
  connections.get(hostId)?.stop();
  connections.delete(hostId);
};
