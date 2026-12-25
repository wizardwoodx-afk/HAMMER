import { describe, expect, it } from 'vitest'
import {
  MemoryTriggerWebhookReplayStore,
  triggerWebhookSignature,
  verifyTriggerWebhook,
  type TriggerWebhookHeaders
} from './webhook'

const SECRET = 'hook-secret'
const NOW = Date.parse('2026-01-02T09:00:00.000Z')
const TIMESTAMP = Math.floor(NOW / 1000)
const NONCE = 'nonce-12345678'
const BODY = JSON.stringify({ action: 'opened', pull_request: { number: 7 } })

interface SignedOptions {
  body?: string
  timestamp?: number
  nonce?: string
  signWith?: string
  now?: number
  maxBodyBytes?: number
  headers?: TriggerWebhookHeaders
}

function signed(options: SignedOptions = {}): Parameters<typeof verifyTriggerWebhook>[0] {
  const body = options.body ?? BODY
  const timestamp = options.timestamp ?? TIMESTAMP
  const nonce = options.nonce ?? NONCE
  return {
    secret: SECRET,
    rawBody: body,
    headers: {
      'X-Triggers-Signature': triggerWebhookSignature(
        options.signWith ?? SECRET,
        String(timestamp),
        nonce,
        body
      ),
      'x-triggers-timestamp': String(timestamp),
      'x-triggers-nonce': nonce,
      ...options.headers
    },
    now: options.now ?? NOW,
    toleranceSeconds: 300,
    maxBodyBytes: options.maxBodyBytes ?? 1024
  }
}

describe('signed webhooks', () => {
  it('accepts a correctly signed, fresh request and reports the nonce window', () => {
    const result = verifyTriggerWebhook(signed())
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.nonce).toBe(NONCE)
    expect(result.timestamp).toBe(TIMESTAMP)
    expect(result.nonceExpiresAt).toBeGreaterThanOrEqual(NOW)
  })

  it('refuses a tampered body', () => {
    const request = signed()
    request.rawBody = JSON.stringify({ action: 'closed' })
    expect(verifyTriggerWebhook(request)).toMatchObject({ ok: false, reason: 'invalid-signature' })
  })

  it('refuses a signature made with another secret', () => {
    expect(verifyTriggerWebhook(signed({ signWith: 'other-secret' }))).toMatchObject({
      ok: false,
      reason: 'invalid-signature'
    })
  })

  it('refuses a stale timestamp', () => {
    expect(
      verifyTriggerWebhook(signed({ now: TIMESTAMP * 1000 + 301_000 }))
    ).toMatchObject({ ok: false, reason: 'stale-timestamp' })
  })

  it('refuses a timestamp too far in the future', () => {
    expect(
      verifyTriggerWebhook(signed({ now: TIMESTAMP * 1000 - 301_000 }))
    ).toMatchObject({ ok: false, reason: 'stale-timestamp' })
  })

  it('refuses a missing signature header', () => {
    const request = signed()
    const headers = { ...request.headers }
    delete headers['X-Triggers-Signature']
    request.headers = headers
    expect(verifyTriggerWebhook(request)).toMatchObject({ ok: false, reason: 'missing-header' })
  })

  it('refuses an oversized body before hashing it', () => {
    expect(verifyTriggerWebhook(signed({ maxBodyBytes: 10 }))).toMatchObject({
      ok: false,
      reason: 'too-large'
    })
  })

  it('refuses a malformed nonce', () => {
    expect(verifyTriggerWebhook(signed({ nonce: 'short' }))).toMatchObject({
      ok: false,
      reason: 'malformed-nonce'
    })
  })

  it('refuses a malformed signature', () => {
    expect(
      verifyTriggerWebhook(signed({ headers: { 'X-Triggers-Signature': 'v1=zzz' } }))
    ).toMatchObject({ ok: false, reason: 'malformed-signature' })
  })

  it('refuses a replayed nonce when a replay store is supplied', () => {
    const replayStore = new MemoryTriggerWebhookReplayStore(() => NOW)
    expect(verifyTriggerWebhook({ ...signed(), replayStore }).ok).toBe(true)
    expect(verifyTriggerWebhook({ ...signed({ nonce: NONCE }), replayStore })).toMatchObject({
      ok: false,
      reason: 'replay'
    })
  })
})

describe('memory replay store', () => {
  it('forgets a nonce once its window passes', () => {
    const clock = { now: 1000 }
    const store = new MemoryTriggerWebhookReplayStore(() => clock.now)
    store.remember('abc', 2000)
    expect(store.has('abc')).toBe(true)
    clock.now = 2001
    expect(store.has('abc')).toBe(false)
    expect(store.size).toBe(0)
  })
})
