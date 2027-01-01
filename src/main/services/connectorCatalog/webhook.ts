/**
 * Provider webhook signature verification.
 *
 * Five real schemes, each checked against the raw request body exactly as
 * the provider signs it:
 *
 *  - Slack   `X-Slack-Signature` v0 = HMAC-SHA256(secret, `v0:{ts}:{body}`)
 *            with a five-minute timestamp freshness window.
 *  - GitHub  `X-Hub-Signature-256` = `sha256=` + HMAC-SHA256(secret, body).
 *  - Stripe  `Stripe-Signature` = `t={ts},v1={sig}[,v1=...]` where v1 is
 *            HMAC-SHA256(secret, `{ts}.{body}`), with a tolerance window.
 *  - Discord `X-Signature-Ed25519` over `{timestamp}{body}`, verified against
 *            the application's Ed25519 public key, with a freshness window.
 *  - Zoom    `x-zm-signature` v0 = HMAC-SHA256(secret, `v0:{ts}:{body}`)
 *            with a ten-minute freshness window.
 *
 * Every comparison is constant-time over equal-length byte strings. The
 * verifiers return a discriminated verdict rather than a bare boolean, so a
 * caller can log why a delivery was refused without guessing; the failure
 * detail never contains the body, the signature or the secret.
 */

import { createHmac, createPublicKey, timingSafeEqual, verify as verifySignature } from 'node:crypto'
import { ConnectorWebhookError } from './errors'

export type WebhookProvider = 'slack' | 'github' | 'stripe' | 'discord' | 'zoom'

export type WebhookRefusal =
  | 'missing-header'
  | 'malformed-header'
  | 'stale-timestamp'
  | 'invalid-signature'

export interface WebhookVerdictOk {
  readonly ok: true
  readonly provider: WebhookProvider
  /** Unix seconds when the scheme carries a timestamp. */
  readonly timestamp?: number
}

export interface WebhookVerdictRefused {
  readonly ok: false
  readonly provider: WebhookProvider
  readonly reason: WebhookRefusal
  readonly detail: string
}

export type WebhookVerdict = WebhookVerdictOk | WebhookVerdictRefused

/** Canonical header names per provider (lower-case, as Node delivers them). */
export const WEBHOOK_HEADERS = {
  slack: { timestamp: 'x-slack-request-timestamp', signature: 'x-slack-signature' },
  github: { signature: 'x-hub-signature-256', delivery: 'x-github-delivery' },
  stripe: { signature: 'stripe-signature' },
  discord: { signature: 'x-signature-ed25519', timestamp: 'x-signature-timestamp' },
  zoom: { timestamp: 'x-zm-request-timestamp', signature: 'x-zm-signature' }
} as const

export const SLACK_WEBHOOK_TOLERANCE_MS = 5 * 60_000
export const STRIPE_WEBHOOK_TOLERANCE_MS = 5 * 60_000
export const DISCORD_WEBHOOK_TOLERANCE_MS = 5 * 60_000
export const ZOOM_WEBHOOK_TOLERANCE_MS = 10 * 60_000

/* ── helpers ────────────────────────────────────────────────────────────── */

const HEX_RE = /^[0-9a-f]+$/i
const EPOCH_SECONDS_RE = /^\d{1,12}$/

function accepted(provider: WebhookProvider, timestamp?: number): WebhookVerdictOk {
  return timestamp === undefined ? { ok: true, provider } : { ok: true, provider, timestamp }
}

function refused(provider: WebhookProvider, reason: WebhookRefusal, detail: string): WebhookVerdictRefused {
  return { ok: false, provider, reason, detail }
}

function hmacHex(secret: string | Uint8Array, payload: string | Uint8Array): string {
  return createHmac('sha256', secret).update(payload).digest('hex')
}

/** Constant-time hex comparison; malformed or empty hex never matches. */
function equalHex(expectedHex: string, providedHex: string): boolean {
  if (!HEX_RE.test(expectedHex) || !HEX_RE.test(providedHex)) return false
  const expected = Buffer.from(expectedHex, 'hex')
  const provided = Buffer.from(providedHex, 'hex')
  return expected.length === provided.length && expected.length > 0 && timingSafeEqual(expected, provided)
}

/** Epoch-seconds timestamp within `toleranceMs` of now. */
function freshTimestampSeconds(timestampText: string, nowMs: number, toleranceMs: number): number | null {
  if (!EPOCH_SECONDS_RE.test(timestampText)) return null
  const timestamp = Number.parseInt(timestampText, 10)
  if (!Number.isFinite(timestamp)) return null
  if (Math.abs(nowMs - timestamp * 1000) > toleranceMs) return null
  return timestamp
}

/* ── Slack ──────────────────────────────────────────────────────────────── */

export interface SlackWebhookInput {
  readonly signingSecret: string
  readonly timestamp: string
  readonly body: string
  readonly signature: string
  readonly now?: number
}

export function verifySlackWebhook(input: SlackWebhookInput): WebhookVerdict {
  const provider: WebhookProvider = 'slack'
  if (!input.timestamp || !input.signature) {
    return refused(provider, 'missing-header', 'timestamp and signature headers are required')
  }
  const timestamp = freshTimestampSeconds(input.timestamp, input.now ?? Date.now(), SLACK_WEBHOOK_TOLERANCE_MS)
  if (timestamp === null) return refused(provider, 'stale-timestamp', 'timestamp is malformed or outside the freshness window')
  const provided = input.signature.trim()
  if (!provided.startsWith('v0=')) return refused(provider, 'malformed-header', 'signature must start with v0=')
  const expected = hmacHex(input.signingSecret, `v0:${input.timestamp}:${input.body}`)
  if (!equalHex(expected, provided.slice(3))) {
    return refused(provider, 'invalid-signature', 'signature does not match the request')
  }
  return accepted(provider, timestamp)
}

/* ── GitHub ─────────────────────────────────────────────────────────────── */

export interface GithubWebhookInput {
  readonly secret: string
  readonly body: string
  readonly signature: string
}

const GITHUB_SIGNATURE_PREFIX = 'sha256='

export function verifyGithubWebhook(input: GithubWebhookInput): WebhookVerdict {
  const provider: WebhookProvider = 'github'
  if (!input.signature) return refused(provider, 'missing-header', 'signature header is required')
  if (!input.signature.startsWith(GITHUB_SIGNATURE_PREFIX)) {
    return refused(provider, 'malformed-header', `signature must start with ${GITHUB_SIGNATURE_PREFIX}`)
  }
  const expected = hmacHex(input.secret, input.body)
  if (!equalHex(expected, input.signature.slice(GITHUB_SIGNATURE_PREFIX.length))) {
    return refused(provider, 'invalid-signature', 'signature does not match the request')
  }
  return accepted(provider)
}

/* ── Stripe ─────────────────────────────────────────────────────────────── */

export interface StripeWebhookInput {
  readonly webhookSecret: string
  readonly body: string
  readonly header: string
  readonly toleranceMs?: number
  readonly now?: number
}

export function verifyStripeWebhook(input: StripeWebhookInput): WebhookVerdict {
  const provider: WebhookProvider = 'stripe'
  if (!input.header) return refused(provider, 'missing-header', 'Stripe-Signature header is required')
  let timestamp = ''
  const signatures: string[] = []
  for (const part of input.header.split(',')) {
    const separator = part.indexOf('=')
    if (separator === -1) continue
    const key = part.slice(0, separator).trim()
    const value = part.slice(separator + 1).trim()
    if (key === 't') timestamp = value
    else if (key === 'v1' && value) signatures.push(value)
  }
  if (!timestamp || signatures.length === 0) {
    return refused(provider, 'malformed-header', 'header must carry t= and at least one v1=')
  }
  const toleranceMs = input.toleranceMs ?? STRIPE_WEBHOOK_TOLERANCE_MS
  const parsedTimestamp = freshTimestampSeconds(timestamp, input.now ?? Date.now(), toleranceMs)
  if (parsedTimestamp === null) return refused(provider, 'stale-timestamp', 'timestamp is malformed or outside the tolerance window')
  const expected = hmacHex(input.webhookSecret, `${timestamp}.${input.body}`)
  if (!signatures.some((signature) => equalHex(expected, signature))) {
    return refused(provider, 'invalid-signature', 'no v1 signature matches the request')
  }
  return accepted(provider, parsedTimestamp)
}

/* ── Discord ────────────────────────────────────────────────────────────── */

export interface DiscordWebhookInput {
  readonly publicKey: string
  readonly body: string
  readonly timestamp: string
  readonly signature: string
  readonly now?: number
}

/** SPKI DER prefix for a raw 32-byte Ed25519 public key. */
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const ED25519_PUBLIC_KEY_HEX = 64
const ED25519_SIGNATURE_HEX = 128

export function verifyDiscordWebhook(input: DiscordWebhookInput): WebhookVerdict {
  const provider: WebhookProvider = 'discord'
  if (!input.timestamp || !input.signature) {
    return refused(provider, 'missing-header', 'timestamp and signature headers are required')
  }
  const timestamp = freshTimestampSeconds(input.timestamp, input.now ?? Date.now(), DISCORD_WEBHOOK_TOLERANCE_MS)
  if (timestamp === null) return refused(provider, 'stale-timestamp', 'timestamp is malformed or outside the freshness window')
  if (!HEX_RE.test(input.publicKey) || input.publicKey.length !== ED25519_PUBLIC_KEY_HEX) {
    return refused(provider, 'malformed-header', 'public key must be 32 bytes of hex')
  }
  if (!HEX_RE.test(input.signature) || input.signature.length !== ED25519_SIGNATURE_HEX) {
    return refused(provider, 'malformed-header', 'signature must be a 64-byte Ed25519 signature in hex')
  }
  let valid = false
  try {
    const key = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(input.publicKey, 'hex')]),
      format: 'der',
      type: 'spki'
    })
    const message = Buffer.from(`${input.timestamp}${input.body}`, 'utf8')
    valid = verifySignature(null, message, key, Buffer.from(input.signature, 'hex'))
  } catch {
    return refused(provider, 'malformed-header', 'public key is not a usable Ed25519 key')
  }
  if (!valid) return refused(provider, 'invalid-signature', 'signature does not match the request')
  return accepted(provider, timestamp)
}

/* ── Zoom ──────────────────────────────────────────────────────────────── */

export interface ZoomWebhookInput {
  readonly secretToken: string
  readonly body: string
  readonly timestamp: string
  readonly signature: string
  readonly now?: number
}

export function verifyZoomWebhook(input: ZoomWebhookInput): WebhookVerdict {
  const provider: WebhookProvider = 'zoom'
  if (!input.timestamp || !input.signature) {
    return refused(provider, 'missing-header', 'timestamp and signature headers are required')
  }
  const timestamp = freshTimestampSeconds(input.timestamp, input.now ?? Date.now(), ZOOM_WEBHOOK_TOLERANCE_MS)
  if (timestamp === null) return refused(provider, 'stale-timestamp', 'timestamp is malformed or outside the freshness window')
  const provided = input.signature.trim()
  const hex = provided.startsWith('v0=') ? provided.slice(3) : provided
  const expected = hmacHex(input.secretToken, `v0:${input.timestamp}:${input.body}`)
  if (!equalHex(expected, hex)) {
    return refused(provider, 'invalid-signature', 'signature does not match the request')
  }
  return accepted(provider, timestamp)
}

/* ── Central gate ───────────────────────────────────────────────────────── */

/**
 * Throws a typed ConnectorWebhookError unless the verdict is ok. Webhook
 * ingress uses this instead of trusting a boolean: a refused delivery can
 * never be processed by accident.
 */
export function requireVerifiedWebhook(verdict: WebhookVerdict): asserts verdict is WebhookVerdictOk {
  if (!verdict.ok) {
    throw new ConnectorWebhookError(`webhook signature verification failed for ${verdict.provider}: ${verdict.reason}`, {
      provider: verdict.provider,
      details: { reason: verdict.reason, detail: verdict.detail }
    })
  }
}
