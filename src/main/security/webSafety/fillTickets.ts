/**
 * SelfImpulse — host-pinned one-shot fill tickets.
 *
 * A fill ticket is the only thing that authorizes a credential to be typed
 * into a page. The model never sees a secret and never sees a ticket it can
 * retarget: a ticket is minted for exactly ONE host and ONE action, sealed
 * with HMAC-SHA256, short-lived, and dead after its first consumption.
 *
 * Wire format (version 1):
 *
 * ```text
 * ft1.<base64url(payloadJson)>.<base64url(hmac)>
 * ```
 *
 * `payloadJson` is the canonical JSON of
 * `{ action, expiresAt, host, issuedAt, ticketId }` and `hmac` is
 * `HMAC-SHA256(secret, "ft1." || payloadB64)` - the MAC covers the exact
 * bytes a consumer will re-read, so any edit invalidates it, and the MAC
 * comparison is constant-time.
 *
 * The pin is enforced twice: at mint (the host must normalize to a real
 * host) and at consume (the caller's target host must equal the sealed pin
 * after the same normalization - `xn--mnchen-3ya.de` and `münchen.de` are
 * one host, `evil.example` never equals `app.example`). A host mismatch is
 * checked BEFORE the ticket is burned, so a lying caller cannot destroy a
 * ticket it was never granted; a ticket that reaches any later failure stays
 * dead.
 *
 * Single use is atomic by construction: the consume path is synchronous and
 * the ledger's `markConsumed` is a check-and-set - there is no await between
 * "not consumed" and "marked consumed", so two concurrent consumers cannot
 * both see a live ticket.
 */

import { randomBytes } from 'node:crypto'
import { canonicalJson, SelfImpulseError } from '@shared/contracts'
import { systemClock, type Clock } from '../clock'
import { constantTimeEqual, hmacSha256, utf8Bytes } from '../hashing'
import { normalizeHostForPin, MAX_HOST_LENGTH } from './hostIdentity'

// ---------------------------------------------------------------------------
// Bounds and defaults
// ---------------------------------------------------------------------------

/** Token prefix: version 1. */
export const FILL_TICKET_PREFIX = 'ft1'

/** Default ticket lifetime: 60 seconds (a fill happens in seconds, not minutes). */
export const DEFAULT_FILL_TICKET_TTL_MS = 60_000

/** Hard ceiling for any configured ticket lifetime (5 minutes). */
export const MAX_FILL_TICKET_TTL_MS = 300_000

/** Minimum HMAC secret size: 128 bits. */
export const MIN_FILL_TICKET_SECRET_BYTES = 16

/** Maximum sealed token length the consumer will even decode. */
export const MAX_FILL_TICKET_TOKEN_LENGTH = 4096

/** Maximum action name length. */
export const MAX_FILL_TICKET_ACTION_LENGTH = 64

/** Maximum consumed-mark entries before the ledger refuses rather than forgets. */
export const DEFAULT_FILL_TICKET_LEDGER_CAPACITY = 4096

/** Clock skew tolerated on sealed timestamps. */
const MAX_CLOCK_SKEW_MS = 60_000

/** HMAC-SHA256 output size. */
const MAC_BYTES = 32

// ---------------------------------------------------------------------------
// Claims and grants
// ---------------------------------------------------------------------------

/** What a ticket seals. Never contains a secret - only the pin and purpose. */
export interface FillTicketClaims {
  readonly ticketId: string
  /** Normalized host this ticket may fill, and only this host. */
  readonly host: string
  /** Action the ticket was minted for (e.g. `fill-password`). */
  readonly action: string
  readonly issuedAt: number
  readonly expiresAt: number
}

/** The mint result handed to the trusted fill pipeline. */
export interface FillTicketGrant {
  /** Sealed token; opaque, authenticated, never contains a secret. */
  readonly ticket: string
  /** The ticket id inside the seal (for audit correlation). */
  readonly ticketId: string
  /** The pinned host, normalized. */
  readonly host: string
  /** The pinned action. */
  readonly action: string
  readonly expiresAt: number
  readonly oneShot: true
}

/** Input to {@link FillTicketBroker.mint}. */
export interface FillTicketMintInput {
  /** Target host the ticket is pinned to. */
  readonly host: string
  /** Action name the ticket is pinned to. */
  readonly action: string
}

/** Input to {@link FillTicketBroker.consume}. */
export interface FillTicketConsumeInput {
  /** The sealed token from a grant. */
  readonly ticket: string
  /** The host the fill is about to happen on - re-verified against the seal. */
  readonly host: string
  /** The action about to run - re-verified against the seal. */
  readonly action: string
}

// ---------------------------------------------------------------------------
// Single-use ledger
// ---------------------------------------------------------------------------

/** Outcome of an atomic consumed-mark attempt. */
export type FillTicketConsumeMark = 'consumed' | 'reused' | 'saturated'

/**
 * The single-use ledger seam. `markConsumed` MUST be an atomic
 * check-and-set performed synchronously (or by the backing store's own
 * transaction) and MUST NOT forget a mark before its `expiresAt`.
 */
export interface FillTicketLedger {
  markConsumed(ticketId: string, expiresAt: number): FillTicketConsumeMark
}

/** Options for the in-memory ledger. */
export interface InMemoryFillTicketLedgerOptions {
  /** Time source for expiring marks. Default: system clock. */
  readonly clock?: Clock
  /** Maximum live marks (1..65536). Default 4096. */
  readonly capacity?: number
}

/**
 * Process-local ledger: a Map with lazy expiry sweeping. When every mark is
 * still live and the capacity is reached it answers `saturated` - it never
 * evicts a live mark, because forgetting one would re-open a consumed
 * ticket to replay.
 */
export class InMemoryFillTicketLedger implements FillTicketLedger {
  readonly #clock: Clock
  readonly #capacity: number
  readonly #marks = new Map<string, number>()

  constructor(options: InMemoryFillTicketLedgerOptions = {}) {
    this.#clock = options.clock ?? systemClock
    const capacity = options.capacity ?? DEFAULT_FILL_TICKET_LEDGER_CAPACITY
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 65_536) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `InMemoryFillTicketLedger: capacity must be an integer in 1..65536 (got ${String(capacity)})`
      )
    }
    this.#capacity = capacity
  }

  markConsumed(ticketId: string, expiresAt: number): FillTicketConsumeMark {
    this.#sweep()
    if (this.#marks.has(ticketId)) return 'reused'
    if (this.#marks.size >= this.#capacity) return 'saturated'
    this.#marks.set(ticketId, expiresAt)
    return 'consumed'
  }

  /** Number of live marks (diagnostics/tests). */
  size(): number {
    this.#sweep()
    return this.#marks.size
  }

  #sweep(): void {
    const now = this.#clock.now()
    for (const [id, expiresAt] of this.#marks) {
      if (expiresAt <= now) this.#marks.delete(id)
    }
  }
}

// ---------------------------------------------------------------------------
// The broker
// ---------------------------------------------------------------------------

/** Constructor dependencies of {@link FillTicketBroker}. */
export interface FillTicketBrokerOptions {
  /** HMAC key, at least 16 bytes. Copied; never exposed. */
  readonly secret: Uint8Array
  /** Time source for mint/expiry. Default: system clock. */
  readonly clock?: Clock
  /** Ticket lifetime in ms (1..300000). Default 60000. */
  readonly ttlMs?: number
  /** Single-use ledger. Default: a bounded in-memory ledger on the same clock. */
  readonly ledger?: FillTicketLedger
}

/**
 * Mints and consumes host-pinned one-shot fill tickets. Holds one HMAC key
 * for its lifetime; the key is copied on construction so later mutation of
 * the caller's buffer cannot change what verifies.
 */
export class FillTicketBroker {
  readonly #secret: Uint8Array
  readonly #clock: Clock
  readonly #ttlMs: number
  readonly #ledger: FillTicketLedger

  constructor(options: FillTicketBrokerOptions) {
    const secret = options.secret
    if (!(secret instanceof Uint8Array)) {
      throw new SelfImpulseError('INVALID_INPUT', 'FillTicketBroker: secret must be a Uint8Array')
    }
    if (secret.byteLength < MIN_FILL_TICKET_SECRET_BYTES) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `FillTicketBroker: secret must be at least ${MIN_FILL_TICKET_SECRET_BYTES} bytes (got ${secret.byteLength})`
      )
    }
    const ttl = options.ttlMs ?? DEFAULT_FILL_TICKET_TTL_MS
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > MAX_FILL_TICKET_TTL_MS) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `FillTicketBroker: ttlMs must be an integer in 1..${MAX_FILL_TICKET_TTL_MS} (got ${String(ttl)})`
      )
    }
    this.#secret = new Uint8Array(secret)
    this.#clock = options.clock ?? systemClock
    this.#ttlMs = ttl
    this.#ledger = options.ledger ?? new InMemoryFillTicketLedger({ clock: this.#clock })
  }

  /**
   * Mint a sealed ticket for one host + one action. The host is normalized
   * (lowercase, trailing dots stripped, punycode decoded) before sealing: the
   * pin is the identity, not the spelling.
   */
  mint(input: FillTicketMintInput): FillTicketGrant {
    if (input === null || typeof input !== 'object') {
      throw new SelfImpulseError('INVALID_INPUT', 'FillTicketBroker.mint: input must be an object')
    }
    const host = requireHost(input.host)
    const action = requireAction(input.action)
    const now = this.#clock.now()
    const claims: FillTicketClaims = {
      ticketId: randomBytes(16).toString('hex'),
      host,
      action,
      issuedAt: now,
      expiresAt: now + this.#ttlMs
    }
    const ticket = seal(this.#secret, claims)
    return {
      ticket,
      ticketId: claims.ticketId,
      host: claims.host,
      action: claims.action,
      expiresAt: claims.expiresAt,
      oneShot: true
    }
  }

  /**
   * Consume a ticket exactly once. Refusal order: seal (bad token) ->
   * expiry -> host pin -> action pin -> single-use ledger. Host/action
   * mismatches do not burn the ticket; a ticket that passes the pins is
   * burned before anything else can fail.
   */
  consume(input: FillTicketConsumeInput): FillTicketClaims {
    if (input === null || typeof input !== 'object') {
      throw new SelfImpulseError('INVALID_INPUT', 'FillTicketBroker.consume: input must be an object')
    }
    const targetHost = requireHost(input.host)
    const targetAction = requireAction(input.action)
    if (typeof input.ticket !== 'string' || input.ticket.length === 0 || input.ticket.length > MAX_FILL_TICKET_TOKEN_LENGTH) {
      throw ticketRefused('bad-token', { length: typeof input.ticket === 'string' ? input.ticket.length : -1 })
    }

    const claims = open(this.#secret, input.ticket)
    const now = this.#clock.now()
    if (claims.issuedAt > now + MAX_CLOCK_SKEW_MS) {
      throw ticketRefused('bad-timestamps', { issuedAt: claims.issuedAt, now })
    }
    if (now >= claims.expiresAt) {
      throw ticketExpired(claims.expiresAt, now)
    }
    if (claims.host !== targetHost) {
      throw hostMismatch(claims.host, targetHost)
    }
    if (claims.action !== targetAction) {
      throw actionMismatch(claims.action, targetAction)
    }

    // Atomic single-use: the ledger check-and-set is synchronous and runs
    // before this method can return the claims.
    const mark = this.#ledger.markConsumed(claims.ticketId, claims.expiresAt)
    if (mark === 'reused') {
      throw ticketRefused('ticket-reused', { ticketId: claims.ticketId })
    }
    if (mark === 'saturated') {
      throw ticketRefused('ticket-ledger-saturated', { ticketId: claims.ticketId })
    }
    return { ...claims }
  }
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function requireHost(host: unknown): string {
  if (typeof host !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'FillTicketBroker: host must be a string')
  }
  const normalized = normalizeHostForPin(host)
  if (normalized.length === 0 || normalized.length > MAX_HOST_LENGTH) {
    throw new SelfImpulseError('INVALID_INPUT', 'FillTicketBroker: host does not normalize to a usable host', {
      details: { length: normalized.length }
    })
  }
  return normalized
}

function requireAction(action: unknown): string {
  if (
    typeof action !== 'string' ||
    action.length === 0 ||
    action.length > MAX_FILL_TICKET_ACTION_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(action)
  ) {
    throw new SelfImpulseError('INVALID_INPUT', `FillTicketBroker: action must be 1..${MAX_FILL_TICKET_ACTION_LENGTH} printable characters`)
  }
  return action
}

// ---------------------------------------------------------------------------
// Sealing / opening
// ---------------------------------------------------------------------------

function seal(secret: Uint8Array, claims: FillTicketClaims): string {
  const payloadB64 = encodeBase64url(utf8Bytes(canonicalJson(claims)))
  const signingInput = `${FILL_TICKET_PREFIX}.${payloadB64}`
  const mac = hmacSha256(secret, utf8Bytes(signingInput))
  return `${signingInput}.${encodeBase64url(mac)}`
}

function open(secret: Uint8Array, ticket: string): FillTicketClaims {
  const segments = ticket.split('.')
  if (segments.length !== 3 || segments[0] !== FILL_TICKET_PREFIX) {
    throw ticketRefused('bad-token')
  }
  const payloadB64 = segments[1]!
  const macB64 = segments[2]!
  const mac = decodeBase64url(macB64)
  if (mac === undefined || mac.byteLength !== MAC_BYTES) {
    throw ticketRefused('bad-token')
  }
  const expected = hmacSha256(secret, utf8Bytes(`${FILL_TICKET_PREFIX}.${payloadB64}`))
  if (!constantTimeEqual(mac, expected)) {
    throw ticketRefused('bad-token')
  }
  const payloadBytes = decodeBase64url(payloadB64)
  if (payloadBytes === undefined) {
    throw ticketRefused('bad-token')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(payloadBytes))
  } catch {
    throw ticketRefused('bad-token')
  }
  return validateClaims(parsed)
}

/** Strict shape/bounds check of authenticated claims (defense against a buggy mint). */
function validateClaims(value: unknown): FillTicketClaims {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw ticketRefused('bad-token')
  }
  const c = value as Record<string, unknown>
  const ticketId = c['ticketId']
  const host = c['host']
  const action = c['action']
  const issuedAt = c['issuedAt']
  const expiresAt = c['expiresAt']
  if (typeof ticketId !== 'string' || !/^[0-9a-f]{16,64}$/.test(ticketId)) {
    throw ticketRefused('bad-token')
  }
  if (typeof host !== 'string' || host.length === 0 || host.length > MAX_HOST_LENGTH || normalizeHostForPin(host) !== host) {
    throw ticketRefused('bad-token')
  }
  if (typeof action !== 'string' || action.length === 0 || action.length > MAX_FILL_TICKET_ACTION_LENGTH) {
    throw ticketRefused('bad-token')
  }
  if (!Number.isSafeInteger(issuedAt) || (issuedAt as number) < 0) {
    throw ticketRefused('bad-token')
  }
  if (!Number.isSafeInteger(expiresAt) || (expiresAt as number) <= (issuedAt as number)) {
    throw ticketRefused('bad-token')
  }
  if ((expiresAt as number) - (issuedAt as number) > MAX_FILL_TICKET_TTL_MS) {
    throw ticketRefused('bad-token')
  }
  return {
    ticketId,
    host,
    action,
    issuedAt: issuedAt as number,
    expiresAt: expiresAt as number
  }
}

// ---------------------------------------------------------------------------
// base64url (unpadded, strict)
// ---------------------------------------------------------------------------

function encodeBase64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url')
}

function decodeBase64url(text: string): Uint8Array | undefined {
  if (text.length === 0 || text.length % 4 === 1) return undefined
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return undefined
  return new Uint8Array(Buffer.from(text, 'base64url'))
}

// ---------------------------------------------------------------------------
// Typed refusals
// ---------------------------------------------------------------------------

function ticketRefused(reason: string, details: Record<string, unknown> = {}): SelfImpulseError {
  return new SelfImpulseError('CAPABILITY_INVALID', `fill ticket refused (${reason})`, {
    details: { reason, ...details }
  })
}

function ticketExpired(expiresAt: number, now: number): SelfImpulseError {
  return new SelfImpulseError('CAPABILITY_EXPIRED', 'fill ticket expired', {
    details: { reason: 'ticket-expired', expiresAt, now }
  })
}

function hostMismatch(ticketHost: string, targetHost: string): SelfImpulseError {
  return new SelfImpulseError('CONFINEMENT_DENIED', 'fill ticket is pinned to a different host', {
    details: { reason: 'host-mismatch', ticketHost, targetHost }
  })
}

function actionMismatch(ticketAction: string, targetAction: string): SelfImpulseError {
  return new SelfImpulseError('CONFINEMENT_DENIED', 'fill ticket is pinned to a different action', {
    details: { reason: 'action-mismatch', ticketAction, targetAction }
  })
}
