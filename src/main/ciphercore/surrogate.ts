/**
 * SelfImpulse — credential surrogation authority.
 *
 * "Capability without possession": the fix for the multi-agent desktop-platform
 * weakness where any agent that can read a connector token can leak it.
 * In SelfImpulse the model NEVER sees a secret value:
 *
 * ```text
 *   coworker tool call ──▶ surrogate grant (HMAC token, scoped)
 *                          ┌──────────────────────────────────────┐
 *                          │ purpose, tool, scope, kid, quota,    │
 *                          │ expires, requestedBy, runId        │
 *                          └──────────────────────────────────────┘
 *   executor (main, privileged) ──▶ exchange token for the real secret
 *   provider call (in-flight only) ──▶ secret zeroized after the call
 *   tool result to the model ──▶ scrubbed: the secret never echoes back
 * ```
 *
 * The token is bound to (tool, purpose, scope, requester, run, window,
 * uses). It cannot be replayed into a different tool, a different run, a
 * different coworker, or after its quota or window expires. Every mint
 * and redemption is recorded in the surrogate ledger, which is itself a
 * `TamperLog` stream — an auditor can answer "which secret did which
 * coworker use, when, under whose authority" without ever seeing secret
 * values.
 *
 * Grants also carry **result-scrubbing policy**: after the provider call,
 * the tool result passes through the redaction engine with the used
 * secret pinned, so even a provider that echoes credentials in its
 * response cannot smuggle the value back into model context.
 *
 * Public surface: `SurrogateAuthority`, `SurrogateGrant`,
 * `SurrogateRequest`, `RedemptionContext`, `RedemptionResult`,
 * `GrantStatus`, `SURROGATE_PREFIX`, `MAX_USES`, `TTL_MS_DEFAULT`.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { SelfImpulseError } from '@shared/sovereign'
import { concat, toB64Url, toHex, u64le, utf8 } from './bytes'
import { hkdfSha256 } from './kdf'

/** Wire prefix so tokens are recognizable in logs (and scrubbed on sight). */
export const SURROGATE_PREFIX = 'sg_'
/** Default token lifetime: 15 minutes. */
export const TTL_MS_DEFAULT = 15 * 60 * 1000
/** Default use quota: single use. */
export const MAX_USES = 1
/** Absolute use quota ceiling (defense against fat-fingered policy). */
export const USE_CEILING = 64
/** Absolute TTL ceiling: 24 hours. */
export const TTL_CEILING_MS = 24 * 60 * 60 * 1000

/** What a grant token looks like. */
export interface SurrogateGrant {
  token: string
  /** Which vault entry this unlocks. */
  secretKid: string
  /** Tool id the grant is valid for. */
  tool: string
  /** Purpose tag recorded in the ledger. */
  purpose: string
  /** Scope id (workspace, integration, account…) the tool call must carry. */
  scope: string
  /** Requesting coworker id. */
  requestedBy: string
  /** Run id the grant is bound to. */
  runId: string
  uses: number
  maxUses: number
  expiresAt: string
  createdAt: string
}

/** Request shape for `mint`. */
export interface SurrogateRequest {
  secretKid: string
  tool: string
  purpose: string
  scope: string
  requestedBy: string
  runId: string
  maxUses?: number
  ttlMs?: number
}

/** Context presented at redemption. */
export interface RedemptionContext {
  token: string
  tool: string
  purpose: string
  scope: string
  requestedBy: string
  runId: string
  /** `secretAccessor` runs inside the privileged executor only. */
  secretAccessor: (secretKid: string) => Promise<Uint8Array>
  /** Optional result the caller wants scrubbed before model exposure. */
  resultToScrub?: Uint8Array
}

/** Redemption outcome. */
export interface RedemptionResult {
  ok: boolean
  /** The secret, valid only inside the caller's immediate operation. */
  secret: Uint8Array
  /** The scrubbed result (or the input when nothing matched). */
  scrubbedResult?: Uint8Array
  grant: SurrogateGrant
}

/** Ledger row (no secret values — token digests only). */
interface LedgerRow {
  at: string
  kind: 'mint' | 'redeem' | 'reject' | 'expire'
  grantDigest: string
  detail: string
}

/**
 * The authority. Holds the minting key (derived from the ciphercore
 * hierarchy `surrogate` domain) and the in-memory grant table; the
 * composition root persists the ledger through `onLedger`.
 */
export class SurrogateAuthority {
  readonly #mintKey: Uint8Array
  #grants = new Map<string, SurrogateGrant & { digest: string }>()
  #ledger: LedgerRow[] = []
  #onLedger: ((row: LedgerRow) => void) | null = null
  #now: () => Date

  constructor(opts: {
    /** 32-byte minting key (deriveSubkey(master, 'surrogateMint')). */
    mintKey: Uint8Array
    /** Clock seam for tests. */
    now?: () => Date
    /** Ledger sink (wire to a TamperLog stream in production). */
    onLedger?: (row: LedgerRow) => void
  }) {
    if (opts?.mintKey?.length !== 32) {
      throw new SelfImpulseError('INVALID_INPUT', 'surrogate: mint key must be 32 bytes')
    }
    this.#mintKey = opts.mintKey
    this.#now = opts.now ?? (() => new Date())
    this.#onLedger = opts.onLedger ?? null
  }

  /** Mint a grant. The caller records the token in the tool-call payload. */
  async mint(request: SurrogateRequest): Promise<SurrogateGrant> {
    if (typeof request?.secretKid !== 'string' || request.secretKid.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'surrogate: secretKid required')
    }
    if (typeof request.tool !== 'string' || request.tool.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'surrogate: tool required')
    }
    if (typeof request.purpose !== 'string' || request.purpose.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'surrogate: purpose required')
    }
    if (typeof request.scope !== 'string' || request.scope.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'surrogate: scope required')
    }
    if (typeof request.requestedBy !== 'string' || request.requestedBy.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'surrogate: requestedBy required')
    }
    if (typeof request.runId !== 'string' || request.runId.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'surrogate: runId required')
    }
    const maxUses = request.maxUses ?? MAX_USES
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > USE_CEILING) {
      throw new SelfImpulseError('INVALID_INPUT', `surrogate: maxUses out of range 1..${USE_CEILING}`)
    }
    const ttlMs = request.ttlMs ?? TTL_MS_DEFAULT
    if (!Number.isInteger(ttlMs) || ttlMs < 1000 || ttlMs > TTL_CEILING_MS) {
      throw new SelfImpulseError('INVALID_INPUT', 'surrogate: ttlMs out of range 1s..24h')
    }
    const createdAt = this.#now()
    const expiresAt = new Date(createdAt.getTime() + ttlMs)
    const grant: SurrogateGrant = {
      token: '',
      secretKid: request.secretKid,
      tool: request.tool,
      purpose: request.purpose,
      scope: request.scope,
      requestedBy: request.requestedBy,
      runId: request.runId,
      uses: 0,
      maxUses,
      expiresAt: expiresAt.toISOString(),
      createdAt: createdAt.toISOString()
    }
    const token = this.tokenFor(grant)
    grant.token = SURROGATE_PREFIX + token
    this.#grants.set(token, { ...grant, digest: digestOf(grant, token) })
    this.record({ kind: 'mint', grant, detail: `minted for ${request.tool}/${request.purpose}` })
    return grant
  }

  /**
   * Redeem a grant: verify every binding, check quota and window, then
   * fetch the secret through the privileged accessor. This method runs
   * in the executor boundary — never expose its return value to model
   * context.
   */
  async redeem(context: RedemptionContext): Promise<RedemptionResult> {
    const token = stripPrefix(context?.token)
    const entry = this.#grants.get(token)
    const grant: SurrogateGrant | undefined = entry
    if (!grant || !entry) {
      this.recordReject(token, 'unknown grant')
      throw new SelfImpulseError('SURROGATE_INVALID', 'surrogate: unknown grant token')
    }
    const mismatches: string[] = []
    if (context.tool !== grant.tool) mismatches.push('tool')
    if (context.purpose !== grant.purpose) mismatches.push('purpose')
    if (context.scope !== grant.scope) mismatches.push('scope')
    if (context.requestedBy !== grant.requestedBy) mismatches.push('requestedBy')
    if (context.runId !== grant.runId) mismatches.push('runId')
    if (mismatches.length > 0) {
      this.recordReject(token, `binding mismatch: ${mismatches.join(', ')}`)
      throw new SelfImpulseError('SURROGATE_INVALID', `surrogate: binding mismatch (${mismatches.join(', ')})`)
    }
    if (grant.uses >= grant.maxUses) {
      this.recordReject(token, 'quota exhausted')
      throw new SelfImpulseError('SURROGATE_EXPIRED', 'surrogate: grant quota exhausted')
    }
    if (this.#now().getTime() >= Date.parse(grant.expiresAt)) {
      this.#grants.delete(token)
      this.recordReject(token, 'ttl exceeded')
      throw new SelfImpulseError('SURROGATE_EXPIRED', 'surrogate: grant window closed')
    }
    // Re-verify the token MAC — the table is authoritative, but the MAC
    // check catches table tampering.
    const recomputed = this.tokenFor(grant)
    if (!timingSafeEqual(Buffer.from(token), Buffer.from(recomputed))) {
      this.recordReject(token, 'token MAC invalid')
      throw new SelfImpulseError('SURROGATE_INVALID', 'surrogate: token failed authentication')
    }
    grant.uses += 1
    const secret = await context.secretAccessor(grant.secretKid)
    const scrubbedResult = context.resultToScrub ? this.scrub(context.resultToScrub, secret) : undefined
    this.record({ kind: 'redeem', grant, detail: `redeemed use ${grant.uses}/${grant.maxUses}` })
    if (grant.uses >= grant.maxUses) {
      // Final use: consume the grant entirely.
      this.#grants.delete(token)
    }
    return { ok: true, secret, scrubbedResult, grant }
  }

  /** Best-effort scan for the secret inside a model-visible result. */
  scrub(result: Uint8Array, secret: Uint8Array): Uint8Array {
    if (secret.length === 0) return result
    const text = new TextDecoder().decode(result)
    const secretText = new TextDecoder().decode(secret)
    let scrubbed = text
    if (secretText.length > 0 && scrubbed.includes(secretText)) {
      scrubbed = scrubbed.split(secretText).join('[REDACTED-SURROGATE]')
    }
    return new TextEncoder().encode(scrubbed)
  }

  /** Drop expired grants; call on a timer. Returns how many were swept. */
  sweep(): number {
    const now = this.#now().getTime()
    let swept = 0
    for (const [token, entry] of this.#grants) {
      if (now >= Date.parse(entry.expiresAt)) {
        this.record({ kind: 'expire', grant: entry, detail: 'swept by timer' })
        this.#grants.delete(token)
        swept += 1
      }
    }
    return swept
  }

  /** Live grant count (diagnostics; no token values). */
  liveCount(): number {
    return this.#grants.size
  }

  /** Ledger snapshot (no secrets). */
  ledger(): readonly LedgerRow[] {
    return this.#ledger
  }

  /** Wire a ledger sink (e.g. the audit TamperLog stream). */
  setLedgerSink(sink: (row: LedgerRow) => void): void {
    this.#onLedger = sink
  }

  // -- internals ------------------------------------------------------------

  private tokenFor(grant: SurrogateGrant): string {
    const mac = createHmac('sha256', Buffer.from(this.#mintKey))
      .update(
        concat(
          utf8(grant.secretKid),
          utf8(grant.tool),
          utf8(grant.purpose),
          utf8(grant.scope),
          utf8(grant.requestedBy),
          utf8(grant.runId),
          u64le(grant.maxUses),
          utf8(grant.expiresAt)
        )
      )
      .digest()
    const nonce = utf8(`${grant.createdAt}`)
    return toB64Url(concat(mac.subarray(0, 24), nonce.subarray(0, 6)))
  }

  private record(row: { kind: LedgerRow['kind']; grant: SurrogateGrant; detail: string }): void {
    const entry: LedgerRow = {
      at: this.#now().toISOString(),
      kind: row.kind,
      grantDigest: digestOf(row.grant, ''),
      detail: row.detail
    }
    this.#ledger.push(entry)
    this.#onLedger?.(entry)
  }

  private recordReject(token: string, reason: string): void {
    const entry: LedgerRow = {
      at: this.#now().toISOString(),
      kind: 'reject',
      grantDigest: toHex(createHmac('sha256', Buffer.from(this.#mintKey)).update(token).digest().subarray(0, 16)),
      detail: reason
    }
    this.#ledger.push(entry)
    this.#onLedger?.(entry)
  }
}

function digestOf(grant: SurrogateGrant, token: string): string {
  return toHex(
    createHmac('sha256', Buffer.from(utf8('selfimpulse/surrogate/digest')))
      .update(`${token}|${grant.secretKid}|${grant.tool}|${grant.runId}`)
      .digest()
      .subarray(0, 16)
  )
}

function stripPrefix(token: string): string {
  if (typeof token !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'surrogate: token required')
  }
  if (!token.startsWith(SURROGATE_PREFIX)) {
    throw new SelfImpulseError('SURROGATE_INVALID', `surrogate: token must start with ${SURROGATE_PREFIX}`)
  }
  return token.slice(SURROGATE_PREFIX.length)
}

/**
 * Derive a stable mint key for the authority from a master secret.
 * (Thin wrapper so the composition root does not import kdf labels twice.)
 */
export function deriveMintKey(master: Uint8Array): Uint8Array {
  return hkdfSha256(master, utf8('selfimpulse/surrogate/mint/v1'), new Uint8Array(0), 32)
}

export { randomBytes as surrogateRandom }
