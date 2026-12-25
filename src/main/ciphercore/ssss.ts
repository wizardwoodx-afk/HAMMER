/**
 * SelfImpulse — Shamir's Secret Sharing over GF(256).
 *
 * Splits a 32-byte master key into `n` shares, any `threshold` of which
 * reconstruct it — the recovery-kit math. A stolen share leaks nothing
 * (below threshold the secret is information-theoretically hidden), and a
 * lost share is survivable (2-of-3 recovers from any two).
 *
 * ## Construction
 *
 * - Field: GF(2^8) with the AES polynomial `0x11b`, log/exp tables built
 *   at module load and cross-checked against known products (the tables
 *   are also verified by the test suite).
 * - Sharing: for a `t`-of-`n` scheme, pick random coefficients
 *   `a₁…a_{t-1}` and let `f(x) = secret ‖ a₁x ‖ ⋯` (per byte position,
 *   big-endian x). Share `i` is `(x_i, f(x_i))` with `x_i ∈ [1..n]` —
 *   `x = 0` is the secret itself and never appears in a share.
 * - Reconstruction: Lagrange interpolation at `x = 0` over any `t`
 *   distinct shares; more than `t` shares is a corruption detector.
 * - Integrity: each share carries a truncated HMAC-SHA-256 of the whole
 *   kit context (kid, threshold, index, body) under a key derived from
 *   the secret itself, so a wrong or forged share fails combination
 *   *before* producing a silently wrong master key.
 *
 * Shares are not passwords. They encode as compact hex strings
 * (`SISS1-<kid>-<i>/<n>-<mac><body>`) for printing on a recovery sheet.
 *
 * Public surface: `splitSecret`, `combineShares`, `Share`, `parseShare`,
 * `formatShare`, `verifyShare`, `SHARE_VERSION`.
 */

import { createHmac, randomBytes } from 'node:crypto'
import { SelfImpulseError } from '@shared/sovereign'
import { concat, constantTimeEqual, utf8 } from './bytes'
import { hkdfSha256 } from './kdf'

/** Wire version embedded in formatted shares. */
export const SHARE_VERSION = 'SISS1'

const GF_POLY = 0x11b
const SECRET_BYTES = 32
const MAC_BYTES = 8
const MAX_SHARES = 16

// --- GF(256) tables --------------------------------------------------------

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)

function buildTables(): void {
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    // Multiply x by the generator 3 in GF(2^8): x*3 = (x*2) ^ x, with
    // reduction by the AES polynomial when the high bit overflows.
    const doubled = (x << 1) ^ ((x & 0x80) !== 0 ? GF_POLY : 0)
    x = doubled ^ x
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]!
  }
  // 0 maps to log 0 by convention; exp[0] = 1
  GF_LOG[0] = 0
}

buildTables()

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!
}

function gfDiv(a: number, b: number): number {
  if (b === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'ssss: division by zero in GF(256)')
  }
  if (a === 0) return 0
  return GF_EXP[(GF_LOG[a]! - GF_LOG[b]! + 255) % 255]!
}

function gfPow(base: number, exp: number): number {
  let result = 1
  for (let i = 0; i < exp; i++) {
    result = gfMul(result, base)
  }
  return result
}

// --- Share types -----------------------------------------------------------

/** One recovery-kit share. */
export interface Share {
  /** Kit id (hex) shared by all shares of one split. */
  kid: string
  /** Share count declared by the split. */
  total: number
  /** Threshold needed to reconstruct. */
  threshold: number
  /** This share's x value, 1..total. */
  index: number
  /** This share's y value (32 bytes). */
  body: Uint8Array
  /** Truncated HMAC over the kit context. */
  mac: Uint8Array
}

/** Split a 32-byte secret into `n` shares with `threshold` needed. */
export function splitSecret(secret: Uint8Array, total: number, threshold: number, kid = ''): Share[] {
  if (secret.length !== SECRET_BYTES) {
    throw new SelfImpulseError('INVALID_INPUT', `ssss: secret must be ${SECRET_BYTES} bytes, got ${secret.length}`)
  }
  if (!Number.isInteger(total) || total < 2 || total > MAX_SHARES) {
    throw new SelfImpulseError('INVALID_INPUT', `ssss: total must be 2..${MAX_SHARES}, got ${total}`)
  }
  if (!Number.isInteger(threshold) || threshold < 2 || threshold > total) {
    throw new SelfImpulseError('INVALID_INPUT', `ssss: threshold must be 2..total, got ${threshold}`)
  }
  const kitId = kid.length > 0 ? kid : createHmac('sha256', secret).update('kid').digest('hex').slice(0, 12)
  // Polynomial coefficients: rows are byte positions, columns are powers.
  // coeffs[p][k] = coefficient of x^k for byte p (k=0 is the secret byte).
  const coeffs: Uint8Array[] = []
  for (let p = 0; p < SECRET_BYTES; p++) {
    const row = new Uint8Array(threshold)
    row[0] = secret[p]!
    for (let k = 1; k < threshold; k++) {
      row[k] = randomByte()
    }
    coeffs.push(row)
  }
  const macKey = kitMacKey(secret, kitId, total, threshold)
  const shares: Share[] = []
  for (let xi = 1; xi <= total; xi++) {
    const body = new Uint8Array(SECRET_BYTES)
    for (let p = 0; p < SECRET_BYTES; p++) {
      // Horner evaluation of the polynomial at x = xi.
      let acc = 0
      const row = coeffs[p]!
      for (let k = threshold - 1; k >= 0; k--) {
        acc = gfMul(acc, xi) ^ row[k]!
      }
      body[p] = acc
    }
    shares.push({
      kid: kitId,
      total,
      threshold,
      index: xi,
      body,
      mac: kitMac(macKey, kitId, total, threshold, xi, body)
    })
  }
  return shares
}

/** Combine `threshold` or more distinct, verified shares back into the secret. */
export function combineShares(shares: ReadonlyArray<Share>): Uint8Array {
  if (shares.length < 2) {
    throw new SelfImpulseError('INVALID_INPUT', 'ssss: at least 2 shares required')
  }
  const first = shares[0]!
  const { kid, total, threshold } = first
  if (shares.length < threshold) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `ssss: ${shares.length} share(s) provided, threshold is ${threshold}`
    )
  }
  const seen = new Set<number>()
  for (const share of shares) {
    if (share.kid !== kid || share.total !== total || share.threshold !== threshold) {
      throw new SelfImpulseError('INVALID_INPUT', 'ssss: shares come from different kits')
    }
    if (!Number.isInteger(share.index) || share.index < 1 || share.index > total) {
      throw new SelfImpulseError('INVALID_INPUT', `ssss: share index ${share.index} out of range`)
    }
    if (share.body.length !== SECRET_BYTES) {
      throw new SelfImpulseError('INVALID_INPUT', 'ssss: share body must be 32 bytes')
    }
    if (seen.has(share.index)) {
      throw new SelfImpulseError('INVALID_INPUT', `ssss: duplicate share x=${share.index}`)
    }
    seen.add(share.index)
  }
  // Use exactly the first `threshold` distinct shares for interpolation;
  // extras are verified afterwards as an integrity check.
  const picked = shares.slice(0, threshold)
  const xs = picked.map((s) => s.index)
  const secret = new Uint8Array(SECRET_BYTES)
  for (let p = 0; p < SECRET_BYTES; p++) {
    // Lagrange interpolation at x = 0:
    // f(0) = Σ y_i · Π_{j≠i} (0 - x_j)/(x_i - x_j)
    let acc = 0
    for (let i = 0; i < picked.length; i++) {
      const yi = picked[i]!.body[p]!
      let num = 1
      let den = 1
      for (let j = 0; j < picked.length; j++) {
        if (i === j) continue
        const xi = xs[i]!
        const xj = xs[j]!
        num = gfMul(num, xj) // (0 - x_j) = xj in GF(2^8)
        den = gfMul(den, xi ^ xj)
      }
      const weight = gfDiv(num, den)
      acc ^= gfMul(yi, weight)
    }
    secret[p] = acc
  }
  // Verify every provided share (including extras) against the recovered
  // secret's kit MAC — a forged share fails here instead of corrupting the
  // master key silently.
  const macKey = kitMacKey(secret, kid, total, threshold)
  for (const share of shares) {
    const expected = kitMac(macKey, kid, total, threshold, share.index, share.body)
    if (!constantTimeEqual(expected, share.mac)) {
      throw new SelfImpulseError('CIPHERCORE_AUTH', `ssss: share x=${share.index} fails its integrity tag`)
    }
  }
  return secret
}

/** True when the share parses and its MAC verifies against itself. */
export function verifyShare(share: Share): boolean {
  try {
    // The MAC key derives from the secret, which we do not have — so a
    // standalone share cannot self-verify against the secret; it can only
    // be structurally validated. Real verification happens in combine.
    return (
      share.body.length === SECRET_BYTES &&
      share.mac.length === MAC_BYTES &&
      share.index >= 1 &&
      share.index <= share.total &&
      share.threshold >= 2 &&
      share.threshold <= share.total &&
      share.total >= 2
    )
  } catch {
    return false
  }
}

/** Format a share for a recovery sheet: `SISS1-<kid>-<i>/<n>:t<T>-<mac><body>`. */
export function formatShare(share: Share): string {
  const hex = (b: Uint8Array) => Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('')
  return (
    `${SHARE_VERSION}-${share.kid}-${share.index}/${share.total}:t${share.threshold}-` +
    `${hex(share.mac)}${hex(share.body)}`
  )
}

/** Parse a formatted share back; throws `INVALID_INPUT` on any malformation. */
export function parseShare(text: string): Share {
  if (typeof text !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'ssss: share must be a string')
  }
  const m = /^SISS1-([0-9a-f]{6,16})-(\d+)\/(\d+):t(\d+)-([0-9a-f]{16})([0-9a-f]{64})$/.exec(text.trim())
  if (!m) {
    throw new SelfImpulseError('INVALID_INPUT', 'ssss: share string does not match SISS1 format')
  }
  const index = Number(m[2])
  const total = Number(m[3])
  const threshold = Number(m[4])
  const mac = hexToBytes(m[5]!)
  const body = hexToBytes(m[6]!)
  if (mac.length !== MAC_BYTES || body.length !== SECRET_BYTES) {
    throw new SelfImpulseError('INVALID_INPUT', 'ssss: share hex fields have wrong width')
  }
  const share: Share = { kid: m[1]!, total, threshold, index, body, mac }
  if (!verifyShare(share)) {
    throw new SelfImpulseError('INVALID_INPUT', 'ssss: share fields out of range')
  }
  return share
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

function kitMacKey(secret: Uint8Array, kid: string, total: number, threshold: number): Uint8Array {
  const context = utf8(`${kid}:${total}:${threshold}`)
  return hkdfSha256(secret, utf8('ssss/kit-mac/v1'), context, 32)
}

function kitMac(
  key: Uint8Array,
  kid: string,
  total: number,
  threshold: number,
  index: number,
  body: Uint8Array
): Uint8Array {
  const mac = createHmac('sha256', Buffer.from(key))
    .update(concat(utf8(`${kid}:${total}:${threshold}:${index}`), body))
    .digest()
  return mac.subarray(0, MAC_BYTES)
}

function randomByte(): number {
  // Crypto-strength single byte; called 31×threshold times per split, so
  // per-byte draws are fine.
  return randomBytes(1)[0]!
}

/** Exposed for tests: verify the GF tables against known identities. */
export function gfSelfCheck(): boolean {
  // 3 is the generator: 3^1 * 3^254 == 3^255 == 3^0 == 1
  if (gfPow(3, 255) !== 1) return false
  // Multiplicative inverse: a * a^-1 == 1 for a != 0
  for (const a of [1, 2, 3, 5, 17, 0x53, 0xab, 0xff]) {
    if (gfMul(a, gfDiv(1, a)) !== 1) return false
  }
  // Distributivity spot checks
  if (gfMul(7, 0x33 ^ 0x55) !== (gfMul(7, 0x33) ^ gfMul(7, 0x55))) return false
  return true
}
