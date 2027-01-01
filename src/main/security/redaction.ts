/**
 * SelfImpulse — secret redaction.
 *
 * Everything the backend logs, exports, or hands to the renderer flows
 * past this module first: tool results, provider request bodies, error
 * details, receipts. The redactor walks structured values while preserving
 * their shape, masks object keys whose names mark them as credentials, and
 * scans free text for 25+ well-known secret *shapes* — API key prefixes,
 * token grammars, PEM blocks, Luhn-valid payment cards, connection strings
 * with embedded passwords.
 *
 * Two biases drive every decision here:
 *
 * 1. **Over-redact, never under-redact.** A false positive costs a log line's
 *    legibility; a false negative costs a credential.
 * 2. **Shape over content.** Detectors match vendor-documented token
 *    grammars (prefixes, alphabet, length), never heuristics like "the word
 *    'key' nearby" alone — the key-name rules are reserved for the
 *    structured walk, where the key genuinely names the value's role.
 */

/** Options for {@link redact} / {@link redactText}. */
export interface RedactOptions {
  /**
   * Also mask email addresses (personal data rather than secrets; off by
   * default so contact lists stay readable). When enabled, masking keeps
   * the domain and the first character of the local part: `j***@example.org`.
   */
  emails?: boolean
  /**
   * Mask payment-card numbers found inside strings (on by default). Set to
   * `false` for domains where 13–19 digit runs are data, not cards.
   */
  creditCards?: boolean
}

/** One masked region of a string. */
export interface SecretHit {
  /** Inclusive start offset in the scanned text. */
  start: number
  /** Exclusive end offset. */
  end: number
  /** Detector kind, e.g. `api-key:anthropic`; used in the mask. */
  kind: string
  /** The matched secret text (never leaves this module's callers). */
  text: string
  /**
   * Custom replacement; defaults to `[REDACTED:${kind}]`. The email
   * detector uses a partial mask so the domain survives.
   */
  replacement?: string
}

/** A named, individually testable secret detector. */
export type SecretDetector = (text: string) => SecretHit[]

/** Scan with a fresh global regex (optionally case-insensitive); every non-empty match becomes a hit. */
function regexDetector(kind: string, source: string, flags = 'g'): SecretDetector {
  return (text: string): SecretHit[] => {
    const re = new RegExp(source, flags)
    const hits: SecretHit[] = []
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex++
        continue
      }
      hits.push({ start: m.index, end: m.index + m[0].length, kind, text: m[0] })
    }
    return hits
  }
}

// ---------------------------------------------------------------------------
// PEM / key material
// ---------------------------------------------------------------------------

/** PEM private key blocks (RSA, EC, DSA, OpenSSH, PGP, PKCS#8). */
export const detectPemPrivateKey: SecretDetector = regexDetector(
  'private-key',
  '-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\\s\\S]{0,20000}?-----END (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----'
)

// ---------------------------------------------------------------------------
// Auth header / token grammar shapes
// ---------------------------------------------------------------------------

/** Signed JWTs (three base64url segments, header starting with `eyJ…`). */
export const detectJwt: SecretDetector = regexDetector('jwt', 'eyJ[A-Za-z0-9_-]{4,}\\.[A-Za-z0-9_-]{4,}\\.[A-Za-z0-9_-]{10,}')

/** Bearer tokens in Authorization headers (token part only, header word kept). */
export const detectBearerToken: SecretDetector = regexDetector(
  'bearer-token',
  '(?<=\\bBearer[ \\t])[A-Za-z0-9._~+/=-]{16,}',
  'gi'
)

/** Basic auth credentials in Authorization headers (base64 of `user:pass`). */
export const detectBasicAuth: SecretDetector = regexDetector('basic-auth', '(?<=\\bBasic[ \\t])[A-Za-z0-9+/=]{8,}', 'gi')

// ---------------------------------------------------------------------------
// Connection strings and signed URLs
// ---------------------------------------------------------------------------

/**
 * Passwords embedded in database/service URLs (`postgres://user:pass@…`).
 * Masks only the password span; scheme and user stay legible.
 */
export const detectDbConnectionStringPassword: SecretDetector = regexDetector(
  'db-password',
  '(?<=(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\\+srv)?|rediss?|amqps?|ftps?|sftp|https?|wss?):\\/\\/[^\\s:@/]{1,256}:)[^\\s@/]+(?=@)'
)

/** Signature parameters of presigned URLs (Azure SAS, AWS/Google signed GETs). */
export const detectPresignedUrlSignature: SecretDetector = regexDetector(
  'presigned-signature',
  '(?<=[?&](?:sig|signature|x-amz-signature|x-amz-security-token|x-goog-signature)=)[A-Za-z0-9%._+~-]{16,}',
  'gi'
)

// ---------------------------------------------------------------------------
// Vendor API keys
// ---------------------------------------------------------------------------

/** Slack bot/user/app tokens (`xoxb-`, `xoxp-`, …) and app tokens (`xapp-`). */
export const detectSlackToken: SecretDetector = regexDetector('api-key:slack', 'xox[abprsceo]-(?:[0-9A-Za-z-]{10,})|(?:xapp-)\\d-[0-9A-Za-z-]{10,}')

/** GitHub personal access tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`). */
export const detectGitHubToken: SecretDetector = regexDetector(
  'api-key:github',
  'gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,}'
)

/** AWS access key ids (`AKIA…`, `ASIA…`, `ABIA…`, `ACCA…`). */
export const detectAwsAccessKey: SecretDetector = regexDetector('api-key:aws', '(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}')

/** Google API keys (`AIza…`). */
export const detectGoogleApiKey: SecretDetector = regexDetector('api-key:google', 'AIza[0-9A-Za-z_-]{35}')

/** Google OAuth 2.0 refresh tokens (`1//…`). */
export const detectGoogleRefreshToken: SecretDetector = regexDetector('refresh-token:google', '1//[0-9A-Za-z_-]{30,}')

/**
 * Stripe secrets: secret/restricted live keys (`sk_live_`, `rk_live_`) and
 * webhook signing secrets (`whsec_`). Publishable keys (`pk_live_`) are
 * deliberately NOT matched — they are client-visible by design.
 */
export const detectStripeKey: SecretDetector = regexDetector(
  'api-key:stripe',
  '(?:sk|rk)_live_[0-9a-zA-Z]{16,}|whsec_[0-9a-zA-Z]{16,}'
)

/** Anthropic API keys (`sk-ant-…`). */
export const detectAnthropicKey: SecretDetector = regexDetector('api-key:anthropic', 'sk-ant-(?:api-)?[A-Za-z0-9_-]{20,}')

/** OpenAI API keys (`sk-…`, `sk-proj-…`), excluding Anthropic's `sk-ant-`. */
export const detectOpenAiKey: SecretDetector = regexDetector('api-key:openai', 'sk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{20,}')

/** SendGrid API keys (`SG.xxx.yyy`). */
export const detectSendGridKey: SecretDetector = regexDetector(
  'api-key:sendgrid',
  'SG\\.[A-Za-z0-9_-]{16,}\\.[A-Za-z0-9_-]{16,}'
)

/** Mailgun private API keys (`key-…`). */
export const detectMailgunKey: SecretDetector = regexDetector('api-key:mailgun', 'key-[0-9a-zA-Z]{32}')

/** Twilio API keys (`SK` + 32 lowercase hex). */
export const detectTwilioKey: SecretDetector = regexDetector('api-key:twilio', 'SK[0-9a-f]{32}')

/** Discord bot tokens (user-id base64, dot, secret, dot, signature). */
export const detectDiscordToken: SecretDetector = regexDetector(
  'api-key:discord',
  '[MN][A-Za-z\\d]{23,24}\\.[\\w-]{6}\\.[\\w-]{27,38}'
)

/** Telegram bot tokens (`123456789:AA…`). */
export const detectTelegramToken: SecretDetector = regexDetector('api-key:telegram', '\\d{8,10}:AA[A-Za-z0-9_-]{33}')

/** npm automation/granular access tokens (`npm_…`). */
export const detectNpmToken: SecretDetector = regexDetector('api-key:npm', 'npm_[A-Za-z0-9]{36}')

/** PyPI upload tokens (`pypi-…`). */
export const detectPyPiToken: SecretDetector = regexDetector('api-key:pypi', 'pypi-[A-Za-z0-9_-]{20,}')

/** Hugging Face access tokens (`hf_…`). */
export const detectHuggingFaceToken: SecretDetector = regexDetector('api-key:huggingface', 'hf_[A-Za-z0-9]{34}')

/** GitLab personal access tokens (`glpat-…`). */
export const detectGitLabToken: SecretDetector = regexDetector('api-key:gitlab', 'glpat-[A-Za-z0-9_-]{20,}')

// ---------------------------------------------------------------------------
// Fuzzy / computed shapes
// ---------------------------------------------------------------------------

/**
 * Long high-entropy tokens from unknown vendors: runs of 40+ mixed-case
 * alphanumerics that contain at least one digit, one lowercase and one
 * uppercase character, and whose measured Shannon entropy is ≥ 3.2 bits per
 * character. Pure lowercase hex digests (SHA-256 output) are deliberately
 * excluded — they are content hashes, not credentials.
 */
export const detectHighEntropyToken: SecretDetector = (text: string): SecretHit[] => {
  const re = new RegExp('[A-Za-z0-9_+/=-]{40,}', 'g')
  const hits: SecretHit[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const candidate = m[0]
    if (
      /[a-z]/.test(candidate) &&
      /[A-Z]/.test(candidate) &&
      /[0-9]/.test(candidate) &&
      shannonEntropy(candidate) >= 3.2
    ) {
      hits.push({ start: m.index, end: m.index + candidate.length, kind: 'high-entropy-token', text: candidate })
    }
  }
  return hits
}

/** Shannon entropy in bits per character of `s`. */
export function shannonEntropy(s: string): number {
  if (s.length === 0) return 0
  const freq = new Map<string, number>()
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1)
  let h = 0
  for (const count of freq.values()) {
    const p = count / s.length
    h -= p * Math.log2(p)
  }
  return h
}

/**
 * Luhn checksum (ISO/IEC 7812-1) over a digits-only string.
 *
 * @internal — exported for tests and for other security checks that need
 * card validation without full redaction.
 */
export function luhnValid(digits: string): boolean {
  let sum = 0
  let double = false
  for (let i = digits.length - 1; i >= 0; i--) {
    const d = digits.charCodeAt(i) - 48
    if (d < 0 || d > 9) return false
    let v = d
    if (double) {
      v *= 2
      if (v > 9) v -= 9
    }
    sum += v
    double = !double
  }
  return digits.length > 0 && sum % 10 === 0
}

/**
 * Payment-card numbers: 13–19 digits (spaces/dashes tolerated), leading
 * digit in the card-network range 2–6, and a valid Luhn checksum. Purely
 * numeric identifiers without a valid checksum pass through untouched.
 */
export const detectCreditCard: SecretDetector = (text: string): SecretHit[] => {
  const re = new RegExp('\\d(?:[ -]?\\d){11,18}', 'g')
  const hits: SecretHit[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const candidate = m[0]
    const digits = candidate.replace(/[^0-9]/g, '')
    const leading = Number(digits[0])
    if (digits.length >= 13 && digits.length <= 19 && leading >= 2 && leading <= 6 && luhnValid(digits)) {
      hits.push({ start: m.index, end: m.index + candidate.length, kind: 'credit-card', text: candidate })
    }
  }
  return hits
}

/**
 * `password=…` / `"api_key": …` style assignments in free text. Matches the
 * value span only (the key stays legible); quoted values include their
 * quotes so the whole literal is replaced.
 */
export const detectCredentialAssignment: SecretDetector = regexDetector(
  'credential-assignment',
  '(?<=\\b(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|accesskey|client[_-]?secret|clientsecret|private[_-]?key|privatekey|authorization|auth)["\']?[ \\t]*[=:][ \\t]*)("[^"\\n]{4,}"|\'[^\'\\n]{4,}\'|[^\\s,;&"}\\]]{4,})',
  'gi'
)

/**
 * Email addresses (personal data, not secrets — only used when the caller
 * opts in). Masks to `first-character***@domain`.
 */
export const detectEmail: SecretDetector = (text: string): SecretHit[] => {
  const re = new RegExp('[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+', 'g')
  const hits: SecretHit[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const at = m[0].indexOf('@')
    if (at <= 0) continue
    const local = m[0].slice(0, at)
    const domain = m[0].slice(at + 1)
    hits.push({
      start: m.index,
      end: m.index + m[0].length,
      kind: 'email',
      text: m[0],
      replacement: `${local[0]}***@${domain}`
    })
  }
  return hits
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

interface RegistryEntry {
  name: string
  detect: SecretDetector
  /** Personal data rather than a secret: excluded from `isLikelySecret`. */
  personalData: boolean
  /** Off by default in both `redact` and `redactText`. */
  optIn: boolean
  /** Off-able (on by default). */
  optOut: boolean
}

/**
 * Detection order is precedence order: when two detectors match overlapping
 * spans, the earlier one wins and the later is dropped (a PEM block beats
 * the base64 runs inside it; a full JWT beats its pieces).
 */
const REGISTRY: readonly RegistryEntry[] = [
  { name: 'pem-private-key', detect: detectPemPrivateKey, personalData: false, optIn: false, optOut: false },
  { name: 'db-connection-password', detect: detectDbConnectionStringPassword, personalData: false, optIn: false, optOut: false },
  { name: 'presigned-url-signature', detect: detectPresignedUrlSignature, personalData: false, optIn: false, optOut: false },
  { name: 'jwt', detect: detectJwt, personalData: false, optIn: false, optOut: false },
  { name: 'basic-auth', detect: detectBasicAuth, personalData: false, optIn: false, optOut: false },
  { name: 'bearer-token', detect: detectBearerToken, personalData: false, optIn: false, optOut: false },
  { name: 'slack-token', detect: detectSlackToken, personalData: false, optIn: false, optOut: false },
  { name: 'github-token', detect: detectGitHubToken, personalData: false, optIn: false, optOut: false },
  { name: 'aws-access-key', detect: detectAwsAccessKey, personalData: false, optIn: false, optOut: false },
  { name: 'google-api-key', detect: detectGoogleApiKey, personalData: false, optIn: false, optOut: false },
  { name: 'google-refresh-token', detect: detectGoogleRefreshToken, personalData: false, optIn: false, optOut: false },
  { name: 'stripe-key', detect: detectStripeKey, personalData: false, optIn: false, optOut: false },
  { name: 'anthropic-key', detect: detectAnthropicKey, personalData: false, optIn: false, optOut: false },
  { name: 'openai-key', detect: detectOpenAiKey, personalData: false, optIn: false, optOut: false },
  { name: 'sendgrid-key', detect: detectSendGridKey, personalData: false, optIn: false, optOut: false },
  { name: 'mailgun-key', detect: detectMailgunKey, personalData: false, optIn: false, optOut: false },
  { name: 'twilio-key', detect: detectTwilioKey, personalData: false, optIn: false, optOut: false },
  { name: 'discord-token', detect: detectDiscordToken, personalData: false, optIn: false, optOut: false },
  { name: 'telegram-token', detect: detectTelegramToken, personalData: false, optIn: false, optOut: false },
  { name: 'npm-token', detect: detectNpmToken, personalData: false, optIn: false, optOut: false },
  { name: 'pypi-token', detect: detectPyPiToken, personalData: false, optIn: false, optOut: false },
  { name: 'huggingface-token', detect: detectHuggingFaceToken, personalData: false, optIn: false, optOut: false },
  { name: 'gitlab-token', detect: detectGitLabToken, personalData: false, optIn: false, optOut: false },
  { name: 'high-entropy-token', detect: detectHighEntropyToken, personalData: false, optIn: false, optOut: false },
  { name: 'credential-assignment', detect: detectCredentialAssignment, personalData: false, optIn: false, optOut: false },
  { name: 'credit-card', detect: detectCreditCard, personalData: false, optIn: false, optOut: true },
  { name: 'email', detect: detectEmail, personalData: true, optIn: true, optOut: false }
]

// ---------------------------------------------------------------------------
// Key-name rules for the structured walk
// ---------------------------------------------------------------------------

/**
 * Keys whose values are safe to keep even when a shape detector fires:
 * public key material, receipt signatures (sphragis), token *counts* and
 * provider usage metering. Anything containing `public` is safe by
 * construction.
 */
const SAFE_KEYS_EXACT = new Set([
  'publickey',
  'publickeys',
  'keyid',
  'keyids',
  'sig',
  'signature',
  'signatures',
  'keyboard',
  'keyboardshortcuts',
  'passwordless',
  'tokenname',
  'tokentype',
  'tokencount',
  'tokenlimit',
  'tokenlimits',
  'tokenusage',
  'maxtokens',
  'inputtokens',
  'outputtokens',
  'cachereadtokens',
  'cachewritetokens',
  'usedtokens',
  'contextwindowtokens'
])

/** Exact normalized key names that always name a credential. */
const SENSITIVE_KEYS_EXACT = new Set([
  'password',
  'passwd',
  'pwd',
  'secret',
  'token',
  'apikey',
  'accesskey',
  'privatekey',
  'auth',
  'authorization',
  'credentials',
  'credential',
  'clientsecret',
  'secretkey',
  'bearer',
  'passphrase'
])

/** Substrings that name a credential inside a longer key (`userPasswordHint`…). */
const SENSITIVE_KEYS_SUBSTRING = [
  'password',
  'passphrase',
  'secret',
  'apikey',
  'apitoken',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'privatekey',
  'clientsecret',
  'credential'
] as const

/** Suffixes that name a credential (`accessToken` → `accesstoken`…). */
const SENSITIVE_KEYS_SUFFIX = ['token'] as const

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '')
}

/**
 * True when a key explicitly marks its value as publishable. Checked before
 * {@link isSensitiveKey} so `publicKey` never loses to `…key` rules.
 *
 * @internal — exported for tests.
 */
export function isSafeKey(key: string): boolean {
  const n = normalizeKey(key)
  if (n.length === 0) return false
  return n.includes('public') || SAFE_KEYS_EXACT.has(n)
}

/**
 * True when a key name marks its value as a credential. Bare `key` is
 * deliberately NOT sensitive (map keys, settings, receipts use it far too
 * often); shape detectors cover the realistic `{"key": "sk-ant-…"}` case.
 *
 * @internal — exported for tests.
 */
export function isSensitiveKey(key: string): boolean {
  const n = normalizeKey(key)
  if (n.length === 0) return false
  if (isSafeKey(key)) return false
  if (SENSITIVE_KEYS_EXACT.has(n)) return true
  if (SENSITIVE_KEYS_SUFFIX.some((s) => n.endsWith(s))) return true
  return SENSITIVE_KEYS_SUBSTRING.some((s) => n.includes(s))
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Scan free text and replace every secret-shaped span with
 * `[REDACTED:<kind>]` (emails use a partial mask). Non-matching text is
 * returned unchanged — including unknown formats that no detector matches;
 * when in doubt, callers should treat output of this function as
 * *reduced-risk*, not as *safe*.
 *
 * Order of operations is the registry order (PEM before generic, JWT before
 * bearer, vendor prefixes before entropy), and overlapping hits resolve in
 * favor of the earlier detector.
 */
export function redactText(text: string, opts: RedactOptions = {}): string {
  if (typeof text !== 'string' || text.length === 0) return text
  const hits = collectHits(text, opts)
  if (hits.length === 0) return text
  let out = ''
  let cursor = 0
  for (const hit of hits) {
    out += text.slice(cursor, hit.start)
    out += hit.replacement ?? `[REDACTED:${hit.kind}]`
    cursor = hit.end
  }
  out += text.slice(cursor)
  return out
}

/**
 * True when the text contains anything a detector recognizes as a secret
 * (shape detectors plus credential assignments; email addresses are
 * personal data, not secrets, and are excluded).
 */
export function isLikelySecret(text: string): boolean {
  if (typeof text !== 'string' || text.length === 0) return false
  for (const entry of REGISTRY) {
    if (entry.personalData) continue
    if (entry.detect(text).length > 0) return true
  }
  return false
}

/**
 * Deep-walk a structured value and return a redacted copy with the same
 * shape: arrays stay arrays, `Map`/`Set` are rebuilt, plain objects keep
 * every key. Rules, in order, per value:
 *
 * 1. A **safe key** (`publicKey`, `signature`, `keyId`, token counters…)
 *    keeps its value verbatim, even if it looks secret-shaped.
 * 2. A **sensitive key** (`password`, `client_secret`, `accessToken`…)
 *    masks the entire value — string or not — with `[REDACTED:key]`.
 * 3. Any **string** under an ordinary key is shape-scanned and partially
 *    masked exactly like {@link redactText}.
 * 4. Nested structures recurse (cycles and depth > 16 are cut off with a
 *    mask marker rather than crashing).
 *
 * The input is never mutated. `Uint8Array`, `Date`, `RegExp` and `Error`
 * values are passed through by reference when their key is not sensitive.
 */
export function redact(value: unknown, opts: RedactOptions = {}): unknown {
  return walkValue(value, new WeakSet<object>(), '', 0, opts)
}

const MAX_WALK_DEPTH = 16

function walkValue(
  value: unknown,
  seen: WeakSet<object>,
  keyContext: string,
  depth: number,
  opts: RedactOptions
): unknown {
  if (depth >= MAX_WALK_DEPTH) return '[REDACTED:depth]'
  if (value === null || value === undefined) return value
  const t = typeof value
  if (t === 'string') return walkString(value as string, keyContext, opts)
  if (t === 'number' || t === 'boolean' || t === 'bigint') return value
  if (t === 'function' || t === 'symbol') return `[REDACTED:${t}]`

  const obj = value as object
  if (seen.has(obj)) return '[REDACTED:circular]'
  seen.add(obj)

  if (Array.isArray(obj)) {
    return obj.map((item) => walkValue(item, seen, keyContext, depth + 1, opts))
  }
  if (obj instanceof Map) {
    const out = new Map<unknown, unknown>()
    for (const [k, v] of obj) {
      out.set(k, walkValue(v, seen, typeof k === 'string' ? k : keyContext, depth + 1, opts))
    }
    return out
  }
  if (obj instanceof Set) {
    const out = new Set<unknown>()
    for (const item of obj) out.add(walkValue(item, seen, keyContext, depth + 1, opts))
    return out
  }
  // Non-plain builtins are opaque data (bytes, dates, regexes, errors):
  // keep them by reference; their key decides whether they get masked at
  // the parent level.
  const proto = Object.getPrototypeOf(obj)
  if (proto !== Object.prototype && proto !== null) {
    return value
  }

  const out: Record<string, unknown> = {}
  const record = obj as Record<string, unknown>
  /* defineProperty, not assignment: a JSON-borne own key named `__proto__`
   * must stay an own data property of the redacted copy. Assigning it would
   * set the copy's prototype instead, silently dropping the value and
   * letting attacker-chosen keys appear inherited on the object callers
   * log or hand onward. */
  const put = (key: string, value: unknown): void => {
    Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true })
  }
  for (const key of Object.keys(record)) {
    const v = record[key]
    if (isSafeKey(key)) {
      put(key, v)
    } else if (isSensitiveKey(key)) {
      put(key, '[REDACTED:key]')
    } else {
      put(key, walkValue(v, seen, key, depth + 1, opts))
    }
  }
  const symbolOut = out as unknown as Record<PropertyKey, unknown>
  const symbolIn = record as unknown as Record<PropertyKey, unknown>
  for (const sym of Object.getOwnPropertySymbols(record)) {
    symbolOut[sym] = symbolIn[sym]
  }
  return out
}

function walkString(text: string, keyContext: string, opts: RedactOptions): string {
  if (isSafeKey(keyContext)) return text
  const hits = collectHits(text, opts)
  if (hits.length === 0) return text
  let out = ''
  let cursor = 0
  for (const hit of hits) {
    out += text.slice(cursor, hit.start)
    out += hit.replacement ?? `[REDACTED:${hit.kind}]`
    cursor = hit.end
  }
  out += text.slice(cursor)
  return out
}

/**
 * Run every enabled detector in registry order and keep the first (highest
 * priority) hit for any overlapping span.
 */
function collectHits(text: string, opts: RedactOptions): SecretHit[] {
  const accepted: SecretHit[] = []
  for (const entry of REGISTRY) {
    if (entry.optIn && opts.emails !== true) continue
    if (entry.optOut && opts.creditCards === false) continue
    for (const hit of entry.detect(text)) {
      const overlaps = accepted.some((a) => hit.start < a.end && a.start < hit.end)
      if (!overlaps) accepted.push(hit)
    }
  }
  accepted.sort((a, b) => a.start - b.start)
  return accepted
}
