/**
 * SelfImpulse — run tokens.
 *
 * A run token is a short-lived capability string minted by the harness when
 * a run (agent execution attempt) is admitted. It binds three things:
 * the run id it was minted for, the wall-clock mint time, and a random
 * nonce that makes every mint unique even for the same run id. The whole
 * payload is authenticated with HMAC-SHA256 under the minter's secret, so a
 * token cannot be forged or retargeted to a different run without the
 * secret.
 *
 * Wire format (version 1):
 *
 * ```text
 * rt1.<base64url(payloadJson)>.<base64url(hmac)>
 * ```
 *
 * `payloadJson` is the canonical JSON of
 * `{ issuedAt, nonce, runId }`, and `hmac` is `HMAC-SHA256(secret,
 * "rt1." || payloadB64)` — the signature covers the exact bytes a verifier
 * will re-read, so any edit to the payload invalidates the MAC. Comparison
 * of the provided and recomputed MACs is constant-time.
 *
 * Tokens are *authenticated*, not encrypted: the run id inside is public
 * (it appears in receipts anyway). What the MAC buys is that only the
 * holder of the secret can mint tokens accepted by `verify`, and that a
 * token minted for run A cannot be replayed as a token for run B.
 *
 * Authentication alone is not enough for a bearer capability:
 *
 * - **Expiry.** A token is only accepted for `ttlMs` after its `issuedAt`
 *   (default 24 hours, configurable per minter). A leaked token stops
 *   working on its own instead of lasting forever.
 * - **Run binding.** `verify` takes the run id the caller is about to
 *   execute and refuses a token minted for any other run, so a token for
 *   one admitted run cannot be presented to start a different one.
 */

import { randomBytes } from 'node:crypto'
import { canonicalJson, isId, SelfImpulseError } from '@shared/contracts'
import { constantTimeEqual, hmacSha256, toHex, utf8Bytes } from './hashing'

export interface RunToken {
  /** Complete wire token: `rt1.<payload>.<mac>`. */
  token: string
  /** The run this token was minted for (`run_…`). */
  runId: string
  /** ISO timestamp of the mint. */
  issuedAt: string
}

/** Minimum secret length — 128 bits of key material at the bare minimum. */
const MIN_SECRET_BYTES = 16

/** Random nonce per mint, hex-encoded in the payload. */
const NONCE_BYTES = 16

/** HMAC-SHA256 output size; used to validate MAC segment length. */
const MAC_BYTES = 32

const TOKEN_PREFIX = 'rt1'

/** Default accepted token age: 24 hours from `issuedAt`. */
export const DEFAULT_RUN_TOKEN_TTL_MS = 24 * 60 * 60 * 1000

/** Process-wide limits and clock hooks for {@link RunTokenMinter}. */
export interface RunTokenMinterOptions {
  /** Maximum accepted age since `issuedAt` (default 24h). Must be positive. */
  ttlMs?: number
  /** Clock override (epoch ms); tests use it to age tokens deterministically. */
  now?: () => number
}

interface RunTokenPayload {
  runId: string
  issuedAt: string
  nonce: string
}

const payloadDecoder = new TextDecoder()

/**
 * Mints and verifies {@link RunToken}s bound to a shared secret.
 *
 * Construct one minter per process with the harness secret; the secret is
 * copied on construction so later mutation of the caller's buffer cannot
 * change minting behavior. Two minters constructed from the same secret
 * bytes interoperate (mint in one, verify in the other) — that is the
 * harness/worker split in practice.
 */
export class RunTokenMinter {
  readonly #secret: Uint8Array
  readonly #ttlMs: number
  readonly #now: () => number

  constructor(secret: Uint8Array, options: RunTokenMinterOptions = {}) {
    if (!(secret instanceof Uint8Array)) {
      throw new SelfImpulseError('INVALID_INPUT', 'RunTokenMinter: secret must be a Uint8Array')
    }
    if (secret.byteLength < MIN_SECRET_BYTES) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `RunTokenMinter: secret must be at least ${MIN_SECRET_BYTES} bytes (got ${secret.byteLength})`
      )
    }
    const ttlMs = options.ttlMs ?? DEFAULT_RUN_TOKEN_TTL_MS
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new SelfImpulseError('INVALID_INPUT', `RunTokenMinter: ttlMs must be a positive number (got ${String(options.ttlMs)})`)
    }
    if (options.now !== undefined && typeof options.now !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'RunTokenMinter: now must be a function when provided')
    }
    this.#secret = new Uint8Array(secret)
    this.#ttlMs = ttlMs
    this.#now = options.now ?? Date.now
  }

  /**
   * Mint a token for `runId`.
   *
   * The run id must be a well-formed `run_…` identifier (from
   * `newId<RunId>('run')`); anything else is rejected so tokens can never
   * smuggle a foreign id shape through the system.
   */
  mint(runId: string): RunToken {
    if (typeof runId !== 'string' || !isId(runId, 'run')) {
      throw new SelfImpulseError('INVALID_INPUT', 'RunTokenMinter.mint: runId must be a run_-prefixed identifier')
    }
    const issuedAt = new Date(this.#now()).toISOString()
    const payload: RunTokenPayload = {
      runId,
      issuedAt,
      nonce: toHex(randomBytes(NONCE_BYTES))
    }
    const payloadB64 = encodeBase64url(utf8Bytes(canonicalJson(payload)))
    const signingInput = `${TOKEN_PREFIX}.${payloadB64}`
    const mac = hmacSha256(this.#secret, utf8Bytes(signingInput))
    return {
      token: `${signingInput}.${encodeBase64url(mac)}`,
      runId,
      issuedAt
    }
  }

  /**
   * Verify a token for the run the caller is about to execute.
   *
   * Never throws for invalid input: malformed tokens, bad MACs, tampered
   * payloads, foreign key material, tokens older than the minter's TTL and
   * tokens minted for a different run all collapse to
   * `{ valid: false, runId: null }`. Callers must not branch on *why* a
   * token failed (the reason is not secret, but there is no need to make
   * the distinction part of the API contract).
   */
  verify(token: string, expectedRunId: string): { valid: boolean; runId: string | null } {
    if (typeof token !== 'string' || token.length === 0) {
      return { valid: false, runId: null }
    }
    if (typeof expectedRunId !== 'string' || !isId(expectedRunId, 'run')) {
      return { valid: false, runId: null }
    }
    const segments = token.split('.')
    if (segments.length !== 3 || segments[0] !== TOKEN_PREFIX) {
      return { valid: false, runId: null }
    }
    const payloadB64 = segments[1]
    const macB64 = segments[2]

    const mac = decodeBase64url(macB64)
    if (mac === null || mac.byteLength !== MAC_BYTES) {
      return { valid: false, runId: null }
    }

    // Recompute over exactly the bytes the token presents as its payload.
    const expected = hmacSha256(this.#secret, utf8Bytes(`${TOKEN_PREFIX}.${payloadB64}`))
    if (!constantTimeEqual(mac, expected)) {
      return { valid: false, runId: null }
    }

    const payloadBytes = decodeBase64url(payloadB64)
    if (payloadBytes === null) {
      return { valid: false, runId: null }
    }
    let payload: unknown
    try {
      payload = JSON.parse(payloadDecoder.decode(payloadBytes))
    } catch {
      return { valid: false, runId: null }
    }
    if (typeof payload !== 'object' || payload === null) {
      return { valid: false, runId: null }
    }
    const { runId, issuedAt, nonce } = payload as Record<string, unknown>
    if (typeof runId !== 'string' || !isId(runId, 'run')) {
      return { valid: false, runId: null }
    }
    if (runId !== expectedRunId) {
      return { valid: false, runId: null }
    }
    if (typeof issuedAt !== 'string' || Number.isNaN(Date.parse(issuedAt))) {
      return { valid: false, runId: null }
    }
    const ageMs = this.#now() - Date.parse(issuedAt)
    // Age must be strictly inside the TTL: a token at its deadline is expired.
    if (!(ageMs < this.#ttlMs)) {
      return { valid: false, runId: null }
    }
    if (typeof nonce !== 'string' || nonce.length < NONCE_BYTES) {
      return { valid: false, runId: null }
    }
    return { valid: true, runId }
  }
}

/** Encode bytes as unpadded base64url (RFC 4648 §5). */
function encodeBase64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url')
}

/**
 * Strict base64url decode: only `[A-Za-z0-9_-]`, and lengths ≡ 1 (mod 4)
 * are rejected (they cannot come from a valid unpadded encoding). Returns
 * null instead of throwing so `verify` can treat garbage as a plain
 * invalid token.
 */
function decodeBase64url(text: string): Uint8Array | null {
  if (text.length === 0 || text.length % 4 === 1) return null
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null
  return new Uint8Array(Buffer.from(text, 'base64url'))
}
