// Hand-written types for the plain-ESM protocol package (no build step, so the
// Node relay can import it directly and `pnpm verify` needs no extra ordering).
export declare const PROTOCOL_VERSION: 1;
export declare const MAX_FRAME_BYTES: number;
export declare const MAX_RPC_PLAINTEXT_BYTES: number;
export declare const MAX_DEVICE_CONNECTIONS_PER_HOST: number;
export declare const INVITE_TTL_MS: number;
export declare const INVITE_MAX_ATTEMPTS: number;
export declare const UNAUTHENTICATED_TIMEOUT_MS: number;
export declare const PING_INTERVAL_MS: number;
export declare const DEAD_PEER_TIMEOUT_MS: number;
export declare const MAX_SEND_BUFFER_BYTES: number;
export declare const SUPERSEDED_BACKOFF_MS: number;
export declare const DEFAULT_EVENT_PAGE_LIMIT: number;

export declare function utf8(value: string): Uint8Array;
export declare function fromUtf8(bytes: Uint8Array): string;
export declare function concatBytes(...parts: Uint8Array[]): Uint8Array;
export declare function toBase64Url(bytes: Uint8Array): string;
export declare function fromBase64Url(value: string): Uint8Array;
export declare function fixedBytes(value: string, length: number, label: string): Uint8Array;
export declare function constantTimeEqual(a: Uint8Array | string, b: Uint8Array | string): boolean;

export declare const CLOSE_CODES: Readonly<{
  NORMAL: 1000;
  BAD_CREDENTIALS: 4401;
  DEVICE_REVOKED: 4403;
  HOST_OFFLINE: 4404;
  PEER_GONE: 4408;
  SUPERSEDED: 4409;
  FRAME_TOO_LARGE: 4413;
  RATE_LIMITED: 4429;
  PROTOCOL_ERROR: 4400;
}>;
export declare const HOST_PATH: '/v1/host';
export declare const CLIENT_PATH: '/v1/client';
export declare const APP_PATH: '/app/';
export declare const HOST_HEADERS: Readonly<{ hostKey: string; hostLabel: string; protocol: string }>;
export declare const RELAY_TO_HOST: readonly string[];
export declare const HOST_TO_RELAY: readonly string[];
export declare const CLIENT_TO_RELAY: readonly string[];
export declare const RELAY_TO_CLIENT: readonly string[];
export interface Frame {
  t: string;
  [key: string]: unknown;
}
export declare function encodeFrame(frame: Frame): string;
export declare function parseFrame(
  raw: unknown,
  allowedTypes?: readonly string[],
): { ok: true; frame: Frame } | { ok: false; code: number; reason: string };
export declare function normalizeRelayOrigin(value: string): string;
export declare function relayWebSocketUrl(relayOrigin: string, path: string): string;

export interface KeyPair {
  secretKey: Uint8Array;
  publicKey: Uint8Array;
}
export interface HelloMessage {
  t: 'hello';
  v: 1;
  de: string;
  ds: string;
  n: string;
}
export interface ReadyMessage {
  t: 'ready';
  v: 1;
  he: string;
  n: string;
}
export interface PendingHandshake {
  deviceStatic: KeyPair;
  deviceEphemeral: KeyPair;
  deviceNonce: Uint8Array;
}
export declare class SecureChannel {
  readonly th: Uint8Array;
  sendCounter: number;
  receiveCounter: number;
  failed: boolean;
  constructor(init: { th: Uint8Array; sendKey: Uint8Array; receiveKey: Uint8Array });
  sealBytes(plaintext: Uint8Array): Uint8Array;
  openBytes(ciphertext: Uint8Array): Uint8Array;
  seal(message: unknown): string;
  open<T = unknown>(sealed: unknown): T;
}
export declare const TRANSCRIPT_LABEL: string;
export declare const KEY_INFO: string;
export declare const HOST_PROOF_LABEL: string;
export declare const NONCE_BYTES: number;
export declare function generateKeyPair(secretKey?: Uint8Array): KeyPair;
export declare function randomNonce(): Uint8Array;
export declare function randomToken(bytes?: number): string;
export declare function hostIdFromPublicKey(publicKey: Uint8Array | string): string;
export declare function counterNonce(counter: number): Uint8Array;
export declare function createDeviceHello(input: {
  deviceStatic: KeyPair;
  deviceEphemeral?: KeyPair;
  deviceNonce?: Uint8Array;
}): { hello: HelloMessage; pending: PendingHandshake };
export declare function hostAcceptHello(input: {
  hostStatic: KeyPair;
  hello: unknown;
  hostEphemeral?: KeyPair;
  hostNonce?: Uint8Array;
}): { ready: ReadyMessage; devicePublicKey: string; channel: SecureChannel };
export declare function deviceCompleteHandshake(input: {
  pending: PendingHandshake;
  ready: unknown;
  hostStaticPublic: Uint8Array | string;
}): SecureChannel;
export declare function computeHostProof(input: {
  hostSecretKey: Uint8Array;
  relayEphemeralPublic: Uint8Array;
  nonce: Uint8Array;
  relayOrigin: string;
}): string;
export declare function verifyHostProof(input: {
  relayEphemeralSecret: Uint8Array;
  hostPublicKey: Uint8Array;
  nonce: Uint8Array;
  relayOrigin: string;
  proof: string;
}): boolean;

export interface PairingOffer {
  relayOrigin: string;
  hostId: string;
  hostLabel: string;
  hostPublicKey: string;
  inviteToken: string;
  pairingCode: string;
  expiresAt: number;
}
export declare const PAIR_FRAGMENT_KEY: 'pair';
export declare function buildPairingLink(offer: PairingOffer): string;
export declare function parsePairingLink(input: string, options?: { now?: number }): PairingOffer;

export type DeviceClientStatus = 'idle' | 'connecting' | 'waiting-host' | 'handshaking' | 'ready' | 'closed';
export interface DeviceCredentials {
  deviceId: string;
  deviceSecret: string;
}
export declare class RelayRpcError extends Error {
  code: string | number;
  data?: unknown;
  constructor(code: string | number, message: string, data?: unknown);
}
export declare class RelayDeviceClient {
  status: DeviceClientStatus;
  hostInfo: Record<string, unknown> | null;
  credentials: DeviceCredentials | null;
  closeCode?: number;
  authError?: string;
  constructor(options: {
    WebSocket?: unknown;
    relayOrigin: string;
    hostId: string;
    hostPublicKey: string;
    deviceKey: KeyPair;
    credentials?: DeviceCredentials | null;
    invite?: { inviteToken: string; pairingCode: string; label: string } | null;
    onStatus?: (status: DeviceClientStatus, detail?: unknown) => void;
    onNotification?: (method: string, params: unknown) => void;
    onPaired?: (credentials: DeviceCredentials, hostInfo: Record<string, unknown>) => void;
  });
  connect(): this;
  ready(): Promise<Record<string, unknown>>;
  call<T = unknown>(method: string, params?: Record<string, unknown>, options?: { timeoutMs?: number }): Promise<T>;
  close(code?: number): void;
  /** VAPID public key advertised by the relay on resume (null when push is off). */
  pushKey: string | null;
  setPushSubscription(subscription: { endpoint: string; keys: { p256dh: string; auth: string } } | null): Promise<boolean>;
}
