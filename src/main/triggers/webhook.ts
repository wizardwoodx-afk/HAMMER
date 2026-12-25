/**
 * Signed-webhook verification.
 *
 * A webhook delivery is authenticated by an HMAC over
 * `timestamp.nonce.rawBody`, with the timestamp bounded and the nonce
 * single-use, so a captured request cannot be replayed. The body is checked
 * against a byte limit before anything is hashed or parsed.
 *
 * The replay store is injected: the standalone verifier can use the in-memory
 * store below, while the trigger engine persists nonces in its workspace state
 * so a restart does not reopen the replay window.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'

export const TRIGGER_WEBHOOK_HEADERS = {
  signature: 'x-triggers-signature',
  timestamp: 'x-triggers-timestamp',
  nonce: 'x-triggers-nonce'
} as const

/** Header bag as Node hands it to a handler. Names are matched case-insensitively. */
export type TriggerWebhookHeaders = Record<string, string | string[] | undefined>

export interface TriggerWebhookReplayStore {
  has(nonce: string): boolean
  remember(nonce: string, expiresAt: number): void
}

/** Process-local replay protection; the engine swaps in a persisted store. */
export class MemoryTriggerWebhookReplayStore implements TriggerWebhookReplayStore {
  private readonly entries = new Map<string, number>()
  private readonly clock: () => number

  constructor(clock: () => number = () => Date.now()) {
    this.clock = clock
  }

  has(nonce: string): boolean {
    const expiresAt = this.entries.get(nonce)
    if (expiresAt === undefined) return false
    if (expiresAt <= this.clock()) {
      this.entries.delete(nonce)
      return false
    }
    return true
  }

  remember(nonce: string, expiresAt: number): void {
    this.entries.set(nonce, expiresAt)
  }

  get size(): number {
    return this.entries.size
  }
}

export type TriggerWebhookRefusal =
  | 'too-large'
  | 'missing-header'
  | 'malformed-timestamp'
  | 'stale-timestamp'
  | 'malformed-nonce'
  | 'malformed-signature'
  | 'invalid-signature'
  | 'replay'

export type TriggerWebhookVerification =
  | {
      ok: true
      timestamp: number
      nonce: string
      /** When the nonce stops mattering (timestamp + tolerance). */
      nonceExpiresAt: number
    }
  | { ok: false; reason: TriggerWebhookRefusal; detail: string }

function headerValue(headers: TriggerWebhookHeaders, name: string): string | undefined {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name) continue
    if (typeof value === 'string') return value
    if (Array.isArray(value)) return value[0]
  }
  return undefined
}

/** The signature a sender puts in `x-triggers-signature`. */
export function triggerWebhookSignature(
  secret: string,
  timestamp: string,
  nonce: string,
  rawBody: string
): string {
  const digest = createHmac('sha256', secret)
    .update(`${timestamp}.${nonce}.${rawBody}`, 'utf8')
    .digest('hex')
  return `v1=${digest}`
}

export interface VerifyTriggerWebhookOptions {
  secret: string
  rawBody: string
  headers: TriggerWebhookHeaders
  /** Epoch milliseconds. */
  now: number
  toleranceSeconds: number
  maxBodyBytes: number
  /** Optional one-shot store; when present a valid nonce is consumed. */
  replayStore?: TriggerWebhookReplayStore
}

const NONCE_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/
const SIGNATURE_PATTERN = /^v1=([a-f0-9]{64})$/

export function verifyTriggerWebhook(
  options: VerifyTriggerWebhookOptions
): TriggerWebhookVerification {
  const bytes = Buffer.byteLength(options.rawBody, 'utf8')
  if (bytes > options.maxBodyBytes) {
    return {
      ok: false,
      reason: 'too-large',
      detail: `body is ${bytes} bytes, over the ${options.maxBodyBytes}-byte limit`
    }
  }

  const signature = headerValue(options.headers, TRIGGER_WEBHOOK_HEADERS.signature)
  const timestampText = headerValue(options.headers, TRIGGER_WEBHOOK_HEADERS.timestamp)
  const nonce = headerValue(options.headers, TRIGGER_WEBHOOK_HEADERS.nonce)
  if (!signature || !timestampText || !nonce) {
    const missing = [
      !signature ? TRIGGER_WEBHOOK_HEADERS.signature : null,
      !timestampText ? TRIGGER_WEBHOOK_HEADERS.timestamp : null,
      !nonce ? TRIGGER_WEBHOOK_HEADERS.nonce : null
    ].filter(Boolean)
    return { ok: false, reason: 'missing-header', detail: `missing ${missing.join(', ')}` }
  }

  if (!/^\d{1,12}$/.test(timestampText)) {
    return { ok: false, reason: 'malformed-timestamp', detail: 'timestamp must be integer epoch seconds' }
  }
  const timestamp = Number.parseInt(timestampText, 10)
  const nowSeconds = Math.floor(options.now / 1000)
  if (Math.abs(nowSeconds - timestamp) > options.toleranceSeconds) {
    return {
      ok: false,
      reason: 'stale-timestamp',
      detail: `timestamp is ${Math.abs(nowSeconds - timestamp)}s away, tolerance is ${options.toleranceSeconds}s`
    }
  }

  if (!NONCE_PATTERN.test(nonce)) {
    return {
      ok: false,
      reason: 'malformed-nonce',
      detail: 'nonce must be 8-128 chars of letters, digits, ".", "_", ":" or "-"'
    }
  }

  const provided = SIGNATURE_PATTERN.exec(signature)
  if (!provided) {
    return { ok: false, reason: 'malformed-signature', detail: 'signature must be "v1=<64 lowercase hex>"' }
  }
  const expected = createHmac('sha256', options.secret)
    .update(`${timestampText}.${nonce}.${options.rawBody}`, 'utf8')
    .digest()
  const given = Buffer.from(provided[1] ?? '', 'hex')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, reason: 'invalid-signature', detail: 'HMAC does not match the request' }
  }

  const nonceExpiresAt = Math.max(
    options.now,
    timestamp * 1000 + options.toleranceSeconds * 1000
  )
  if (options.replayStore) {
    if (options.replayStore.has(nonce)) {
      return { ok: false, reason: 'replay', detail: `nonce "${nonce}" was already used` }
    }
    options.replayStore.remember(nonce, nonceExpiresAt)
  }
  return { ok: true, timestamp, nonce, nonceExpiresAt }
}
