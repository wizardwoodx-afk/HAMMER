/**
 * SelfImpulse Enterprise Agent Platform
 * src/security/crypto/hash.ts
 *
 * Hashing primitives shared by the audit hash-chain, integrity checks and
 * credential binding. Everything uses Node's built-in crypto (FIPS-vetted
 * implementations); no third-party crypto is ever linked into the platform.
 *
 * Security properties guaranteed here:
 *   - SHA-256 for content addressing (audit chain, artifact checksums)
 *   - HMAC-SHA-256 for keyed integrity (SIEM export auth, token binding)
 *   - Constant-time equality for ALL secret comparisons (no timing leaks)
 *   - Canonical JSON so hash inputs are deterministic across platforms
 */

import { createHash, createHmac, timingSafeEqual, randomBytes } from 'node:crypto';

/** Hex-encoded SHA-256 digest of a UTF-8 string. */
export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

/** Hex-encoded SHA-256 digest of arbitrary binary data. */
export function sha256Bytes(input: Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

/** Hex-encoded HMAC-SHA-256 under a secret key. */
export function hmacSha256Hex(key: Uint8Array, input: string): string {
  return createHmac('sha256', key).update(input, 'utf8').digest('hex');
}

/**
 * Constant-time string comparison. Prevents timing side-channels when
 * comparing tokens, hashes or credential ids. Two strings of different
 * lengths return false without revealing which prefix matched.
 */
export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

/** Cryptographically secure random bytes as hex. */
export function randomHex(byteLength: number): string {
  return randomBytes(byteLength).toString('hex');
}

/**
 * Canonical JSON: object keys sorted recursively, no insignificant
 * whitespace, deterministic number formatting. Required so that
 * hash-chained audit records verify identically on every machine.
 */
export function canonicalJson(value: unknown): string {
  return serializeCanonical(value);
}

function serializeCanonical(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Non-finite number in canonical JSON');
    return String(value);
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return '[' + value.map((v) => serializeCanonical(v)).join(',') + ']';
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + serializeCanonical(v)).join(',') + '}';
  }
  throw new Error('Unsupported canonical JSON value: ' + typeof value);
}

/**
 * Key derivation for wrapping keys from a passphrase / seed secret.
 * HKDF-style extract-and-expand using HMAC-SHA-256 (RFC 5869).
 */
export function hkdfSha256(ikm: Uint8Array, salt: Uint8Array, info: string, lengthBytes: number): Uint8Array {
  // Extract
  const prk = createHmac('sha256', Buffer.from(salt)).update(Buffer.from(ikm)).digest();
  // Expand
  const blocks: Buffer[] = [];
  let previous: Buffer = Buffer.alloc(0);
  let counter = 1;
  let total = 0;
  while (total < lengthBytes) {
    const input = Buffer.concat([
      previous,
      Buffer.from(info, 'utf8'),
      Buffer.from([counter]),
    ]);
    previous = createHmac('sha256', prk).update(input).digest();
    blocks.push(previous);
    total += previous.length;
    counter += 1;
    if (counter > 255) throw new Error('HKDF output too long');
  }
  return Buffer.concat(blocks).subarray(0, lengthBytes);
}

/** Byte length of a UTF-8 string without allocating the encoding twice. */
export function utf8ByteLength(input: string): number {
  return Buffer.byteLength(input, 'utf8');
}

/**
 * Content-addressed id: 'sha256:<first 16 hex chars>' — stable across runs.
 */
export function contentId(input: string): string {
  return 'sha256:' + sha256Hex(input).slice(0, 16);
}
