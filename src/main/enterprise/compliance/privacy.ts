/**
 * SelfImpulse Enterprise Agent Platform
 * src/compliance/privacy.ts
 *
 * Privacy primitives that preserve as much utility as the data allows:
 *
 *   - Format-preserving masking keeps the length and the separators of a
 *     value, so fixed-width logs, card groupings and IBAN blocks stay
 *     readable while the identifying characters are replaced.
 *   - Keyed pseudonymization maps a value to a stable token under an HMAC,
 *     so records about the same subject still join across stores without
 *     the subject being recoverable from the token alone.
 *
 * Detection is deliberately NOT implemented here: callers feed spans from
 * the existing DLP detectors into `redactSpansPreservingFormat`, so there is
 * exactly one place that decides what is sensitive and one place that
 * decides how it is masked.
 */

import { createHmac } from 'node:crypto';
import { ComplianceError } from './errors.js';

// ---------------------------------------------------------------------------
// Format-preserving masking
// ---------------------------------------------------------------------------

/** Characters that carry a value's shape rather than its content. */
const SEPARATORS = new Set([' ', '\t', '-', '_', '.', '/', ':', '@', '+', '(', ')']);

export interface FormatPreservingMaskOptions {
  /** Leading characters to keep visible (default 0). */
  keepFirst?: number;
  /** Trailing characters to keep visible (default 4). */
  keepLast?: number;
  /** Single-code-point replacement character (default `•`). */
  maskChar?: string;
  /** Keep separators (space, dash, dot, slash, colon, …) visible (default true). */
  preserveSeparators?: boolean;
}

/**
 * Mask a value without changing its UTF-16 length: every masked character
 * becomes `maskChar` repeated to that character's own length, and separator
 * characters are kept by default. The head and tail budgets count only
 * maskable characters, and if the budgets would cover the whole value the
 * whole value is masked instead of leaking it back unchanged.
 */
export function maskFormatPreserving(value: string, options: FormatPreservingMaskOptions = {}): string {
  const keepFirst = options.keepFirst ?? 0;
  const keepLast = options.keepLast ?? 4;
  const maskChar = options.maskChar ?? '\u2022';
  const preserveSeparators = options.preserveSeparators ?? true;
  if (!Number.isSafeInteger(keepFirst) || keepFirst < 0) {
    throw new ComplianceError('mask-invalid-options', 'keepFirst must be a non-negative safe integer', {
      field: 'keepFirst',
    });
  }
  if (!Number.isSafeInteger(keepLast) || keepLast < 0) {
    throw new ComplianceError('mask-invalid-options', 'keepLast must be a non-negative safe integer', {
      field: 'keepLast',
    });
  }
  if (typeof maskChar !== 'string' || Array.from(maskChar).length !== 1) {
    throw new ComplianceError('mask-invalid-options', 'maskChar must be exactly one code point', {
      field: 'maskChar',
    });
  }
  if (typeof value !== 'string' || value.length === 0) return value;

  const chars = Array.from(value);
  const maskable = chars.map((char) => !(preserveSeparators && SEPARATORS.has(char)));
  const maskableCount = maskable.filter(Boolean).length;
  if (maskableCount === 0) return value;

  // Never hand the whole value back: if the keep budgets cover everything,
  // mask everything.
  const keepAll = keepFirst + keepLast >= maskableCount;
  const kept = new Set<number>();
  if (!keepAll) {
    let budget = keepFirst;
    for (let index = 0; index < chars.length && budget > 0; index += 1) {
      if (maskable[index]) {
        kept.add(index);
        budget -= 1;
      }
    }
    budget = keepLast;
    for (let index = chars.length - 1; index >= 0 && budget > 0; index -= 1) {
      if (maskable[index] && !kept.has(index)) {
        kept.add(index);
        budget -= 1;
      }
    }
  }
  return chars
    .map((char, index) => (maskable[index] && !kept.has(index) ? maskChar.repeat(char.length) : char))
    .join('');
}

/** A detected range over a text, in the shape every DLP engine reports. */
export interface TextSpan {
  readonly start: number;
  readonly end: number;
}

/**
 * Mask pre-detected spans in one pass. Spans must be sorted, non-overlapping
 * and inside the text; anything else is rejected rather than silently
 * shifting every later offset.
 */
export function redactSpansPreservingFormat(
  text: string,
  spans: readonly TextSpan[],
  options: FormatPreservingMaskOptions = {},
): string {
  let cursor = 0;
  let output = '';
  for (const span of spans) {
    if (
      !Number.isSafeInteger(span.start) ||
      !Number.isSafeInteger(span.end) ||
      span.start < cursor ||
      span.end <= span.start ||
      span.end > text.length
    ) {
      throw new ComplianceError('mask-invalid-spans', 'spans must be sorted, non-overlapping and within the text', {
        start: span.start,
        end: span.end,
      });
    }
    output += text.slice(cursor, span.start);
    output += maskFormatPreserving(text.slice(span.start, span.end), options);
    cursor = span.end;
  }
  return output + text.slice(cursor);
}

// ---------------------------------------------------------------------------
// Keyed pseudonymization
// ---------------------------------------------------------------------------

/** Default MAC domain; changing it changes every derived token. */
const PSEUDONYM_DOMAIN = 'selfimpulse.privacytoken.v1';

export interface PseudonymizeOptions {
  /**
   * Purpose/namespace mixed into the MAC. The same value under two domains
   * yields two unlinkable tokens, so a token from one workflow cannot be
   * replayed as a join key in another.
   */
  domain?: string;
  /** Digest encoding (default `hex`). */
  encoding?: 'hex' | 'base64url';
  /** Number of encoded characters to keep (default 16, min 8). */
  length?: number;
  /** Prefix for the token, e.g. `user` -> `user-1f3c…`. */
  prefix?: string;
  /** Fold case before hashing (emails, IBANs, domains). */
  caseInsensitive?: boolean;
}

/**
 * HMAC-SHA256(token) under `key`, domain-separated and truncated. Stable for
 * the same (key, domain, value) triple and computationally unlinkable
 * without the key.
 */
export function pseudonymize(value: string, key: string | Uint8Array, options: PseudonymizeOptions = {}): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ComplianceError('pseudonym-invalid-input', 'value must be a non-empty string', { field: 'value' });
  }
  if ((typeof key === 'string' && key.length === 0) || (key instanceof Uint8Array && key.length === 0)) {
    throw new ComplianceError('pseudonym-invalid-input', 'key must not be empty', { field: 'key' });
  }
  const domain = options.domain ?? PSEUDONYM_DOMAIN;
  if (typeof domain !== 'string' || domain.length === 0 || domain.includes('\u0000')) {
    throw new ComplianceError('pseudonym-invalid-input', 'domain must be a non-empty string without NUL', {
      field: 'domain',
    });
  }
  const encoding = options.encoding ?? 'hex';
  if (encoding !== 'hex' && encoding !== 'base64url') {
    throw new ComplianceError('pseudonym-invalid-input', 'encoding must be hex or base64url', {
      field: 'encoding',
    });
  }
  const length = options.length ?? 16;
  if (!Number.isSafeInteger(length) || length < 8 || length > (encoding === 'hex' ? 64 : 43)) {
    throw new ComplianceError('pseudonym-invalid-input', 'length is out of range for the encoding', {
      field: 'length',
    });
  }
  if (options.prefix !== undefined && (typeof options.prefix !== 'string' || options.prefix.length === 0)) {
    throw new ComplianceError('pseudonym-invalid-input', 'prefix must be a non-empty string', { field: 'prefix' });
  }
  const normalized = options.caseInsensitive === true ? value.toLowerCase() : value;
  const digest = createHmac('sha256', key)
    .update(domain, 'utf8')
    .update('\u0000', 'utf8')
    .update(normalized, 'utf8')
    .digest(encoding);
  const token = digest.slice(0, length);
  return options.prefix !== undefined ? `${options.prefix}-${token}` : token;
}

export interface PseudonymizeEmailOptions {
  /** MAC domain (defaults to the email namespace). */
  domain?: string;
  /** Digest encoding (default `hex`). */
  encoding?: 'hex' | 'base64url';
  /** Number of encoded characters to keep (default 16, min 8). */
  length?: number;
  /** Keep the real domain instead of replacing it (default false). */
  keepDomain?: boolean;
  /** Replacement domain when the real one is dropped (default `redacted.invalid`). */
  replacementDomain?: string;
  /** Fold the local part's case before hashing (default true). */
  caseInsensitive?: boolean;
}

/**
 * Stable pseudonym for an email address: the local part becomes
 * `user-<token>`, the domain is dropped (or kept on request). The local part
 * is never recoverable from the token without the key.
 */
export function pseudonymizeEmail(
  email: string,
  key: string | Uint8Array,
  options: PseudonymizeEmailOptions = {},
): string {
  if (typeof email !== 'string') {
    throw new ComplianceError('pseudonym-invalid-input', 'email must be a string', { field: 'email' });
  }
  const at = email.lastIndexOf('@');
  if (at <= 0 || at === email.length - 1) {
    throw new ComplianceError('pseudonym-invalid-input', 'not an email address', { field: 'email' });
  }
  const domain = options.keepDomain ? email.slice(at + 1) : (options.replacementDomain ?? 'redacted.invalid');
  const token = pseudonymize(email.slice(0, at), key, {
    domain: options.domain ?? 'selfimpulse.privacytoken.email.v1',
    encoding: options.encoding,
    length: options.length,
    caseInsensitive: options.caseInsensitive ?? true,
  });
  return `user-${token}@${domain}`;
}

/**
 * Opaque, stable subject reference for erasure ledgers and audit entries.
 * The raw subject id never has to be written down.
 */
export function subjectReference(subjectId: string, key: string | Uint8Array): string {
  return `subj-${pseudonymize(subjectId, key, { domain: 'selfimpulse.privacytoken.subject.v1', length: 24 })}`;
}
