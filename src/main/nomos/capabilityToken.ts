/**
 * Capability tokens — signed, expiring, scoped grants a subsystem presents to
 * cross a privileged boundary without re-prompting a human.
 *
 * THE DESIGN. A token is self-describing:
 *
 *     cap1.<base64url(canonical claims)>.<base64url(HMAC-SHA256)>
 *
 * The claims travel INSIDE the token, so any holder of the key can verify it
 * with no issuer registry and no shared mutable state. The MAC covers the
 * domain tag and the exact encoded payload, so editing one claim invalidates
 * the whole token; the verifier re-encodes the decoded claims and demands the
 * bytes equal the payload it received before trusting any field.
 *
 * A capability is narrower than an identity: it names ONE subject, the exact
 * actions it grants, the resource globs those actions may touch, an expiry and
 * a use budget. `maxUses: 0` means unlimited within the expiry; any positive
 * number is enforced by a per-process counter (`verify` consumes, `verifyOnly`
 * does not). The honest limit, stated where it lives: the counter is in
 * memory, so a token replayed against a DIFFERENT process starts its budget
 * again. What no process can do without the key is mint or alter a token.
 *
 * FAIL CLOSED. Every refusal is a `CapabilityError` with a typed code; there
 * is no path where a malformed, expired, forged, out-of-scope or exhausted
 * token returns claims.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { globMatch } from './glob'

export interface CapabilityClaims {
  /** Who holds the capability, e.g. a run, a connector session, a tool. */
  subject: string
  /** The exact action verbs it grants. */
  actions: string[]
  /** Resource globs the actions apply to (`*`/`?`, case-sensitive). */
  resources: string[]
  /** Epoch ms expiry; 0 means "no expiry" (a caller that wants one sets it). */
  expiresAt: number
  /** Ties the token to one issuance; identical claims still mint the same
   *  token (the MAC is deterministic), so callers that need distinct tokens
   *  vary this. */
  nonce: string
  /** Invocations allowed; 0 means unlimited until expiry. */
  maxUses: number
}

export interface IssuedCapability {
  token: string
  claims: CapabilityClaims
}

export type CapabilityFailure =
  | 'malformed'
  | 'bad-signature'
  | 'expired'
  | 'not-granted'
  | 'exhausted'

export class CapabilityError extends Error {
  constructor(
    readonly code: CapabilityFailure,
    message: string,
    readonly detail: Record<string, unknown> = {}
  ) {
    super(message)
    this.name = 'CapabilityError'
  }
}

/** What a caller is trying to do with a token. */
export interface CapabilityRequest {
  subject: string
  action: string
  resource: string
}

const PREFIX = 'cap1'
const KEY_BYTES = 32
const MAX_ACTIONS = 16
const MAX_RESOURCES = 32

function assertClaims(claims: CapabilityClaims): void {
  if (typeof claims.subject !== 'string' || claims.subject.length === 0 || claims.subject.length > 200) {
    throw new CapabilityError('malformed', 'a capability subject is 1..200 characters')
  }
  if (!Array.isArray(claims.actions) || claims.actions.length === 0 || claims.actions.length > MAX_ACTIONS) {
    throw new CapabilityError('malformed', `a capability grants 1..${MAX_ACTIONS} actions`)
  }
  for (const action of claims.actions) {
    if (typeof action !== 'string' || action.length === 0 || action.length > 120) {
      throw new CapabilityError('malformed', 'every capability action is 1..120 characters')
    }
  }
  if (!Array.isArray(claims.resources) || claims.resources.length === 0 || claims.resources.length > MAX_RESOURCES) {
    throw new CapabilityError('malformed', `a capability covers 1..${MAX_RESOURCES} resources`)
  }
  for (const resource of claims.resources) {
    if (typeof resource !== 'string' || resource.length === 0 || resource.length > 400) {
      throw new CapabilityError('malformed', 'every capability resource is 1..400 characters')
    }
  }
  if (!Number.isSafeInteger(claims.expiresAt) || claims.expiresAt < 0) {
    throw new CapabilityError('malformed', 'a capability expiry is a non-negative safe integer (0 = none)')
  }
  if (typeof claims.nonce !== 'string' || claims.nonce.length > 200) {
    throw new CapabilityError('malformed', 'a capability nonce is a string of at most 200 characters')
  }
  if (!Number.isSafeInteger(claims.maxUses) || claims.maxUses < 0 || claims.maxUses > 1_000_000) {
    throw new CapabilityError('malformed', 'a capability use budget is 0..1000000 (0 = unlimited)')
  }
}

/** The deterministic wire tuple. Arrays are sorted and deduplicated so two
 *  equal capabilities always encode to the same bytes. */
function canonicalClaims(claims: CapabilityClaims): string {
  return JSON.stringify([
    PREFIX,
    claims.subject,
    [...new Set(claims.actions)].sort(),
    [...new Set(claims.resources)].sort(),
    claims.expiresAt,
    claims.nonce,
    claims.maxUses
  ])
}

function normalizeClaims(claims: CapabilityClaims): CapabilityClaims {
  return {
    subject: claims.subject,
    actions: [...new Set(claims.actions)].sort(),
    resources: [...new Set(claims.resources)].sort(),
    expiresAt: claims.expiresAt,
    nonce: claims.nonce,
    maxUses: claims.maxUses
  }
}

function parseTuple(payload: string): CapabilityClaims {
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    throw new CapabilityError('malformed', 'the capability payload is not JSON')
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 7 ||
    parsed[0] !== PREFIX ||
    typeof parsed[1] !== 'string' ||
    !Array.isArray(parsed[2]) ||
    !Array.isArray(parsed[3]) ||
    typeof parsed[4] !== 'number' ||
    typeof parsed[5] !== 'string' ||
    typeof parsed[6] !== 'number'
  ) {
    throw new CapabilityError('malformed', 'the capability payload is not a claims tuple')
  }
  const claims: CapabilityClaims = {
    subject: parsed[1],
    actions: parsed[2] as string[],
    resources: parsed[3] as string[],
    expiresAt: parsed[4],
    nonce: parsed[5],
    maxUses: parsed[6]
  }
  /* The tuple must be exactly what we would have encoded: no duplicate or
   * unsorted entries hiding extra scopes, no extra fields. */
  if (canonicalClaims(claims) !== payload) {
    throw new CapabilityError('malformed', 'the capability payload is not canonically encoded')
  }
  assertClaims(claims)
  return claims
}

/**
 * Issues and checks capability tokens. The key is the whole authority: 32
 * bytes, held by the issuing subsystem, wiped on `dispose()`.
 */
export class CapabilityAuthority {
  private key: Buffer
  private readonly uses = new Map<string, number>()

  constructor(options: { key?: Buffer | Uint8Array } = {}) {
    const key = options.key
    if (key !== undefined) {
      if (key.length !== KEY_BYTES) {
        throw new CapabilityError('malformed', `a capability key is exactly ${KEY_BYTES} bytes, got ${key.length}`)
      }
      this.key = Buffer.from(key)
    } else {
      this.key = randomBytes(KEY_BYTES)
    }
  }

  /** Replace the key (rotation). Tokens minted under the old key stop
   *  verifying; use counts start over because the tokens are new. */
  rotateKey(key: Buffer | Uint8Array): void {
    if (key.length !== KEY_BYTES) {
      throw new CapabilityError('malformed', `a capability key is exactly ${KEY_BYTES} bytes, got ${key.length}`)
    }
    this.key.fill(0)
    this.key = Buffer.from(key)
    this.uses.clear()
  }

  dispose(): void {
    this.key.fill(0)
    this.uses.clear()
  }

  private macOf(payload: string): Buffer {
    return createHmac('sha256', this.key).update(`${PREFIX}.${payload}`, 'utf8').digest()
  }

  /** Mint a token for these claims. Validates before anything is encoded. */
  issue(claims: CapabilityClaims): IssuedCapability {
    assertClaims(claims)
    const normalized = normalizeClaims(claims)
    const payload = Buffer.from(canonicalClaims(normalized), 'utf8').toString('base64url')
    const token = `${PREFIX}.${payload}.${this.macOf(payload).toString('base64url')}`
    return { token, claims: normalized }
  }

  /** Decode and authenticate a token without checking a request. Throws a
   *  typed error when it is malformed or forged. */
  decode(token: string): CapabilityClaims {
    if (typeof token !== 'string') {
      throw new CapabilityError('malformed', 'a capability token is a string')
    }
    const parts = token.split('.')
    if (parts.length !== 3 || parts[0] !== PREFIX || parts[1].length === 0 || parts[2].length === 0) {
      throw new CapabilityError('malformed', `a capability token is "${PREFIX}.<payload>.<mac>"`)
    }
    const payload = parts[1]
    /* Authenticate BEFORE parsing: an unauthenticated payload must never reach
     * the claims validator, and a tampered one is always reported as a bad
     * signature rather than a parse quirk. */
    const expected = this.macOf(payload)
    let presented: Buffer
    try {
      presented = Buffer.from(parts[2], 'base64url')
    } catch {
      throw new CapabilityError('bad-signature', 'the capability MAC is not base64url')
    }
    if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) {
      throw new CapabilityError('bad-signature', 'the capability was not minted with this key, or it was altered')
    }
    return parseTuple(Buffer.from(payload, 'base64url').toString('utf8'))
  }

  private checkRequest(claims: CapabilityClaims, request: CapabilityRequest, now: number): void {
    if (claims.expiresAt !== 0 && now > claims.expiresAt) {
      throw new CapabilityError('expired', 'the capability has expired', { subject: claims.subject })
    }
    if (claims.subject !== request.subject) {
      throw new CapabilityError('not-granted', 'the capability belongs to a different subject', {
        subject: request.subject
      })
    }
    if (!claims.actions.includes(request.action)) {
      throw new CapabilityError('not-granted', 'the capability does not grant this action', {
        action: request.action
      })
    }
    if (!claims.resources.some((pattern) => globMatch(pattern, request.resource, { caseSensitive: true }))) {
      throw new CapabilityError('not-granted', 'the capability does not cover this resource', {
        resource: request.resource
      })
    }
  }

  /** Verify without spending a use. */
  verifyOnly(token: string, request: CapabilityRequest, now = Date.now()): CapabilityClaims {
    const claims = this.decode(token)
    this.checkRequest(claims, request, now)
    return claims
  }

  /**
   * Verify AND spend one use when the token carries a budget. Throws
   * `CapabilityError` with code `exhausted` when the budget is gone. A token
   * that fails any other check is not counted against the budget.
   */
  verify(token: string, request: CapabilityRequest, now = Date.now()): CapabilityClaims {
    const claims = this.verifyOnly(token, request, now)
    if (claims.maxUses > 0) {
      const used = this.uses.get(token) ?? 0
      if (used >= claims.maxUses) {
        throw new CapabilityError('exhausted', 'the capability has no uses left', {
          subject: claims.subject,
          maxUses: claims.maxUses
        })
      }
      this.uses.set(token, used + 1)
    }
    return claims
  }

  /** Uses left for a token this process has seen, or null when it is
   *  unlimited here. Throws a typed `CapabilityError` when the token is
   *  malformed or forged. */
  remainingUses(token: string): number | null {
    const claims = this.decode(token)
    if (claims.maxUses === 0) return null
    return Math.max(0, claims.maxUses - (this.uses.get(token) ?? 0))
  }
}
