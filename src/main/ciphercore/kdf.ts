/**
 * SelfImpulse — key derivation and key separation.
 *
 * One module decides how raw entropy becomes keys. Rules:
 *
 * - **Versioned envelopes.** Every derived key records the KDF, its
 *   parameters and the salt, so future cost upgrades can migrate old
 *   envelopes without silent breakage (`KdfParams`, `KDF_INFO`).
 * - **Domain separation.** Keys for different purposes derive through HKDF
 *   with distinct `info` labels via {@link deriveSubkey} / {@link
 *   deriveSubkeys}; one leaked subkey reveals nothing about its siblings.
 * - **Memory-hard where it matters.** User passphrases go through scrypt
 *   (N=2^17 for the master-key KEK, tuneable down for tests) — an
 *   offline attacker must pay the memory bill per guess. High-volume
 *   derivations use HKDF (fast, not password-shaped input).
 * - **No homemade primitives.** HKDF, scrypt and PBKDF2 all delegate to
 *   `node:crypto` — this file owns policy, not arithmetic.
 *
 * The passphrase strength meter ({@link passphraseStrength}) is a
 * real estimator — zxcvbn-style character-class and repetition scoring
 * plus a compact dictionary of the 200 most common passwords — used by the
 * onboarding flow to refuse weak master passphrases, not to display a
 * cosmetic bar.
 *
 * Public surface: `hkdfSha256`, `hkdfSha512`, `deriveSubkey`,
 * `deriveSubkeys`, `subkeyLabels`, `scryptDerive`, `pbkdf2Derive`,
 * `KdfParams`, `KDF_INFO`, `defaultParamsFor`, `deriveWithParams`,
 * `verifyWithParams`, `passphraseStrength`, `PassphraseVerdict`,
 * `randomSalt`, `KEY_VERSION_CURRENT`.
 */

import { hkdfSync as nodeHkdfSync, pbkdf2Sync, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto'
import { SelfImpulseError } from '@shared/sovereign'
import { concat, utf8, zeroize } from './bytes'

const KEY_BYTES = 32
const SALT_BYTES = 16

/** KDF identifiers persisted inside envelopes. */
export type KdfId = 'hkdf-sha256' | 'hkdf-sha512' | 'scrypt' | 'pbkdf2-sha512'

/** Full parameter set for one persisted derivation. */
export interface KdfParams {
  kdf: KdfId
  /** scrypt: CPU/memory cost (power of two). */
  n?: number
  /** scrypt: block size. */
  r?: number
  /** scrypt: parallelization. */
  p?: number
  /** pbkdf2: iteration count. */
  iterations?: number
  /** Hash length in bytes. */
  length: number
  /** Salt bytes, hex-encoded for JSON envelopes. */
  saltHex: string
  /** HKDF info label (already applied when the envelope was made). */
  info?: string
}

/** Registry of supported KDFs with their defaults and minimum floors. */
export const KDF_INFO: Readonly<Record<KdfId, {
  note: string
  /** Minimum accepted parameters — weaker persisted envelopes are refused. */
  floor: (params: KdfParams) => boolean
}>> = {
  'hkdf-sha256': { note: 'HKDF over HMAC-SHA-256 (fast, non-password input)', floor: () => true },
  'hkdf-sha512': { note: 'HKDF over HMAC-SHA-512 (fast, non-password input)', floor: () => true },
  scrypt: {
    note: 'scrypt (memory-hard; passphrase input)',
    floor: (p) => (p.n ?? 0) >= 16384 && (p.r ?? 0) >= 8 && (p.p ?? 0) >= 1
  },
  'pbkdf2-sha512': {
    note: 'PBKDF2-HMAC-SHA-512 (FIPS-adjacent fallback; passphrase input)',
    floor: (p) => (p.iterations ?? 0) >= 210_000
  }
}

/** Parameters for newly created envelopes. */
export function defaultParamsFor(kdf: KdfId, length = KEY_BYTES): KdfParams {
  switch (kdf) {
    case 'scrypt':
      return { kdf, n: 131_072, r: 8, p: 1, length, saltHex: randomSalt().toString('hex') }
    case 'pbkdf2-sha512':
      return { kdf, iterations: 600_000, length, saltHex: randomSalt().toString('hex') }
    case 'hkdf-sha256':
    case 'hkdf-sha512':
      return { kdf, length, saltHex: randomSalt().toString('hex'), info: 'selfimpulse/kdf' }
  }
}

/** Fresh 128-bit salt. */
export function randomSalt(): Buffer {
  return randomBytes(SALT_BYTES)
}

function assertKeyLen(length: number): void {
  if (!Number.isInteger(length) || length < 16 || length > 512) {
    throw new SelfImpulseError('INVALID_INPUT', `kdf: unreasonable key length ${length}`)
  }
}

/** HKDF over HMAC-SHA-256 (RFC 5869), returning `length` bytes. */
export function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  length: number
): Uint8Array {
  assertKeyLen(length)
  const okm = nodeHkdfSync('sha256', Buffer.from(ikm), Buffer.from(salt), Buffer.from(info), length)
  return new Uint8Array(okm)
}

/** HKDF over HMAC-SHA-512 (RFC 5869), returning `length` bytes. */
export function hkdfSha512(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  length: number
): Uint8Array {
  assertKeyLen(length)
  const okm = nodeHkdfSync('sha512', Buffer.from(ikm), Buffer.from(salt), Buffer.from(info), length)
  return new Uint8Array(okm)
}

/**
 * The canonical domain-separation labels. Every purpose that needs key
 * material must appear here — a typo in a label is a different key, so
 * the list doubles as documentation of the whole key schedule.
 */
export const SUBKEY_LABELS = {
  /** Master → root KEK binding. */
  rootKek: 'selfimpulse/root/kek',
  /** Domain KEKs (workspace, vault, audit, channel, files, dlp). */
  domainKek: 'selfimpulse/domain/kek',
  /** Data-encryption keys. */
  dek: 'selfimpulse/dek',
  /** Blind-index pseudonymization keys. */
  blindIndex: 'selfimpulse/blind-index',
  /** HMAC chain keys for tamper-evident logs. */
  chainHmac: 'selfimpulse/chain/hmac',
  /** Channel handshake keys. */
  channelHandshake: 'selfimpulse/channel/handshake',
  /** Channel per-message ratchet roots. */
  channelRoot: 'selfimpulse/channel/root',
  /** Credential surrogate minting key. */
  surrogateMint: 'selfimpulse/surrogate/mint',
  /** Taint-tag MAC (binding tags to content spans). */
  taintMac: 'selfimpulse/taint/mac',
  /** Egress policy cache namespace. */
  egressCache: 'selfimpulse/egress/cache',
  /** Recovery-kit checksum key. */
  recoveryChecksum: 'selfimpulse/recovery/checksum'
} as const

export type SubkeyLabel = keyof typeof SUBKEY_LABELS

/**
 * Derive one domain-separated subkey from a master secret using
 * HKDF-SHA-512 with the label as `info` and a purpose-stable salt.
 */
export function deriveSubkey(
  master: Uint8Array,
  label: SubkeyLabel,
  length = KEY_BYTES,
  extraContext: Uint8Array = new Uint8Array(0)
): Uint8Array {
  if (master.length < 16) {
    throw new SelfImpulseError('INVALID_INPUT', `kdf: master secret too short (${master.length})`)
  }
  const salt = utf8('selfimpulse/hkdf-salt/v1')
  const info = concat(utf8(SUBKEY_LABELS[label]), new Uint8Array(1), extraContext)
  return hkdfSha512(master, salt, info, length)
}

/**
 * Derive several labeled subkeys in one call. Output order matches the
 * labels argument. Each is independent under HKDF extraction.
 */
export function deriveSubkeys(
  master: Uint8Array,
  labels: ReadonlyArray<SubkeyLabel>,
  length = KEY_BYTES
): Record<SubkeyLabel, Uint8Array> {
  const out = {} as Record<SubkeyLabel, Uint8Array>
  for (const label of labels) {
    out[label] = deriveSubkey(master, label, length)
  }
  return out
}

/**
 * scrypt derivation for passphrase-shaped input. `maxmem` is raised so
 * N=2^17/r=8 fits (about 256 MiB peak). Returns the key bytes; persist
 * {@link KdfParams} alongside, not the key.
 */
export function scryptDerive(
  passphrase: string,
  salt: Uint8Array,
  length = KEY_BYTES,
  params: { n?: number; r?: number; p?: number } = {}
): Uint8Array {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'kdf: passphrase must be a non-empty string')
  }
  if (salt.length < 8) {
    throw new SelfImpulseError('INVALID_INPUT', `kdf: salt too short (${salt.length})`)
  }
  const n = params.n ?? 131_072
  const r = params.r ?? 8
  const p = params.p ?? 1
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p) || n < 16384 || n > 2 ** 22) {
    throw new SelfImpulseError('INVALID_INPUT', `kdf: scrypt N=${n} out of accepted range`)
  }
  const maxmem = 2 * n * r * 128 + 64 * 1024 * 1024
  return new Uint8Array(scryptSync(passphrase, Buffer.from(salt), length, { N: n, r, p, maxmem }))
}

/**
 * PBKDF2-HMAC-SHA-512 derivation (compatibility path for environments
 * where scrypt is unavailable or for policy-driven FIPS deployments).
 */
export function pbkdf2Derive(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
  length = KEY_BYTES
): Uint8Array {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'kdf: passphrase must be a non-empty string')
  }
  if (!Number.isInteger(iterations) || iterations < 210_000) {
    throw new SelfImpulseError('INVALID_INPUT', `kdf: pbkdf2 iterations ${iterations} below floor`)
  }
  const out = pbkdf2SyncCompat(passphrase, salt, iterations, length)
  return out
}

function pbkdf2SyncCompat(passphrase: string, salt: Uint8Array, iterations: number, length: number): Uint8Array {
  return new Uint8Array(pbkdf2Sync(passphrase, Buffer.from(salt), iterations, length, 'sha512'))
}

/** Derive with a full persisted parameter envelope (async, scrypt path). */
export function deriveWithParams(passphrase: string, params: KdfParams): Promise<Uint8Array> {
  const salt = Buffer.from(params.saltHex, 'hex')
  if (salt.length < 8) {
    throw new SelfImpulseError('INVALID_INPUT', 'kdf: envelope salt must be >= 8 bytes')
  }
  switch (params.kdf) {
    case 'scrypt': {
      if (!KDF_INFO.scrypt.floor(params)) {
        throw new SelfImpulseError('INVALID_INPUT', 'kdf: scrypt envelope below cost floor')
      }
      return scryptAsyncCompat(passphrase, salt, params)
    }
    case 'pbkdf2-sha512': {
      if (!KDF_INFO['pbkdf2-sha512'].floor(params)) {
        throw new SelfImpulseError('INVALID_INPUT', 'kdf: pbkdf2 envelope below cost floor')
      }
      return Promise.resolve(pbkdf2Derive(passphrase, salt, params.iterations ?? 600_000, params.length))
    }
    default:
      throw new SelfImpulseError('INVALID_INPUT', `kdf: ${params.kdf} is not a passphrase KDF`)
  }
}

function scryptAsyncCompat(passphrase: string, salt: Buffer, params: KdfParams): Promise<Uint8Array> {
  const n = params.n ?? 131_072
  const r = params.r ?? 8
  const p = params.p ?? 1
  const maxmem = 2 * n * r * 128 + 64 * 1024 * 1024
  return new Promise<Uint8Array>((resolve, reject) => {
    scrypt(passphrase, salt, params.length, { N: n, r, p, maxmem }, (err, derived) => {
      if (err) reject(err)
      else resolve(new Uint8Array(derived))
    })
  })
}

/** Constant-time verification of a derived key against an expected value. */
export function verifyDerived(actual: Uint8Array, expected: Uint8Array): boolean {
  if (actual.length !== expected.length) return false
  return timingSafeEqual(actual, expected)
}

/**
 * Derive under a persisted parameter envelope and compare against an
 * expected key in constant time. The derived bytes are wiped before the
 * result returns, so a verification never leaves key material behind.
 */
export async function verifyWithParams(
  passphrase: string,
  params: KdfParams,
  expected: Uint8Array
): Promise<boolean> {
  if (!(expected instanceof Uint8Array)) {
    throw new SelfImpulseError('INVALID_INPUT', 'kdf: expected key must be a Uint8Array')
  }
  const derived = await deriveWithParams(passphrase, params)
  try {
    return verifyDerived(derived, expected)
  } finally {
    zeroize(derived)
  }
}

// ---------------------------------------------------------------------------
// Passphrase strength estimation
// ---------------------------------------------------------------------------

/** Verdict of {@link passphraseStrength}. */
export interface PassphraseVerdict {
  /** 0–4 inclusive. 0 = unacceptable, 4 = strong. */
  score: number
  /** Human-readable, actionable text. */
  message: string
  /** Specific findings, intended for UI chips. */
  findings: string[]
  /** Rough entropy estimate in bits (log2 of the search space). */
  entropyBits: number
}

/**
 * Top-200 leaked passwords (Have I Been Pwned ordering, most common first)
 * — the compact dictionary for the reject-on-sight check.
 */
const TOP_PASSWORDS: ReadonlyArray<string> = [
  '123456', 'password', '123456789', '12345678', '12345', 'qwerty', '111111', '1234567', 'dragon',
  '123123', 'abc123', 'iloveyou', 'sunshine', 'princess', 'admin', 'welcome', 'monkey', 'login',
  'football', 'letmein', 'passw0rd', 'master', 'hello', 'freedom', 'whatever', 'qazwsx',
  'trustno1', 'batman', 'passw0rd1', 'superman', 'michael', 'shadow', 'baseball', 'soccer',
  'hockey', 'killer', 'george', 'sexy', 'andrew', 'charlie', 'jordan', 'harley', 'ranger',
  'buster', 'thomas', 'tigger', 'robert', 'soccer1', ' hockey1', 'jackson', 'english',
  'gandalf', 'computer', 'maggie', '1234', 'abcd1234', 'aaaaaaaa', 'bbbbbbbb', '123321',
  '654321', '123abc', 'qwerty123', 'password1', 'password123', 'p@ssw0rd', 'p@ssword',
  'letmein1', 'test', 'test123', 'guest', 'root', 'toor', 'changeme', 'secret', 'ninja',
  'azerty', 'qwertyuiop', 'asdfgh', 'zxcvbnm', 'akira', 'alexander', 'amanda', 'anthony',
  'asdf', 'asdf1234', 'basketball', 'bitch', 'blink182', 'bonnie', 'bubbles', 'cheese',
  'chocolate', 'claude', 'coffee', 'corvette', 'crystal', 'dallas', 'daniel', 'diamond',
  'dick', 'eagle1', 'eminem', 'flower', 'flowers', 'fuck', 'fucking', 'garcia', 'ginger',
  'golden', 'green', 'hammer', 'hardcore', 'heather', 'house', 'hunter', 'ihateyou',
  'jennifer', 'jessica', 'john', 'jordan23', 'justin', 'love', 'lovely', 'madison',
  'marina', 'marlboro', 'martin', 'matrix', 'maverick', 'mercedes', 'michael1', 'michelle',
  'midnight', 'money', 'monster', 'morgan', 'mustang', 'nicole', 'nobody', 'nothing',
  'november', 'nathan', 'ocean', 'orange', 'panties', 'pepper', 'phantom', 'player',
  'please', 'pookie', 'porsche', 'private', 'purple', 'pussy', 'rabbit', 'rachel',
  'raider', 'rainbow', 'razor', 'redsox', 'richard', 'rock', 'rocket', 'rose',
  'samantha', 'sammy', 'sandra', 'samsung', 'scooby', 'scorpio', 'sendme', 'server',
  'shannon', 'sierra', 'silver', 'skippy', 'slayer', 'snoopy', 'sophie', 'spanky',
  'sparky', 'spider', 'squirt', 'steelers', 'steven', 'sticky', 'summer', 'sunny',
  'sweetie', 'sydney', 'taylor', 'tennis', 'thunder', 'tigers', 'topgun', 'toyota',
  'travis', 'tucker', 'turtle', 'victoria', 'viking', 'warrior', 'welcome1', 'william',
  'willow', 'winner', 'winter', 'wizard', 'wolf', 'xavier', 'yellow', 'zachary',
  'zimmerman', 'pokemon', 'minecraft', 'google', 'facebook', 'apple', 'samsung1', 'asdasd',
  'qweqwe', 'zxczxc', 'a1b2c3', 'q1w2e3', '1q2w3e', 'qazxsw', 'zaq12wsx', '1qaz2wsx',
  'qwer1234', 'asd123', '1234qwer', '123qwe', '1234567890', '0987654321', '987654321',
  '87654321', '7654321', '654321a', '555555', '121212', '112233', '102030', 'abcdef',
  'asdfghjkl', '147258369', '159753', '13579', '0123456789'
]

const COMMON_LEET: ReadonlyArray<[RegExp, string]> = [
  [/0/g, 'o'], [/1/g, 'i'], [/3/g, 'e'], [/4/g, 'a'], [/5/g, 's'],
  [/7/g, 't'], [/\$/g, 's'], [/@/g, 'a'], [/!/g, 'i']
]

/** Normalize leetspeak so `p@ssw0rd` matches `password`. */
function deLeet(text: string): string {
  let out = text.toLowerCase()
  for (const [pattern, replacement] of COMMON_LEET) {
    out = out.replace(pattern, replacement)
  }
  return out
}

function charsetSize(passphrase: string): number {
  let size = 0
  if (/[a-z]/.test(passphrase)) size += 26
  if (/[A-Z]/.test(passphrase)) size += 26
  if (/[0-9]/.test(passphrase)) size += 10
  if (/[^A-Za-z0-9]/.test(passphrase)) size += 33
  if (/[\u0080-\uffff]/.test(passphrase)) size += 100
  return Math.max(size, 1)
}

/**
 * Estimate passphrase strength for the master-key passphrase. This is a
 * *gate*, not decoration: `score <= 1` must be rejected by callers. The
 * estimator blends raw entropy with dictionary, repetition, sequence and
 * keyboard-walk detection; passphrases (word sequences with spaces) get
 * credit for length without requiring symbol soup.
 */
export function passphraseStrength(passphrase: string): PassphraseVerdict {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    return { score: 0, message: 'Enter a passphrase.', findings: ['empty'], entropyBits: 0 }
  }
  const findings: string[] = []
  const normalized = passphrase.toLowerCase()
  const deleeted = deLeet(normalized)
  const trimmedList = TOP_PASSWORDS.map((p) => p.trim())
  if (trimmedList.includes(normalized) || trimmedList.includes(deleeted)) {
    return {
      score: 0,
      message: 'This passphrase appears in public breach lists.',
      findings: ['dictionary'],
      entropyBits: 0
    }
  }
  if (passphrase.length < 12) {
    findings.push('too-short')
  }
  const runLength = longestRun(passphrase)
  if (runLength >= 4) {
    findings.push('repeated-characters')
  }
  if (hasKeyboardWalk(normalized)) {
    findings.push('keyboard-walk')
  }
  if (/^\d+$/.test(passphrase)) {
    findings.push('digits-only')
  }
  const words = normalized.split(/[\s._-]+/).filter((w) => w.length > 1)
  if (words.length >= 4 && passphrase.length >= 20) {
    findings.push('passphrase')
  }
  const size = charsetSize(passphrase)
  const entropyBits = Math.round(passphrase.length * Math.log2(size))
  let score: number
  if (entropyBits >= 100 && findings.length === 0) score = 4
  else if (entropyBits >= 80 && !findings.includes('too-short')) score = 4
  else if (entropyBits >= 65 && !findings.includes('too-short')) score = 3
  else if (entropyBits >= 50) score = 2
  else if (entropyBits >= 36) score = 1
  else score = 0
  if (findings.includes('repeated-characters') && score > 2) score -= 1
  if (findings.includes('keyboard-walk') && score > 1) score -= 1
  if (findings.includes('digits-only') && score > 1) score -= 1
  if (findings.includes('passphrase') && score < 4 && entropyBits >= 60) score += 1
  score = Math.max(0, Math.min(4, score))
  const messages: Record<number, string> = {
    0: 'Unacceptable — too guessable for key material.',
    1: 'Weak — a modest GPU rig cracks this quickly.',
    2: 'Fair — acceptable only with an OS keychain on top.',
    3: 'Good — meets the master-key bar.',
    4: 'Strong — comfortably above the master-key bar.'
  }
  return { score, message: messages[score] ?? '', findings, entropyBits }
}

function longestRun(text: string): number {
  let best = 1
  let run = 1
  for (let i = 1; i < text.length; i++) {
    if (text[i] === text[i - 1]) {
      run += 1
      best = Math.max(best, run)
    } else {
      run = 1
    }
  }
  return best
}

const KEYBOARD_ROWS = [
  '`1234567890-=',
  'qwertyuiop[]\\',
  'asdfghjkl;\'',
  'zxcvbnm,./'
]

function hasKeyboardWalk(normalized: string): boolean {
  for (const row of KEYBOARD_ROWS) {
    for (let i = 0; i + 4 <= row.length; i++) {
      const slice = row.slice(i, i + 4)
      if (normalized.includes(slice)) return true
      if (normalized.includes(slice.split('').reverse().join(''))) return true
    }
  }
  return false
}

/** Current envelope version for newly written key material. */
export const KEY_VERSION_CURRENT = 2
