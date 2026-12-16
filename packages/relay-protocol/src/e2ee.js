// End-to-end encryption between a paired device and a desktop host (plan §6.3).
// The relay only ever sees the hello/ready public values and ciphertext.
import { x25519 } from '@noble/curves/ed25519';
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { sha256 } from '@noble/hashes/sha2';
import { hkdf } from '@noble/hashes/hkdf';
import { hmac } from '@noble/hashes/hmac';
import { randomBytes } from '@noble/hashes/utils';
import {
  concatBytes,
  fixedBytes,
  fromUtf8,
  fromBase64Url,
  toBase64Url,
  utf8,
} from './encoding.js';
import { PROTOCOL_VERSION } from './limits.js';

export const TRANSCRIPT_LABEL = 'ccem-relay-e2ee/v1';
export const KEY_INFO = 'ccem/v1/keys';
export const HOST_PROOF_LABEL = 'ccem-relay-host-proof/v1';
export const NONCE_BYTES = 32;
const HOST_ID_BYTES = 16;

export const generateKeyPair = (secretKey = x25519.utils.randomPrivateKey()) => ({
  secretKey,
  publicKey: x25519.getPublicKey(secretKey),
});

export const randomNonce = () => randomBytes(NONCE_BYTES);
export const randomToken = (bytes = 16) => toBase64Url(randomBytes(bytes));

/** hostId = base64url(sha256(HS.pub)[0..16]) — never self-reported. */
export const hostIdFromPublicKey = (publicKey) => {
  const bytes = typeof publicKey === 'string' ? fixedBytes(publicKey, 32, 'host key') : publicKey;
  return toBase64Url(sha256(bytes).slice(0, HOST_ID_BYTES));
};

const dh = (secretKey, publicKey) => {
  const shared = x25519.getSharedSecret(secretKey, publicKey);
  if (shared.every((byte) => byte === 0)) throw new Error('E2EE_LOW_ORDER_POINT');
  return shared;
};

export const transcriptHash = ({ hostId, hostStatic, deviceStatic, deviceEphemeral, hostEphemeral, deviceNonce, hostNonce }) =>
  sha256(
    concatBytes(
      utf8(TRANSCRIPT_LABEL),
      utf8(hostId),
      hostStatic,
      deviceStatic,
      deviceEphemeral,
      hostEphemeral,
      deviceNonce,
      hostNonce,
    ),
  );

export const deriveKeys = ({ dh1, dh2, dh3, th }) => {
  const okm = hkdf(sha256, concatBytes(dh1, dh2, dh3), th, utf8(KEY_INFO), 64);
  return { deviceToHost: okm.slice(0, 32), hostToDevice: okm.slice(32, 64) };
};

/** 24-byte XChaCha nonce: 16 zero bytes followed by the big-endian u64 counter. */
export const counterNonce = (counter) => {
  const nonce = new Uint8Array(24);
  let value = BigInt(counter);
  for (let i = 23; i >= 16; i -= 1) {
    nonce[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return nonce;
};

/**
 * One direction-pair of a live E2EE channel. Counters are implicit and must
 * advance by exactly one: WebSocket delivery is ordered, so any gap, replay or
 * reorder is tampering and fails authentication.
 */
export class SecureChannel {
  constructor({ th, sendKey, receiveKey }) {
    this.th = th;
    this.sendKey = sendKey;
    this.receiveKey = receiveKey;
    this.sendCounter = 0;
    this.receiveCounter = 0;
    this.failed = false;
  }

  sealBytes(plaintext) {
    if (this.failed) throw new Error('E2EE_CHANNEL_FAILED');
    const nonce = counterNonce(this.sendCounter);
    this.sendCounter += 1;
    return xchacha20poly1305(this.sendKey, nonce, this.th).encrypt(plaintext);
  }

  openBytes(ciphertext) {
    if (this.failed) throw new Error('E2EE_CHANNEL_FAILED');
    const nonce = counterNonce(this.receiveCounter);
    try {
      const plaintext = xchacha20poly1305(this.receiveKey, nonce, this.th).decrypt(ciphertext);
      this.receiveCounter += 1;
      return plaintext;
    } catch {
      this.failed = true;
      throw new Error('E2EE_DECRYPT_FAILED');
    }
  }

  seal(message) {
    return toBase64Url(this.sealBytes(utf8(JSON.stringify(message))));
  }

  open(sealed) {
    if (typeof sealed !== 'string') throw new Error('E2EE_EXPECTED_CIPHERTEXT');
    return JSON.parse(fromUtf8(this.openBytes(fromBase64Url(sealed))));
  }
}

/** Device side, step 1: produce the plaintext hello for a new connection. */
export const createDeviceHello = ({ deviceStatic, deviceEphemeral = generateKeyPair(), deviceNonce = randomNonce() }) => ({
  hello: {
    t: 'hello',
    v: PROTOCOL_VERSION,
    de: toBase64Url(deviceEphemeral.publicKey),
    ds: toBase64Url(deviceStatic.publicKey),
    n: toBase64Url(deviceNonce),
  },
  pending: { deviceStatic, deviceEphemeral, deviceNonce },
});

/** Host side: accept a hello and produce ready + the established channel. */
export const hostAcceptHello = ({ hostStatic, hello, hostEphemeral = generateKeyPair(), hostNonce = randomNonce() }) => {
  if (!hello || hello.t !== 'hello' || hello.v !== PROTOCOL_VERSION) throw new Error('E2EE_BAD_HELLO');
  const deviceEphemeral = fixedBytes(hello.de, 32, 'de');
  const deviceStatic = fixedBytes(hello.ds, 32, 'ds');
  const deviceNonce = fixedBytes(hello.n, NONCE_BYTES, 'n');
  const hostId = hostIdFromPublicKey(hostStatic.publicKey);
  const th = transcriptHash({
    hostId,
    hostStatic: hostStatic.publicKey,
    deviceStatic,
    deviceEphemeral,
    hostEphemeral: hostEphemeral.publicKey,
    deviceNonce,
    hostNonce,
  });
  const keys = deriveKeys({
    dh1: dh(hostStatic.secretKey, deviceEphemeral),
    dh2: dh(hostEphemeral.secretKey, deviceEphemeral),
    dh3: dh(hostEphemeral.secretKey, deviceStatic),
    th,
  });
  return {
    ready: { t: 'ready', v: PROTOCOL_VERSION, he: toBase64Url(hostEphemeral.publicKey), n: toBase64Url(hostNonce) },
    devicePublicKey: hello.ds,
    channel: new SecureChannel({ th, sendKey: keys.hostToDevice, receiveKey: keys.deviceToHost }),
  };
};

/** Device side, step 2: finish with the host's ready, pinned to the QR host key. */
export const deviceCompleteHandshake = ({ pending, ready, hostStaticPublic }) => {
  if (!ready || ready.t !== 'ready' || ready.v !== PROTOCOL_VERSION) throw new Error('E2EE_BAD_READY');
  const hostStatic = typeof hostStaticPublic === 'string' ? fixedBytes(hostStaticPublic, 32, 'k') : hostStaticPublic;
  const hostEphemeral = fixedBytes(ready.he, 32, 'he');
  const hostNonce = fixedBytes(ready.n, NONCE_BYTES, 'n');
  const th = transcriptHash({
    hostId: hostIdFromPublicKey(hostStatic),
    hostStatic,
    deviceStatic: pending.deviceStatic.publicKey,
    deviceEphemeral: pending.deviceEphemeral.publicKey,
    hostEphemeral,
    deviceNonce: pending.deviceNonce,
    hostNonce,
  });
  const keys = deriveKeys({
    dh1: dh(pending.deviceEphemeral.secretKey, hostStatic),
    dh2: dh(pending.deviceEphemeral.secretKey, hostEphemeral),
    dh3: dh(pending.deviceStatic.secretKey, hostEphemeral),
    th,
  });
  return new SecureChannel({ th, sendKey: keys.deviceToHost, receiveKey: keys.hostToDevice });
};

const hostProofMessage = (nonce, relayOrigin) => concatBytes(utf8(HOST_PROOF_LABEL), nonce, utf8(relayOrigin));

/** Host proves possession of HS for the relay's challenge (plan §6.1). */
export const computeHostProof = ({ hostSecretKey, relayEphemeralPublic, nonce, relayOrigin }) =>
  toBase64Url(hmac(sha256, dh(hostSecretKey, relayEphemeralPublic), hostProofMessage(nonce, relayOrigin)));

export const verifyHostProof = ({ relayEphemeralSecret, hostPublicKey, nonce, relayOrigin, proof }) => {
  let expected;
  try {
    expected = hmac(sha256, dh(relayEphemeralSecret, hostPublicKey), hostProofMessage(nonce, relayOrigin));
  } catch {
    return false;
  }
  let actual;
  try {
    actual = fromBase64Url(proof);
  } catch {
    return false;
  }
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) diff |= expected[i] ^ actual[i];
  return diff === 0;
};
