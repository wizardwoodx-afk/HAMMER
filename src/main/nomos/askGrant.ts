/**
 * Ask-grant proofs — a short-lived, HMAC-bound proof that a person already
 * approved one exact action.
 *
 * WHY THIS EXISTS. A `steer` verdict stops the action and waits for a human.
 * The human's approval arrives as a separate, later message, and the retried
 * action has to be recognisably the SAME action or the approval means nothing.
 * This module mints that proof after an approval and verifies it on the retry:
 *
 *   - it binds the exact tuple a retry must repeat: agent, principal, tool,
 *     capability and a digest of the arguments (so "approve npm test" cannot
 *     authorize `rm -rf`);
 *   - it carries an explicit expiry, signed INTO the MAC, so a proof cannot be
 *     extended by editing the token;
 *   - it is verified in constant time and can be consumed once.
 *
 * WHAT IS OURS, DELIBERATELY. The proof is a keyed MAC over a length-prefixed
 * canonical encoding (no field separator can be forged from field content),
 * and the key is a 32-byte secret held by the authority that mints it. This is
 * symmetric by design: the same process mints and checks the proof, so there
 * is no third party to verify it and an asymmetric signature would add key
 * management without adding trust. The audit log's Ed25519 chain is where
 * asymmetric evidence lives.
 *
 * FAIL CLOSED. Verification returns a typed result, never a boolean guess and
 * never a throw: a malformed, expired, forged or wrong-target proof is a
 * refusal with the reason recorded. The gate treats anything but `ok: true`
 * as "still steered".
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/** The exact action a grant approves. Every field is bound into the MAC. */
export interface AskGrantTarget {
  /** The agent that proposed the action. */
  agentId: string
  /** On whose authority it acts. */
  principalId: string
  /** The tool/action name as the gate knows it. */
  tool: string
  /** The scoped capability the gate resolved for the action. */
  capability: string
  /** A digest of the exact arguments, so the approval covers this call only.
   *  See `askGrantArgsDigest`. Empty string when the action has no arguments. */
  resource: string
}

/** Why a grant was refused. Typed so callers can tell a forgery from staleness. */
export type AskGrantFailure = 'malformed' | 'expired' | 'mismatch' | 'reused'

export type AskGrantVerification =
  | { ok: true; expiresAt: number }
  | { ok: false; reason: AskGrantFailure; message: string }

/** Five minutes: long enough for a person to read the card and retry, short
 *  enough that a captured proof is not a standing permission. */
export const DEFAULT_ASK_GRANT_TTL_MS = 5 * 60_000

/** The longest TTL the authority will mint, so a caller cannot create a
 *  forever-approval with one argument. */
export const MAX_ASK_GRANT_TTL_MS = 24 * 60 * 60_000

const TOKEN_PREFIX = 'grant-'
const KEY_BYTES = 32

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

/** Deterministic deep key sort: the same arguments always digest identically,
 *  whatever order the object's keys were built in. */
function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortDeep((value as Record<string, unknown>)[key])
    }
    return out
  }
  return value
}

/**
 * The argument binding: a SHA-256 over canonical JSON. Hashing (rather than
 * embedding) keeps the target a fixed size whatever the call carries, and the
 * canonical form keeps key order from changing an approval's identity.
 */
export function askGrantArgsDigest(args: Record<string, unknown>): string {
  return `args:${sha256Hex(JSON.stringify(sortDeep(args)))}`
}

function canonicalTarget(target: AskGrantTarget): string {
  /* Length-prefixed fields: `s|a` and `s` + `a` can never collide. */
  const fields: Array<[string, string]> = [
    ['agent', target.agentId],
    ['principal', target.principalId],
    ['tool', target.tool],
    ['capability', target.capability],
    ['resource', target.resource]
  ]
  return fields.map(([name, value]) => `${name}:${value.length}:${value}`).join('|')
}

function writeU64be(value: number): Buffer {
  const buffer = Buffer.alloc(8)
  buffer.writeBigUInt64BE(BigInt(value))
  return buffer
}

/**
 * Issues and checks ask grants. One authority per gate; the key never leaves
 * the process and is wiped on `dispose()`.
 */
export class AskGrantAuthority {
  private key: Buffer
  private readonly used = new Set<string>()
  private readonly maxTtlMs: number

  constructor(options: { key?: Buffer | Uint8Array; maxTtlMs?: number } = {}) {
    const key = options.key
    if (key !== undefined) {
      if (key.length !== KEY_BYTES) {
        throw new Error(`an ask-grant key is exactly ${KEY_BYTES} bytes, got ${key.length}`)
      }
      this.key = Buffer.from(key)
    } else {
      this.key = randomBytes(KEY_BYTES)
    }
    this.maxTtlMs = Math.min(options.maxTtlMs ?? MAX_ASK_GRANT_TTL_MS, MAX_ASK_GRANT_TTL_MS)
  }

  /** Replace the key (rotation). Every grant minted under the old key stops
   *  verifying, which is exactly what a rotation is for. */
  rotateKey(key: Buffer | Uint8Array): void {
    if (key.length !== KEY_BYTES) {
      throw new Error(`an ask-grant key is exactly ${KEY_BYTES} bytes, got ${key.length}`)
    }
    this.key.fill(0)
    this.key = Buffer.from(key)
    this.used.clear()
  }

  /** Drop the key material and the used-grant set. */
  dispose(): void {
    this.key.fill(0)
    this.used.clear()
  }

  private mac(target: AskGrantTarget, expiresAt: number): Buffer {
    const payload = Buffer.concat([
      Buffer.from(`ask-grant-v1|${canonicalTarget(target)}|`, 'utf8'),
      writeU64be(expiresAt)
    ])
    return createHmac('sha256', this.key).update(payload).digest()
  }

  /**
   * Mint a proof for exactly this target. The TTL is clamped to the authority's
   * maximum and must be positive; a non-positive TTL is a caller bug, refused
   * rather than silently minting an already-expired proof.
   */
  mint(target: AskGrantTarget, ttlMs = DEFAULT_ASK_GRANT_TTL_MS, now = Date.now()): string {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new Error('an ask grant needs a positive lifetime')
    }
    const ttl = Math.min(Math.floor(ttlMs), this.maxTtlMs)
    const expiresAt = Math.floor(now) + ttl
    const mac = this.mac(target, expiresAt)
    return `${TOKEN_PREFIX}${expiresAt.toString(36)}-${mac.toString('base64url')}`
  }

  /**
   * Check a proof against the target it claims to approve, without spending it.
   * Never throws: every failure is a typed refusal.
   */
  verify(grant: string, target: AskGrantTarget, now = Date.now()): AskGrantVerification {
    if (typeof grant !== 'string' || !grant.startsWith(TOKEN_PREFIX)) {
      return { ok: false, reason: 'malformed', message: 'an ask grant starts with "grant-"' }
    }
    const dash = grant.indexOf('-', TOKEN_PREFIX.length)
    if (dash < 0) {
      return { ok: false, reason: 'malformed', message: 'an ask grant carries an expiry and a MAC' }
    }
    const exp = Number.parseInt(grant.slice(TOKEN_PREFIX.length, dash), 36)
    if (!Number.isSafeInteger(exp) || exp <= 0) {
      return { ok: false, reason: 'malformed', message: 'the ask grant expiry is not a valid timestamp' }
    }
    let presented: Buffer
    try {
      presented = Buffer.from(grant.slice(dash + 1), 'base64url')
    } catch {
      return { ok: false, reason: 'malformed', message: 'the ask grant MAC is not base64url' }
    }
    if (presented.length !== 32) {
      return { ok: false, reason: 'malformed', message: 'the ask grant MAC is not 32 bytes' }
    }
    const expected = this.mac(target, exp)
    if (!timingSafeEqual(presented, expected)) {
      return {
        ok: false,
        reason: 'mismatch',
        message: 'the ask grant was not minted for this exact action, or it is forged'
      }
    }
    if (now > exp) {
      return { ok: false, reason: 'expired', message: 'the ask grant has expired; approve the action again' }
    }
    return { ok: true, expiresAt: exp }
  }

  /**
   * Verify and spend: a proof approves one retry, not a standing permission.
   * A second call with the same token is refused as `reused`, even inside its
   * TTL. The used set is per process; the MAC, not the set, is what makes a
   * forged token impossible.
   */
  consume(grant: string, target: AskGrantTarget, now = Date.now()): AskGrantVerification {
    const checked = this.verify(grant, target, now)
    if (!checked.ok) return checked
    if (this.used.has(grant)) {
      return { ok: false, reason: 'reused', message: 'the ask grant was already spent; approve the action again' }
    }
    this.used.add(grant)
    return checked
  }
}
