import type { HermesBotProfile, HermesBotSession, HermesPlatform } from '@/lib/hermes-ipc';

export const INSTALLING = new Set(['checking', 'downloading', 'verifying', 'extracting', 'health_check', 'verifying_final', 'activating']);
export const TRANSITIONING = new Set(['starting', 'stopping', 'configuring', 'reconnecting']);
export const SETUP_CANCELLABLE = new Set(['generating', 'waiting']);
export const SETUP_WAIT_MS = 300_000;

const SETUP_ERROR_KEYS = new Map([
  ['setup_request_failed', 'hermes.scanRequestFailed'],
  ['setup_invalid_response', 'hermes.scanInvalidResponse'],
  ['setup_invalid_credentials', 'hermes.scanInvalidCredentials'],
  ['setup_connection_failed', 'hermes.scanConnectionFailed'],
  ['setup_pairing_failed', 'hermes.scanPairingFailed'],
  ['setup_not_supported', 'hermes.scanNotSupported'],
  ['setup_expired', 'hermes.scanExpired'],
  ['setup_busy_retry', 'hermes.scanBusyRetry'],
  ['setup_already_connecting', 'hermes.scanAlreadyConnecting'],
]);

const HERMES_ERROR_CODES = new Set([
  'route_authority_changed',
  'route_not_found',
  'pairing_expired',
  'pairing_not_found',
  'workspace_not_authorized',
  'hermes_concrete_model_required',
  'hermes_oauth_not_supported',
  'hermes_env_missing_auth',
  'hermes_env_not_found',
  'hermes_env_disabled',
  'hermes_model_env_required',
  'hermes_handoff_not_ready',
  'session_not_found',
  'confirmation_expired',
  'confirmation_not_found',
  'ambiguous_confirmation',
  'channel_not_configured',
  'channel_already_running',
  'runtime_not_installed',
  'runtime_busy',
  'delivery_not_retryable',
  'delivery_not_found',
  'challenge_required',
  'runtime_id_required',
  'text_required',
  'cwd_required',
  'invalid_cwd',
]);

const LEGACY_OPERATION_DETAIL_KEYS = new Map([
  ['Waiting for chat confirmation', 'hermes.opWaitingConfirmation'],
  ['Confirmation cancelled', 'hermes.opCancelled'],
  ['Confirmation expired', 'hermes.opExpired'],
  ['Submitting to CCEM session', 'hermes.opSubmitting'],
  ['Submitted to CCEM session', 'hermes.opSubmitted'],
  ['Submission failed', 'hermes.opFailed'],
]);

export function timestamp(value: string | number): number {
  return typeof value === 'number' ? (value < 1e12 ? value * 1000 : value) : Date.parse(value);
}

export function errorText(error: unknown, secrets: string[] = []): string {
  let message = typeof error === 'string' ? error
    : error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error);
  for (const secret of secrets.filter(Boolean)) message = message.split(secret).join('••••••');
  return message;
}

export function localizeHermesError(error: unknown, t: (key: string) => string, secrets: string[] = []): string {
  const raw = errorText(error, secrets);
  const code = raw.trim();
  if (code === 'hermes_native_tools_update_required') return t('hermes.nativeToolsUpdateRequired');
  if (code === 'pairing_rate_limited') return t('hermes.pairingRateLimited');
  if (HERMES_ERROR_CODES.has(code)) {
    return t(`hermes.error_${code}`);
  }
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && HERMES_ERROR_CODES.has(error.code)) {
    const key = `hermes.error_${error.code}`;
    const translated = t(key);
    if (translated !== key) return translated;
  }
  return raw;
}

export function localizeOperationDetail(detail: string, t: (key: string) => string): string {
  const key = LEGACY_OPERATION_DETAIL_KEYS.get(detail.trim());
  if (!key) return detail;
  const translated = t(key);
  return translated === key ? detail : translated;
}

export function fieldDisplayLabel(field: { key: string; label: string }, t: (key: string) => string): string {
  const key = `hermes.field_${field.key}`;
  const translated = t(key);
  return translated !== key ? translated : (field.label || field.key);
}

export function formatPairedUser(userName: string | null | undefined, userId: string): string {
  const shortId = userId.length > 18 ? `${userId.slice(0, 8)}…${userId.slice(-4)}` : userId;
  const cleanName = userName?.trim();
  return cleanName ? `${cleanName} (${shortId})` : shortId;
}

export function hermesSessionKey(session: HermesBotSession): string {
  return session.kind === 'chat' ? `chat:${session.routeId}:${session.generation}:${session.id}` : `task:${session.id}`;
}

export function hermesSessionTitle(session: HermesBotSession, t: (key: string) => string): string {
  return session.title?.trim() || t(session.kind === 'chat' ? 'hermes.untitledChat' : 'hermes.untitledSession');
}

export function setupErrorKey(error: unknown): string {
  return SETUP_ERROR_KEYS.get(errorText(error).trim()) ?? 'hermes.scanError';
}

export function platformAvailabilityKey(platform: HermesPlatform): string | null {
  if (platform.unavailableReason === 'integration_unsupported' || !platform.strictSend) return 'hermes.platformUnsupported';
  if (platform.unavailableReason === 'dependency_missing') return 'hermes.platformDependenciesMissing';
  if (!platform.available) return 'hermes.platformUnavailable';
  return null;
}

export function platformDisplayName(id: string, label: string | undefined, t: (key: string) => string): string {
  if (id === 'wecom') return t('hermes.platformWecom');
  if (id === 'feishu') return t('hermes.platformFeishu');
  return label || id;
}

const AVATAR_DATA_URL_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]{16,}$/;

export function safeAvatarDataUrl(value?: string | null): string | null {
  if (!value || value.length > 32768) return null;
  const trimmed = value.trim();
  return AVATAR_DATA_URL_RE.test(trimmed) ? trimmed : null;
}

export function safeBotOpenUrl(platform: string, value?: string | null): string | null {
  if (!value || value.length > 512) return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) return null;
  if (platform === 'telegram') {
    return url.hostname === 't.me' && !url.search && /^\/[A-Za-z0-9_]{5,32}$/.test(url.pathname) ? url.href : null;
  }
  if (platform === 'feishu') {
    const appId = url.searchParams.get('appId') ?? '';
    return (url.hostname === 'applink.feishu.cn' || url.hostname === 'applink.larksuite.com')
      && url.pathname === '/client/bot/open'
      && [...url.searchParams.keys()].length === 1
      && /^[A-Za-z0-9_-]{4,64}$/.test(appId)
      ? url.href : null;
  }
  if (platform === 'discord') {
    return url.hostname === 'discord.com' && !url.search && /^\/users\/[0-9]{5,30}$/.test(url.pathname) ? url.href : null;
  }
  if (platform === 'slack') {
    return url.hostname === 'app.slack.com' && !url.search && /^\/client\/[A-Z0-9]{5,24}\/[A-Z0-9]{5,24}$/.test(url.pathname) ? url.href : null;
  }
  return null;
}

export function hasCustomConnectionLabel(
  connection: { label: string; platform: string },
  platformLabel?: string,
): boolean {
  const clean = connection.label?.trim();
  return Boolean(clean && clean !== connection.platform && clean !== platformLabel);
}

export function connectionDisplayName(
  connection: { label: string; platform: string; botProfile?: HermesBotProfile | null },
  platformLabel: string | undefined,
  t: (key: string) => string,
): string {
  if (hasCustomConnectionLabel(connection, platformLabel)) return connection.label.trim();
  const botName = connection.botProfile?.name?.trim();
  if (botName) return botName;
  return platformDisplayName(connection.platform, platformLabel, t);
}

/** Activity rows are plain text; drop the Markdown marks a reply is written with. */
export function plainText(text: string): string {
  return text.replace(/^\s*(?:#+|>)\s*/gm, '').replace(/\*\*|`/g, '');
}
