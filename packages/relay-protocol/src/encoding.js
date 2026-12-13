const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export const utf8 = (value) => textEncoder.encode(value);
export const fromUtf8 = (bytes) => textDecoder.decode(bytes);

export const concatBytes = (...parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_LOOKUP = new Map([...B64_ALPHABET].map((ch, index) => [ch, index]));

/** RFC 4648 base64url without padding. Works in browsers and Node. */
export const toBase64Url = (bytes) => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += B64_ALPHABET[(triple >> 18) & 63] + B64_ALPHABET[(triple >> 12) & 63];
    if (i + 1 < bytes.length) out += B64_ALPHABET[(triple >> 6) & 63];
    if (i + 2 < bytes.length) out += B64_ALPHABET[triple & 63];
  }
  return out;
};

export const fromBase64Url = (value) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) {
    throw new Error('invalid base64url');
  }
  const out = new Uint8Array(Math.floor((value.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (const ch of value) {
    buffer = (buffer << 6) | B64_LOOKUP.get(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index++] = (buffer >> bits) & 0xff;
    }
  }
  return out;
};

export const fixedBytes = (value, length, label) => {
  const bytes = fromBase64Url(value);
  if (bytes.length !== length) throw new Error(`${label} must be ${length} bytes`);
  return bytes;
};

/** Constant-time comparison for equal-length byte arrays or strings. */
export const constantTimeEqual = (a, b) => {
  const left = typeof a === 'string' ? utf8(a) : a;
  const right = typeof b === 'string' ? utf8(b) : b;
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i];
  return diff === 0;
};
