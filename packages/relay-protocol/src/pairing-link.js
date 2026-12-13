// Pairing link carried by the desktop QR code (plan §6.2). Everything lives in
// the URL fragment, so the relay never receives the pairing code.
import { fromBase64Url, fromUtf8, toBase64Url, utf8 } from './encoding.js';
import { APP_PATH, normalizeRelayOrigin } from './frames.js';
import { hostIdFromPublicKey } from './e2ee.js';
import { PROTOCOL_VERSION } from './limits.js';

export const PAIR_FRAGMENT_KEY = 'pair';

export const buildPairingLink = ({ relayOrigin, hostId, hostLabel, hostPublicKey, inviteToken, pairingCode, expiresAt }) => {
  const origin = normalizeRelayOrigin(relayOrigin);
  const offer = { v: PROTOCOL_VERSION, r: origin, h: hostId, hl: hostLabel, k: hostPublicKey, i: inviteToken, c: pairingCode, e: expiresAt };
  return `${origin}${APP_PATH}#${PAIR_FRAGMENT_KEY}=${toBase64Url(utf8(JSON.stringify(offer)))}`;
};

/**
 * Parse and validate a pairing link or bare fragment. Throws with a stable
 * code: PAIR_MALFORMED, PAIR_VERSION, PAIR_HOST_MISMATCH, PAIR_EXPIRED.
 */
export const parsePairingLink = (input, { now = Date.now() } = {}) => {
  const text = String(input ?? '');
  const hashIndex = text.indexOf('#');
  const fragment = hashIndex >= 0 ? text.slice(hashIndex + 1) : text;
  const params = new URLSearchParams(fragment);
  const encoded = params.get(PAIR_FRAGMENT_KEY);
  if (!encoded) throw new Error('PAIR_MALFORMED');
  let offer;
  try {
    offer = JSON.parse(fromUtf8(fromBase64Url(encoded)));
  } catch {
    throw new Error('PAIR_MALFORMED');
  }
  if (!offer || typeof offer !== 'object') throw new Error('PAIR_MALFORMED');
  if (offer.v !== PROTOCOL_VERSION) throw new Error('PAIR_VERSION');
  for (const key of ['r', 'h', 'k', 'i', 'c']) {
    if (typeof offer[key] !== 'string' || !offer[key]) throw new Error('PAIR_MALFORMED');
  }
  if (typeof offer.e !== 'number') throw new Error('PAIR_MALFORMED');
  let derived;
  try {
    derived = hostIdFromPublicKey(offer.k);
  } catch {
    throw new Error('PAIR_MALFORMED');
  }
  if (derived !== offer.h) throw new Error('PAIR_HOST_MISMATCH');
  if (offer.e <= now) throw new Error('PAIR_EXPIRED');
  return {
    relayOrigin: normalizeRelayOrigin(offer.r),
    hostId: offer.h,
    hostLabel: typeof offer.hl === 'string' ? offer.hl : '',
    hostPublicKey: offer.k,
    inviteToken: offer.i,
    pairingCode: offer.c,
    expiresAt: offer.e,
  };
};
