import { AGUI_LIMITS } from './limits'
import type { AgUiJsonValue } from './types'

/**
 * Redaction and bounding for everything the bridge copies out of a task.
 *
 * Two jobs, one pass:
 *  - never forward a value that looks like a credential, whatever field it
 *    sits in, and mask any value under a key whose name says it is one;
 *  - keep the result small enough that one tool result cannot become a
 *    whole-file egress or an unbounded event.
 *
 * This is display sanitization, not the containment boundary: the approval
 * broker and the egress proxy still own what a tool may do. It exists so the
 * bridge cannot be the thing that leaks a key to a remote client.
 */

export const REDACTED = '[redacted]'

const SENSITIVE_KEY =
  /(password|passwd|secret|token|api[-_]?key|authorization|cookie|private[-_]?key|credential)/i

/** Same families the approval card already masks; kept in sync by intent. */
const SECRET_TEXT_PATTERNS: readonly RegExp[] = [
  /\b(?:sk|rk)-[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/gi
]

export function redactText(text: string): string {
  let out = text
  for (const pattern of SECRET_TEXT_PATTERNS) out = out.replace(pattern, REDACTED)
  return out
}

/** Cut to `max` characters, saying so rather than silently shortening. */
export function truncate(text: string, max: number): string {
  if (max <= 0) return ''
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 1))}…`
}

const SENSITIVE_QUERY =
  /^(?:access[-_]?token|token|api[-_]?key|key|secret|password|auth|authorization|code|session)$/i

/**
 * A URL is a string that can carry a credential in its query or fragment.
 * Mask known secret-bearing parameters before a URL is projected to a client;
 * anything that does not parse as a URL is only pattern-redacted.
 */
export function maskUrlSecrets(raw: string): string {
  const text = redactText(raw)
  try {
    const url = new URL(text)
    let changed = false
    for (const key of [...url.searchParams.keys()]) {
      if (SENSITIVE_QUERY.test(key)) {
        url.searchParams.set(key, REDACTED)
        changed = true
      }
    }
    if (url.hash) {
      const masked = url.hash.replace(
        /((?:access_token|token|api_key|key|secret|password)=)([^&]+)/gi,
        `$1${REDACTED}`
      )
      if (masked !== url.hash) {
        url.hash = masked
        changed = true
      }
    }
    return changed ? truncate(url.toString(), AGUI_LIMITS.maxLongTextChars) : text
  } catch {
    return text
  }
}

export function redactAndTruncate(text: string, max: number): string {
  return truncate(redactText(text), max)
}

/** Bytes of the serialized value, or null when it cannot be serialized. */
export function jsonByteLength(value: unknown): number | null {
  try {
    const text = JSON.stringify(value)
    if (text === undefined) return null
    return new TextEncoder().encode(text).byteLength
  } catch {
    return null
  }
}

/** RFC 6901: the path segment of an id inside a JSON Patch path. */
export function escapeJsonPointer(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1')
}

/**
 * A bounded JSON copy of an arbitrary value. Credential-shaped values are
 * masked, strings and collections are capped, and anything JSON cannot carry
 * is replaced by its honest description instead of silently vanishing.
 */
export function redactJson(value: unknown, depth = 0): AgUiJsonValue {
  if (depth > AGUI_LIMITS.maxRedactedDepth) return '[depth-limit]'
  if (value === null) return null
  switch (typeof value) {
    case 'string':
      return truncate(redactText(value), AGUI_LIMITS.maxRedactedStringChars)
    case 'number':
      return Number.isFinite(value) ? value : String(value)
    case 'boolean':
      return value
    case 'bigint':
      return value.toString()
    case 'undefined':
      return null
    case 'function':
    case 'symbol':
      return '[unserializable]'
  }
  if (Array.isArray(value)) {
    const items = value
      .slice(0, AGUI_LIMITS.maxRedactedItems)
      .map((item) => redactJson(item, depth + 1))
    if (value.length > AGUI_LIMITS.maxRedactedItems) items.push('[truncated]')
    return items
  }
  const out: Record<string, AgUiJsonValue> = {}
  let kept = 0
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (kept >= AGUI_LIMITS.maxRedactedKeys) {
      out['…'] = '[truncated]'
      break
    }
    if (item === undefined) continue
    const name = truncate(key, 128)
    out[name] = SENSITIVE_KEY.test(key) ? REDACTED : redactJson(item, depth + 1)
    kept += 1
  }
  return out
}
