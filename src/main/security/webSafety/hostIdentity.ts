/**
 * SelfImpulse — host identity analysis for web navigation.
 *
 * The phishing half of the navigation gate: a URL is only as trustworthy as
 * the host the person will actually read in the address bar. This module
 * turns the host the URL parser hands us (already ASCII/punycode for any
 * internationalized input) back into the labels a human reads, and judges
 * them:
 *
 * 1. **Decoding** — RFC 3492 punycode decode, implemented here with zero
 *    dependencies and hard bounds (256 output code points per label). An
 *    `xn--` label that fails to decode, decodes to a control character, or
 *    decodes to pure ASCII is refused: IDNA forbids those forms, and an
 *    ASCII-only payload is exactly how a lookalike hides in plain sight.
 * 2. **Script mixing** — every label is classified into script families
 *    (latin, cyrillic, greek, han, kana, …). A label mixing two scripts is a
 *    classic homograph; the natural Japanese/Korean combinations (han+kana,
 *    han+hangul) are the only mixes allowed.
 * 3. **Confusables** — a non-ASCII label whose confusable skeleton is
 *    pure ASCII (Cyrillic `аpple` -> `apple`) is impersonating an ASCII word
 *    regardless of which word it picked.
 * 4. **Brand placement** — brands may only appear at the registrable
 *    position of their own domain. `google.evil.com` and
 *    `com-accounts.evil.com` are refused; `accounts.google.com` and
 *    `google.co.uk` are not.
 *
 * Everything is bounded and deterministic: no clock, no I/O, no regex with
 * unbounded backtracking, input caps on every string.
 */

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

/** Maximum host length (DNS wire limit for the textual form). */
export const MAX_HOST_LENGTH = 253

/** Maximum label length (DNS wire limit). */
export const MAX_HOST_LABEL_LENGTH = 63

/** Maximum decoded code points for one punycode label. */
const PUNY_MAX_OUTPUT = 256

// ---------------------------------------------------------------------------
// Punycode (RFC 3492) decoder - zero dependencies, bounded output
// ---------------------------------------------------------------------------

const PUNY_BASE = 36
const PUNY_TMIN = 1
const PUNY_TMAX = 26
const PUNY_SKEW = 38
const PUNY_DAMP = 700
const PUNY_INITIAL_BIAS = 72
const PUNY_INITIAL_N = 128

function punyAdapt(delta: number, numpoints: number, firsttime: boolean): number {
  let d = firsttime ? Math.floor(delta / PUNY_DAMP) : Math.floor(delta / 2)
  d += Math.floor(d / numpoints)
  let k = 0
  while (d > Math.floor(((PUNY_BASE - PUNY_TMIN) * PUNY_TMAX) / 2)) {
    d = Math.floor(d / (PUNY_BASE - PUNY_TMIN))
    k += PUNY_BASE
  }
  return k + Math.floor(((PUNY_BASE - PUNY_TMIN + 1) * d) / (d + PUNY_SKEW))
}

/** Decode one extended-part digit; extended parts must be lowercase a-z0-9. */
function punyDigit(ch: string): number | undefined {
  const c = ch.codePointAt(0)
  if (c === undefined) return undefined
  if (c >= 97 && c <= 122) return c - 97 // 'a'..'z' -> 0..25
  if (c >= 48 && c <= 57) return c - 48 + 26 // '0'..'9' -> 26..35
  return undefined // uppercase or non-digit: fail closed
}

/**
 * Decode the extended part of a punycode label (what follows `xn--`).
 * Returns the decoded Unicode label, or undefined on any malformation
 * (bad digit, arithmetic overflow, absurd length). RFC 3492 section 6.2.
 */
export function punycodeDecode(extendedInput: string): string | undefined {
  if (typeof extendedInput !== 'string') return undefined
  // The basic code points are everything before the LAST '-' delimiter.
  const lastDelim = extendedInput.lastIndexOf('-')
  const basic = lastDelim >= 0 ? extendedInput.slice(0, lastDelim) : ''
  const extended = lastDelim >= 0 ? extendedInput.slice(lastDelim + 1) : extendedInput
  if (basic.length > PUNY_MAX_OUTPUT) return undefined
  const output = Array.from(basic)
  for (const ch of basic) {
    if (ch.codePointAt(0)! > 0x7f) return undefined
  }
  if (extended === '') return output.join('') // pure-basic label ("xn--a-")

  let n = PUNY_INITIAL_N
  let i = 0
  let bias = PUNY_INITIAL_BIAS
  let pos = 0
  while (pos < extended.length) {
    if (output.length >= PUNY_MAX_OUTPUT) return undefined
    const oldi = i
    let w = 1
    for (let k = PUNY_BASE; ; k += PUNY_BASE) {
      if (pos >= extended.length) return undefined // truncated delta
      const digit = punyDigit(extended[pos]!)
      pos++
      if (digit === undefined) return undefined
      if (digit > Math.floor((Number.MAX_SAFE_INTEGER - i) / w)) return undefined
      i += digit * w
      const t = k <= bias ? PUNY_TMIN : k >= bias + PUNY_TMAX ? PUNY_TMAX : k - bias
      if (digit < t) break
      if (w > Math.floor(Number.MAX_SAFE_INTEGER / (PUNY_BASE - t))) return undefined
      w *= PUNY_BASE - t
    }
    const outLen = output.length + 1
    bias = punyAdapt(i - oldi, outLen, oldi === 0)
    // RFC 3492 6.2 step 7: n advances by the delta's high digits, i is then
    // folded to the insertion index and stepped past it.
    if (Math.floor(i / outLen) > 0x10ffff - n) return undefined
    n += Math.floor(i / outLen)
    i %= outLen
    output.splice(i, 0, String.fromCodePoint(n))
    i++
  }
  return output.join('')
}

/** One decoded host label: its readable text and whether it came from `xn--`. */
export interface DecodedHostLabel {
  readonly text: string
  readonly idn: boolean
}

/**
 * Decode one host label: `xn--…` labels become their Unicode form (marked as
 * IDN), everything else passes through. Returns undefined when an `xn--`
 * label fails to decode, decodes to a control character, or decodes to pure
 * ASCII (an IDNA-invalid form whose only purpose is disguise).
 */
export function decodeHostLabel(label: string): DecodedHostLabel | undefined {
  if (typeof label !== 'string' || label.length === 0) return undefined
  if (!label.startsWith('xn--')) return { text: label, idn: false }
  const decoded = punycodeDecode(label.slice(4))
  if (decoded === undefined || decoded === '') return undefined
  let sawNonAscii = false
  for (const ch of decoded) {
    const cp = ch.codePointAt(0)!
    // C0 controls, DEL and C1 controls are never part of a real label.
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) return undefined
    if (cp > 0x7f) sawNonAscii = true
  }
  if (!sawNonAscii) return undefined // xn-- that decodes to ASCII-only: IDNA-invalid
  return { text: decoded, idn: true }
}

// ---------------------------------------------------------------------------
// Script classification
// ---------------------------------------------------------------------------

/** Script families the identity check distinguishes. */
export type ScriptFamily =
  | 'latin'
  | 'cyrillic'
  | 'greek'
  | 'arabic'
  | 'hebrew'
  | 'han'
  | 'kana'
  | 'hangul'
  | 'devanagari'
  | 'thai'
  | 'other'

/**
 * Script family of one code point, or undefined for characters that carry no
 * script identity (ASCII digits and punctuation, combining marks, format
 * characters). Ranges are the bounded set the homograph check needs, not a
 * full Unicode script database.
 */
export function scriptOfCodePoint(cp: number): ScriptFamily | undefined {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return undefined
  if (cp < 0x80) {
    if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) return 'latin'
    return undefined // digits, hyphen, dot, punctuation: common
  }
  // Combining marks and format characters are shared across scripts.
  if (cp >= 0x0300 && cp <= 0x036f) return undefined
  if (cp >= 0x2000 && cp <= 0x206f) return undefined
  if (cp >= 0xfe00 && cp <= 0xfe0f) return undefined
  if (cp >= 0x0400 && cp <= 0x052f) return 'cyrillic'
  if ((cp >= 0x0370 && cp <= 0x03ff) || (cp >= 0x1f00 && cp <= 0x1fff)) return 'greek'
  if (cp >= 0x0590 && cp <= 0x05ff) return 'hebrew'
  if ((cp >= 0x0600 && cp <= 0x06ff) || (cp >= 0x0750 && cp <= 0x077f) || (cp >= 0x08a0 && cp <= 0x08ff)) {
    return 'arabic'
  }
  if (cp >= 0x0900 && cp <= 0x097f) return 'devanagari'
  if (cp >= 0x0e00 && cp <= 0x0e7f) return 'thai'
  if (cp >= 0x3040 && cp <= 0x30ff) return 'kana'
  if ((cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0xf900 && cp <= 0xfaff)) {
    return 'han'
  }
  if ((cp >= 0xac00 && cp <= 0xd7af) || (cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0x3130 && cp <= 0x318f)) {
    return 'hangul'
  }
  if ((cp >= 0x00c0 && cp <= 0x024f) || (cp >= 0x1e00 && cp <= 0x1eff)) return 'latin'
  return 'other'
}

/** Every script family present in a label, sorted for determinism. */
export function scriptsOfLabel(label: string): ScriptFamily[] {
  const seen = new Set<ScriptFamily>()
  for (const ch of label) {
    const script = scriptOfCodePoint(ch.codePointAt(0)!)
    if (script !== undefined) seen.add(script)
  }
  return [...seen].sort()
}

/** Script pairs that occur naturally inside one label (Japanese, Korean). */
const ALLOWED_SCRIPT_MIXES: ReadonlyArray<readonly [ScriptFamily, ScriptFamily]> = [
  ['han', 'kana'],
  ['han', 'hangul']
]

/**
 * True when a label mixes scripts a single word never would. `münchen` is
 * latin-only; `pаypal` (latin + cyrillic) is mixed; `日本語` (han+kana) is a
 * legitimate Japanese mix and passes.
 */
export function isMixedScriptLabel(label: string): boolean {
  const scripts = scriptsOfLabel(label)
  if (scripts.length <= 1) return false
  if (scripts.length === 2) {
    const pair = scripts as [ScriptFamily, ScriptFamily]
    for (const allowed of ALLOWED_SCRIPT_MIXES) {
      if (pair[0] === allowed[0] && pair[1] === allowed[1]) return false
    }
  }
  return true
}

// ---------------------------------------------------------------------------
// Confusable skeleton
// ---------------------------------------------------------------------------

/**
 * Single-character confusables: foreign-script twins mapped to the latin
 * letter they impersonate. The set is deliberately high-confidence only -
 * a wrong mapping would both miss real homographs and invent fake ones.
 */
const CONFUSABLES: ReadonlyMap<number, string> = new Map<number, string>([
  [0x0430, 'a'], // Cyrillic а
  [0x0432, 'b'], // Cyrillic в (visually b in many fonts)
  [0x0435, 'e'], // Cyrillic е
  [0x043a, 'k'], // Cyrillic к
  [0x043c, 'm'], // Cyrillic м
  [0x043e, 'o'], // Cyrillic о
  [0x0440, 'p'], // Cyrillic р
  [0x0441, 'c'], // Cyrillic с
  [0x0442, 't'], // Cyrillic т
  [0x0443, 'y'], // Cyrillic у
  [0x0445, 'x'], // Cyrillic х
  [0x0456, 'i'], // Cyrillic і
  [0x0455, 's'], // Cyrillic ѕ
  [0x04cf, 'l'], // Cyrillic ӏ
  [0x03b1, 'a'], // Greek α
  [0x03b5, 'e'], // Greek ε
  [0x03b9, 'i'], // Greek ι
  [0x03ba, 'k'], // Greek κ
  [0x03bd, 'v'], // Greek ν
  [0x03bf, 'o'], // Greek ο
  [0x03c1, 'p'], // Greek ρ
  [0x03c4, 't'], // Greek τ
  [0x03c7, 'x'] // Greek χ
])

/** Lowercase ASCII skeleton of a decoded label: confusables mapped to latin. */
export function skeletonOf(decoded: string): string {
  let out = ''
  for (const ch of decoded) {
    const mapped = CONFUSABLES.get(ch.codePointAt(0)!)
    out += mapped ?? ch
  }
  return out.toLowerCase()
}

/**
 * When a non-ASCII label's skeleton is pure ASCII, that label is wearing an
 * ASCII word as a disguise (`аpple` -> `apple`). Returns the ASCII skeleton
 * it impersonates, or undefined when the label has no such reading (a
 * genuinely non-latin label like `münchen` keeps a non-ASCII skeleton).
 */
export function confusableAsciiOf(label: string): string | undefined {
  if (typeof label !== 'string' || label.length === 0) return undefined
  if (/^[\x00-\x7f]*$/.test(label)) return undefined // already ASCII: no disguise
  const skeleton = skeletonOf(label)
  if (!/^[a-z0-9-]+$/.test(skeleton)) return undefined
  if (skeleton === label.toLowerCase()) return undefined
  return skeleton
}

/**
 * Bounded Levenshtein distance (exact DP over at most `maxDistance + 1`
 * rows of early exit is deliberately NOT used - the strings here are short
 * labels, and a plain DP is both exact and trivially bounded).
 */
export function levenshtein(a: string, b: string, maxChars = 256): number | undefined {
  if (typeof a !== 'string' || typeof b !== 'string') return undefined
  if (a.length > maxChars || b.length > maxChars) return undefined
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length
  let prev = new Array<number>(b.length + 1)
  let curr = new Array<number>(b.length + 1)
  for (let j = 0; j <= b.length; j++) prev[j] = j
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(curr[j - 1]! + 1, prev[j]! + 1, prev[j - 1]! + cost)
    }
    const swap = prev
    prev = curr
    curr = swap
  }
  return prev[b.length]!
}

// ---------------------------------------------------------------------------
// Host canonicalization
// ---------------------------------------------------------------------------

/** A host parsed into the forms the gate reasons about. */
export interface CanonicalHost {
  /** The host exactly as the URL parser produced it (lowercase, punycoded). */
  readonly ascii: string
  /** The host a person reads: every `xn--` label decoded. */
  readonly unicode: string
  /** Decoded labels, in order. */
  readonly labels: readonly string[]
  /** True when at least one label arrived punycoded. */
  readonly sawIdn: boolean
}

/**
 * Canonicalize a hostname for identity analysis: lowercase, trailing dots
 * stripped, every label decoded (bounded), length caps enforced. Returns
 * undefined for anything ambiguous - empty labels (`a..b`), oversized
 * labels/hosts, undecodable `xn--` labels. Callers treat undefined as a
 * denial, never as "use the raw string".
 */
export function canonicalizeHost(hostname: string): CanonicalHost | undefined {
  if (typeof hostname !== 'string') return undefined
  let host = hostname.trim().toLowerCase()
  while (host.endsWith('.')) host = host.slice(0, -1)
  if (host.length === 0 || host.length > MAX_HOST_LENGTH) return undefined
  const rawLabels = host.split('.')
  const labels: string[] = []
  let sawIdn = false
  for (const raw of rawLabels) {
    if (raw.length === 0 || raw.length > MAX_HOST_LABEL_LENGTH) return undefined
    const decoded = decodeHostLabel(raw)
    if (decoded === undefined) return undefined
    if (decoded.idn) sawIdn = true
    labels.push(decoded.text)
  }
  return { ascii: host, unicode: labels.join('.'), labels, sawIdn }
}

/**
 * The equality basis for host pins (fill tickets, attestation): trimmed,
 * lowercased, trailing dots stripped, and punycode labels decoded so
 * `xn--mnchen-3ya.de` and `münchen.de` are one host. Unlike
 * {@link canonicalizeHost} this never refuses - an undecodable label is kept
 * verbatim and invalid hosts collapse to the empty string, which equals no
 * healthy host (fail closed by construction).
 */
export function normalizeHostForPin(host: string): string {
  if (typeof host !== 'string') return ''
  let h = host.trim().toLowerCase()
  while (h.endsWith('.')) h = h.slice(0, -1)
  if (h.length === 0 || h.length > MAX_HOST_LENGTH) return ''
  const labels = h.split('.')
  const out: string[] = []
  for (const label of labels) {
    if (label.length === 0 || label.length > MAX_HOST_LABEL_LENGTH) return ''
    if (label.startsWith('xn--')) {
      const decoded = punycodeDecode(label.slice(4))
      out.push(decoded !== undefined && decoded.length > 0 ? decoded : label)
    } else {
      out.push(label)
    }
  }
  return out.join('.')
}

// ---------------------------------------------------------------------------
// Brand placement / subdomain impersonation
// ---------------------------------------------------------------------------

/** Login brands that phishing pages impersonate. Data, not naming. */
export const PROTECTED_LOGIN_BRANDS: ReadonlySet<string> = new Set([
  'google',
  'paypal',
  'amazon',
  'github',
  'apple',
  'microsoft',
  'netflix',
  'facebook',
  'twitter',
  'linkedin',
  'instagram',
  'chase',
  'wellsfargo'
])

/** Public-suffix words the chain rules reason about (bounded, not the PSL). */
const SUFFIX_WORDS: ReadonlySet<string> = new Set([
  'com',
  'net',
  'org',
  'co',
  'io',
  'gov',
  'edu',
  'mil',
  'int',
  'uk',
  'de',
  'fr',
  'jp',
  'cn',
  'ru',
  'br',
  'in',
  'au',
  'ca',
  'nl',
  'it',
  'es',
  'us',
  'info',
  'biz',
  'app',
  'dev',
  'ai',
  'online',
  'site'
])

/** Second-level words that may sit between a brand and its suffix (co.uk). */
const SECOND_LEVEL_WORDS: ReadonlySet<string> = new Set(['co', 'com', 'net', 'org', 'gov', 'ac', 'edu'])

/** Login/session vocabulary used to spot hyphenated impersonation chains. */
const CONTEXT_WORDS: ReadonlySet<string> = new Set([
  'accounts',
  'account',
  'login',
  'logon',
  'signin',
  'signup',
  'secure',
  'security',
  'verify',
  'verification',
  'support',
  'help',
  'auth',
  'authenticate',
  'mail',
  'email',
  'wallet',
  'pay',
  'payment',
  'billing',
  'password',
  'passwd',
  'credential',
  'credentials',
  'recover',
  'recovery',
  'unlock',
  'confirm',
  'update',
  'service',
  'center',
  'portal',
  'id',
  'sso',
  'oauth'
])

/**
 * Brand-placement verdict over the decoded host labels. Returns a denial
 * reason or undefined when the host is honest:
 *
 * - a hyphenated label embedding a brand next to any other segment denies
 *   (`google-accounts.evil.com`, `accounts-google.evil.com`);
 * - a hyphenated label combining a suffix word with a brand or login word
 *   denies (`com-accounts.evil.com`, `login-com.evil.com`);
 * - a bare brand label is legal only at the registrable position of its own
 *   domain: directly under a suffix word (`accounts.google.com`,
 *   `google.com`) or under a second-level+suffix pair (`google.co.uk`).
 *   Everywhere else it is impersonation (`google.evil.com`).
 */
export function hostChainViolation(
  labels: readonly string[],
  brands: ReadonlySet<string> = PROTECTED_LOGIN_BRANDS
): string | undefined {
  const clean = labels.filter((l) => l.length > 0).map((l) => l.toLowerCase())
  const last = clean.length - 1
  for (let i = 0; i < clean.length; i++) {
    const label = clean[i]!
    if (label.includes('-') || label.includes('_')) {
      const segs = label.split(/[-_]/).filter((s) => s.length > 0)
      const hasBrand = segs.some((s) => brands.has(s))
      const hasSuffix = segs.some((s) => SUFFIX_WORDS.has(s))
      const hasContext = segs.some((s) => CONTEXT_WORDS.has(s))
      if (segs.length > 1 && hasBrand) return `brand embedded in label '${label}'`
      if (hasSuffix && (hasContext || hasBrand)) return `suffix word chained in label '${label}'`
      continue
    }
    if (brands.has(label)) {
      const underSuffix = i + 1 === last && last >= 1 && SUFFIX_WORDS.has(clean[last]!)
      const underSecond =
        i + 2 === last &&
        last >= 2 &&
        SECOND_LEVEL_WORDS.has(clean[i + 1]!) &&
        SUFFIX_WORDS.has(clean[last]!)
      if (!underSuffix && !underSecond) return `brand '${label}' outside its registrable position`
    }
  }
  return undefined
}
