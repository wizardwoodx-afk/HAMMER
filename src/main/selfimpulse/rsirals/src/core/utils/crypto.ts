/**
 * Crypto helpers: sha256, HMAC signing, constant-time comparison, hex/base64
 * codecs. Wraps node:crypto behind pure functions so domain logic never
 * touches the raw API.
 */
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/** sha256 of a string or buffer, hex-encoded. */
export function sha256(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

/** sha256, first `bytes` bytes, hex-encoded (short content hashes). */
export function sha256Short(input: string | Uint8Array, bytes = 8): string {
  return createHash('sha256').update(input).digest('hex').slice(0, bytes * 2);
}

/** HMAC-SHA256 of `data` under `key`, hex-encoded. Used for audit chain signing. */
export function hmacSha256(key: string | Uint8Array, data: string | Uint8Array): string {
  return createHmac('sha256', key).update(data).digest('hex');
}

/** Constant-time string comparison (padded to equal length). */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) {
    // compare against self to keep timing uniform, then fail
    timingSafeEqual(ba, ba);
    return false;
  }
  return timingSafeEqual(ba, bb);
}

/** `n` cryptographically random bytes, hex-encoded. */
export function randomHex(bytes = 16): string {
  return randomBytes(bytes).toString('hex');
}

export function toHex(buf: Uint8Array): string {
  return Buffer.from(buf).toString('hex');
}

export function fromHex(hex: string): Uint8Array {
  return new Uint8Array(Buffer.from(hex, 'hex'));
}

export function toBase64(input: string | Uint8Array): string {
  return Buffer.from(typeof input === 'string' ? input : input).toString('base64');
}

export function fromBase64(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}
