// One device → host connection through the relay: relay auth, E2EE
// handshake, sealed JSON-RPC. Works with the browser WebSocket and `ws`.
// Reconnect policy lives in the caller; this object is single-use.
import { CLIENT_PATH, CLOSE_CODES, relayWebSocketUrl } from './frames.js';
import { createDeviceHello, deviceCompleteHandshake } from './e2ee.js';
import { PROTOCOL_VERSION } from './limits.js';

const DEFAULT_CALL_TIMEOUT_MS = 30_000;
const HANDSHAKE_TIMEOUT_MS = 15_000;

export class RelayRpcError extends Error {
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

/**
 * Status values: connecting → (waiting-host) → handshaking → ready → closed.
 * `closed` carries `{ code, reason }`; 4401/4403 mean the credentials are dead.
 */
export class RelayDeviceClient {
  constructor({
    WebSocket: WebSocketImpl = globalThis.WebSocket,
    relayOrigin,
    hostId,
    hostPublicKey,
    deviceKey,
    credentials = null,
    invite = null,
    onStatus = () => {},
    onNotification = () => {},
    onPaired = () => {},
  }) {
    if (!credentials && !invite) throw new Error('credentials or invite required');
    this.WebSocketImpl = WebSocketImpl;
    this.relayOrigin = relayOrigin;
    this.hostId = hostId;
    this.hostPublicKey = hostPublicKey;
    this.deviceKey = deviceKey;
    this.credentials = credentials;
    this.invite = invite;
    this.onStatus = onStatus;
    this.onNotification = onNotification;
    this.onPaired = onPaired;
    this.status = 'idle';
    this.hostInfo = null;
    this.channel = null;
    this.pendingHandshake = null;
    this.pendingAuthCredentials = null;
    this.nextId = 1;
    this.calls = new Map();
    this.readyWaiters = [];
    this.pushWaiters = [];
    this.pushKey = null;
  }

  connect() {
    this.setStatus('connecting');
    const ws = new this.WebSocketImpl(relayWebSocketUrl(this.relayOrigin, CLIENT_PATH));
    this.ws = ws;
    ws.onopen = () => {
      const auth = this.credentials
        ? { t: 'auth', v: PROTOCOL_VERSION, mode: 'resume', hostId: this.hostId, deviceId: this.credentials.deviceId, deviceSecret: this.credentials.deviceSecret }
        : { t: 'auth', v: PROTOCOL_VERSION, mode: 'invite', hostId: this.hostId, inviteToken: this.invite.inviteToken };
      this.sendRaw(auth);
    };
    ws.onmessage = (event) => this.handleMessage(typeof event.data === 'string' ? event.data : String(event.data));
    ws.onclose = (event) => this.finish(event.code, event.reason || '');
    ws.onerror = () => {};
    return this;
  }

  /** Resolves once the E2EE channel is authenticated. */
  ready() {
    if (this.status === 'ready') return Promise.resolve(this.hostInfo);
    if (this.status === 'closed') return Promise.reject(this.closeError());
    return new Promise((resolve, reject) => this.readyWaiters.push({ resolve, reject }));
  }

  call(method, params = {}, { timeoutMs = DEFAULT_CALL_TIMEOUT_MS } = {}) {
    if (this.status !== 'ready') return Promise.reject(new RelayRpcError('NOT_READY', `not ready (${this.status})`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.calls.delete(id);
        reject(new RelayRpcError('TIMEOUT', `${method} timed out`));
      }, timeoutMs);
      this.calls.set(id, { resolve, reject, timer });
      this.sendSealed({ jsonrpc: '2.0', id, method, params });
    });
  }

  /** Register (or clear with null) this device's Web Push subscription at the relay. */
  setPushSubscription(subscription) {
    return new Promise((resolve) => {
      this.pushWaiters.push(resolve);
      this.sendRaw({ t: 'push-subscribe', subscription });
    });
  }

  close(code = CLOSE_CODES.NORMAL) {
    try {
      this.ws?.close(code);
    } catch {
      // already closing
    }
  }

  // ---- internals ----

  setStatus(status, detail) {
    this.status = status;
    this.onStatus(status, detail);
  }

  sendRaw(frame) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(frame));
  }

  sendSealed(message) {
    this.sendRaw({ t: 'data', d: this.channel.seal(message) });
  }

  startHandshake() {
    const { hello, pending } = createDeviceHello({ deviceStatic: this.deviceKey });
    this.pendingHandshake = pending;
    this.channel = null;
    this.setStatus('handshaking');
    clearTimeout(this.handshakeTimer);
    // A lost frame must never wedge the device: give up and let the caller reconnect.
    this.handshakeTimer = setTimeout(() => {
      if (this.status === 'handshaking') this.close(CLOSE_CODES.PEER_GONE);
    }, HANDSHAKE_TIMEOUT_MS);
    this.sendRaw({ t: 'data', d: hello });
  }

  handleMessage(text) {
    let frame;
    try {
      frame = JSON.parse(text);
    } catch {
      return this.close(CLOSE_CODES.PROTOCOL_ERROR);
    }
    switch (frame.t) {
      case 'push-subscribed':
        this.pushWaiters.splice(0).forEach((resolve) => resolve(Boolean(frame.ok)));
        return;
      case 'auth-ok':
        if (typeof frame.pushKey === 'string') this.pushKey = frame.pushKey;
        if (frame.deviceId && frame.deviceSecret) {
          this.pendingAuthCredentials = { deviceId: frame.deviceId, deviceSecret: frame.deviceSecret };
        }
        if (frame.hostOnline) this.startHandshake();
        else this.setStatus('waiting-host');
        return;
      case 'presence':
        if (frame.hostOnline && this.status === 'waiting-host') this.startHandshake();
        return;
      case 'ping':
        return this.sendRaw({ t: 'pong' });
      case 'data':
        return this.handleData(frame.d);
      default:
        return;
    }
  }

  handleData(d) {
    try {
      if (!this.channel) {
        this.channel = deviceCompleteHandshake({ pending: this.pendingHandshake, ready: d, hostStaticPublic: this.hostPublicKey });
        this.pendingHandshake = null;
        const auth = this.credentials
          ? { type: 'auth', mode: 'resume' }
          : { type: 'auth', mode: 'pair', pairingCode: this.invite.pairingCode, label: this.invite.label };
        this.sendSealed(auth);
        return;
      }
      const message = this.channel.open(d);
      if (message.type === 'auth-ok') {
        if (!this.credentials && this.pendingAuthCredentials) {
          this.credentials = this.pendingAuthCredentials;
          this.onPaired(this.credentials, message);
        }
        this.hostInfo = message;
        clearTimeout(this.handshakeTimer);
        this.setStatus('ready', message);
        this.readyWaiters.splice(0).forEach(({ resolve }) => resolve(message));
        return;
      }
      if (message.type === 'auth-error') {
        this.authError = message.code;
        return this.close(CLOSE_CODES.BAD_CREDENTIALS);
      }
      if (message.id !== undefined && this.calls.has(message.id)) {
        const call = this.calls.get(message.id);
        this.calls.delete(message.id);
        clearTimeout(call.timer);
        if (message.error) call.reject(new RelayRpcError(message.error.code, message.error.message, message.error.data));
        else call.resolve(message.result);
        return;
      }
      if (message.method) this.onNotification(message.method, message.params);
    } catch {
      this.close(CLOSE_CODES.PROTOCOL_ERROR);
    }
  }

  closeError() {
    return new RelayRpcError(this.authError || this.closeCode || 'CLOSED', `connection closed (${this.closeCode ?? '?'})`);
  }

  finish(code, reason) {
    if (this.status === 'closed') return;
    clearTimeout(this.handshakeTimer);
    this.closeCode = code;
    this.setStatus('closed', { code, reason, authError: this.authError });
    const error = this.closeError();
    this.readyWaiters.splice(0).forEach(({ reject }) => reject(error));
    for (const call of this.calls.values()) {
      clearTimeout(call.timer);
      call.reject(error);
    }
    this.calls.clear();
  }
}
