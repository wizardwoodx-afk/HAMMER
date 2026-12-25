// Inbound webhook verification and replay protection.
//
// Verification is side-effect free and compares signatures in constant time.
// The replay guard keeps raw-body fingerprints inside a bounded window; the
// caller owns persistence and secret resolution. No transport is involved.

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Millis } from './types';

export type SignatureScheme = 'hex_hmac_sha256' | 'sha256_prefix' | 'v1_timestamped';

export const SIGNATURE_HEADERS: Readonly<Record<SignatureScheme, readonly string[]>> = Object.freeze({
  hex_hmac_sha256: ['x-signature', 'x-signature-v2'],
  sha256_prefix: ['x-signature-256'],
  v1_timestamped: ['x-webhook-signature'],
});

export const DEFAULT_REPLAY_WINDOW_MS = 5 * 60_000;
export const DEFAULT_MAX_BODY_BYTES = 256 * 1024;

export interface SignatureInput {
  readonly scheme: SignatureScheme;
  readonly secret: string;
  readonly rawBody: string;
  readonly headerValue: string | null;
  readonly timestampHeader?: string | null;
  readonly now: Millis;
  readonly maxSkewMs?: number;
}

export interface SignatureResult {
  readonly valid: boolean;
  readonly reason: string;
  /** SHA-256 fingerprint of the raw body, used for replay detection. */
  readonly fingerprint: string | null;
}

/** Verify a signature over the raw body with constant-time comparison. */
export function verifyWebhookSignature(input: SignatureInput): SignatureResult {
  const fingerprint = createHash('sha256').update(input.rawBody).digest('hex');
  if (input.headerValue === null || input.headerValue.length === 0) {
    return { valid: false, reason: 'missing signature header', fingerprint };
  }

  if (input.scheme === 'v1_timestamped') {
    const timestamp = input.timestampHeader ?? null;
    if (timestamp === null) {
      return { valid: false, reason: 'missing timestamp header', fingerprint };
    }
    const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(timestamp.trim());
    if (match === null) return { valid: false, reason: 'malformed v1 signature', fingerprint };
    const tsSeconds = Number(match[1]);
    const maxSkew = input.maxSkewMs ?? DEFAULT_REPLAY_WINDOW_MS;
    if (Math.abs(input.now - tsSeconds * 1_000) > maxSkew) {
      return { valid: false, reason: 'timestamp outside replay window', fingerprint };
    }
    const expected = createHmac('sha256', input.secret)
      .update(`${match[1]}.${input.rawBody}`)
      .digest('hex');
    return compareHex(expected, match[2] ?? '', fingerprint, 'v1 signature');
  }

  const normalized = input.headerValue.trim().toLowerCase();
  const hex = normalized.startsWith('sha256=') ? normalized.slice(7) : normalized;
  if (!/^[0-9a-f]{64}$/.test(hex)) {
    return { valid: false, reason: 'signature is not sha256 hex', fingerprint };
  }
  const expected = createHmac('sha256', input.secret).update(input.rawBody).digest('hex');
  return compareHex(expected, hex, fingerprint, 'signature');
}

function compareHex(
  expectedHex: string,
  providedHex: string,
  fingerprint: string,
  successReason: string,
): SignatureResult {
  const expected = Buffer.from(expectedHex, 'hex');
  const provided = Buffer.from(providedHex, 'hex');
  const valid = expected.length === provided.length && timingSafeEqual(expected, provided);
  return {
    valid,
    reason: valid ? successReason : `${successReason} mismatch`,
    fingerprint,
  };
}

/** Bounded in-memory replay window over raw-body fingerprints. */
export class ReplayGuard {
  private readonly seen = new Map<string, Millis>();

  /** True when the fingerprint is new; records it on first sight. */
  accept(fingerprint: string, now: Millis, windowMs: number): boolean {
    this.prune(now, windowMs);
    const first = this.seen.get(fingerprint);
    if (first !== undefined && now - first < windowMs) return false;
    this.seen.set(fingerprint, now);
    return true;
  }

  private prune(now: Millis, windowMs: number): void {
    for (const [fingerprint, at] of this.seen) {
      if (now - at >= windowMs) this.seen.delete(fingerprint);
    }
  }

  get size(): number {
    return this.seen.size;
  }
}

function parseIpv4(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value < 0 || value > 255) return null;
    octets.push(value);
  }
  return octets;
}

/**
 * Validate an operator-configured relay host. Returns null when acceptable,
 * otherwise a denial reason. Link-local/unspecified literals and embedded
 * credentials are always rejected; name hosts must be fully qualified.
 */
export function validateHost(input: string): string | null {
  const host = input.trim().toLowerCase().replace(/\.$/, '');
  if (host.length === 0) return 'host is empty';
  if (host.length > 253) return 'host exceeds 253 characters';
  if (/[\s/\\@:]/.test(host) && !(host.startsWith('[') && host.endsWith(']'))) {
    return 'host contains forbidden characters';
  }
  const bare = host.replace(/^\[|\]$/g, '');
  const v4 = parseIpv4(bare);
  if (v4 !== null) {
    if (v4[0] === 169 && v4[1] === 254) return 'link-local IPv4 is blocked';
    if (v4[0] === 0) return 'unspecified IPv4 is blocked';
    return null;
  }
  if (/^[0-9a-f:]+$/.test(bare) && bare.includes(':')) {
    const groups = bare.split('::');
    if (groups.length > 2) return 'malformed IPv6 literal';
    if (groups[0]?.startsWith('fe80')) return 'IPv6 link-local is blocked';
    return null;
  }
  if (!bare.includes('.')) return 'single-label hostname is not allowed';
  return null;
}

/** Byte-accurate UTF-8 body size, used for request caps. */
export function bodyByteLength(body: string): number {
  return Buffer.byteLength(body, 'utf8');
}
