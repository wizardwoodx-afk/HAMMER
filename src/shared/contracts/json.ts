/**
 * SelfImpulse — canonical JSON serialization and content hashing.
 *
 * sphragis signs every receipt, and a signature is only meaningful if the byte
 * sequence is deterministic. `canonicalJson` produces RFC 8785-inspired
 * canonical text: object keys sorted by UTF-16 code unit, no insignificant
 * whitespace, and a defined number formatting.
 */

export function canonicalJson(value: unknown): string {
  const chunks: string[] = []
  writeCanonical(value, chunks)
  return chunks.join('')
}

function writeCanonical(value: unknown, out: string[]): void {
  if (value === null || value === undefined) {
    out.push('null')
    return
  }
  switch (typeof value) {
    case 'boolean':
      out.push(value ? 'true' : 'false')
      return
    case 'number':
      out.push(canonicalNumber(value))
      return
    case 'string':
      out.push(canonicalString(value))
      return
    case 'bigint':
      out.push(value.toString())
      return
    case 'object': {
      if (Array.isArray(value)) {
        out.push('[')
        for (let i = 0; i < value.length; i++) {
          if (i > 0) out.push(',')
          writeCanonical(value[i], out)
        }
        out.push(']')
        return
      }
      if (value instanceof Date) {
        out.push(canonicalString(value.toISOString()))
        return
      }
      if (value instanceof Uint8Array) {
        out.push('"0x' + Buffer.from(value).toString('hex') + '"')
        return
      }
      const keys = Object.keys(value as Record<string, unknown>).sort()
      out.push('{')
      let first = true
      for (const key of keys) {
        const v = (value as Record<string, unknown>)[key]
        if (v === undefined) continue
        if (!first) out.push(',')
        first = false
        out.push(canonicalString(key))
        out.push(':')
        writeCanonical(v, out)
      }
      out.push('}')
      return
    }
    default:
      throw new TypeError(`canonicalJson: unsupported value of type ${typeof value}`)
  }
}

export function canonicalString(s: string): string {
  let out = '"'
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c === 0x22) out += '\\"'
    else if (c === 0x5c) out += '\\\\'
    else if (c === 0x08) out += '\\b'
    else if (c === 0x09) out += '\\t'
    else if (c === 0x0a) out += '\\n'
    else if (c === 0x0c) out += '\\f'
    else if (c === 0x0d) out += '\\r'
    else if (c >= 0xd800 && c <= 0xdbff) {
      /* A high surrogate is kept only when its low half follows (a real
       * astral character). A lone one is escaped: emitted raw it would
       * encode to U+FFFD, and the replacement character would then share
       * this canonical text (and its signature) with a different string. */
      const next = s.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += s[i] + s[i + 1]
        i++
      } else {
        out += '\\u' + c.toString(16).padStart(4, '0')
      }
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      // A low surrogate without its high half: same escape rule.
      out += '\\u' + c.toString(16).padStart(4, '0')
    } else if (c < 0x20) out += '\\u' + c.toString(16).padStart(4, '0')
    else out += s[i]
  }
  return out + '"'
}

export function canonicalNumber(n: number): string {
  if (Number.isNaN(n) || n === Infinity || n === -Infinity) {
    throw new RangeError('canonicalNumber: NaN and Infinity are not representable')
  }
  if (Number.isInteger(n) && Math.abs(n) < Number.MAX_SAFE_INTEGER) return String(n)
  return String(n)
}

/**
 * Stable stringification for event logs and projections. Unlike canonicalJson
 * this preserves key order (useful for human-diffable logs) while remaining
 * deterministic for a given object shape.
 */
export function stableStringify(value: unknown, indent?: number): string {
  return JSON.stringify(sortKeysDeep(value), null, indent)
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep)
  if (value && typeof value === 'object' && !(value instanceof Date) && !(value instanceof Uint8Array)) {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key]
      if (v !== undefined) out[key] = sortKeysDeep(v)
    }
    return out
  }
  return value
}

/**
 * Hashing lives in `@main/security/hashing` (node:crypto is not available to
 * the renderer); this module stays pure so both processes can share it.
 */

/**
 * Constant-time string comparison for authentication tokens.
 */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}
