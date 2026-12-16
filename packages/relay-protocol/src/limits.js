// Protocol limits shared by relay, desktop host and clients (plan §6.1).
export const PROTOCOL_VERSION = 1;
export const MAX_FRAME_BYTES = 1024 * 1024;
export const MAX_RPC_PLAINTEXT_BYTES = 512 * 1024;
export const MAX_DEVICE_CONNECTIONS_PER_HOST = 8;
export const INVITE_TTL_MS = 10 * 60 * 1000;
export const INVITE_MAX_ATTEMPTS = 5;
export const UNAUTHENTICATED_TIMEOUT_MS = 5000;
export const PING_INTERVAL_MS = 20 * 1000;
export const DEAD_PEER_TIMEOUT_MS = 60 * 1000;
export const MAX_SEND_BUFFER_BYTES = 4 * 1024 * 1024;
export const SUPERSEDED_BACKOFF_MS = 60 * 1000;
export const DEFAULT_EVENT_PAGE_LIMIT = 100;
