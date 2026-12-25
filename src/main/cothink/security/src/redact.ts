/**
 * Structured secret redaction.
 *
 * `scrubSecrets` in the sanitizer handles flat text. This module handles
 * structures: it walks an arbitrary JSON-shaped value, scrubs every string,
 * and also redacts values stored under keys that name a secret (password,
 * token, api_key, ...). The result is safe to log, export, or attach to a
 * capsule. Fail-safe: a non-string secret is replaced wholesale.
 */

import { scrubSecrets } from './sanitizer.js'

/** Key fragments that mark a value as sensitive regardless of its content. */
const SENSITIVE_KEY_PATTERNS: readonly RegExp[] = [
  /password/iu,
  /passwd/iu,
  /secret/iu,
  /token/iu,
  /api[-_]?key/iu,
  /access[-_]?key/iu,
  /private[-_]?key/iu,
  /credential/iu,
  /authorization/iu,
  /bearer/iu,
  /cookie/iu,
  /session/iu,
  /otp/iu,
  /pin\b/iu
]

/** Whether a key name marks its value as a secret that must be replaced. */
export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(key))
}

export interface RedactOptions {
  /** Replacement string for redacted values. Default "[redacted]". */
  readonly placeholder?: string
  /** Maximum recursion depth. Default 12. */
  readonly maxDepth?: number
  /** Also scrub secret-looking substrings inside non-sensitive strings. Default true. */
  readonly scrubStrings?: boolean
}

const MAX_DEPTH_DEFAULT = 12

/**
 * Deep-redact a JSON-shaped value. Strings under sensitive keys are replaced
 * entirely; other strings are scrubbed for known secret formats. Arrays and
 * objects are walked recursively; anything else is returned unchanged.
 */
export function redact<T>(value: T, options: RedactOptions = {}): T {
  const placeholder = options.placeholder ?? '[redacted]'
  const scrub = options.scrubStrings !== false
  const maxDepth = options.maxDepth ?? MAX_DEPTH_DEFAULT
  return walk(value, 0, maxDepth, placeholder, scrub) as T
}

function walk(value: unknown, depth: number, maxDepth: number, placeholder: string, scrub: boolean): unknown {
  // Strings are scrubbed (not replaced) unless they sit under a sensitive key.
  if (typeof value === 'string') {
    return scrub ? scrubSecrets(value) : value
  }
  if (depth > maxDepth || value === null || typeof value !== 'object') {
    return value
  }
  if (Array.isArray(value)) {
    return value.slice(0, 10_000).map((item) => walk(item, depth + 1, maxDepth, placeholder, scrub))
  }
  const out: Record<string, unknown> = {}
  for (const [key, member] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveKey(key)) {
      // Replace the whole value; never try to partially preserve a secret.
      out[key] = placeholder
      continue
    }
    out[key] = walk(member, depth + 1, maxDepth, placeholder, scrub)
  }
  return out
}

/** A redacted string form of a value, safe to write to a log line. */
export function redactToString(value: unknown, options: RedactOptions = {}): string {
  const placeholder = options.placeholder ?? '[redacted]'
  let json: string
  try {
    json = JSON.stringify(redact(value, options)) ?? String(value)
  } catch {
    return placeholder
  }
  // Final belt-and-braces: scrub the serialized form too.
  return scrubSecrets(json)
}

/** True when a string looks like it carries a secret and should not be logged verbatim. */
export function isLoggable(text: string): boolean {
  return scrubSecrets(text) === text
}