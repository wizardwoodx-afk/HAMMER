import { createHmac, generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  requireVerifiedWebhook,
  verifyDiscordWebhook,
  verifyGithubWebhook,
  verifySlackWebhook,
  verifyStripeWebhook,
  verifyZoomWebhook,
  type WebhookVerdict
} from './webhook'
import { ConnectorWebhookError } from './errors'

const hmac = (secret: string, payload: string): string => createHmac('sha256', secret).update(payload).digest('hex')

describe('slack v0 webhooks', () => {
  const secret = 'slack-signing-secret'
  const body = JSON.stringify({ type: 'event_callback' })
  const timestamp = '1700000000'
  const now = Number(timestamp) * 1000

  it('accepts the real v0 scheme', () => {
    const signature = `v0=${hmac(secret, `v0:${timestamp}:${body}`)}`
    expect(verifySlackWebhook({ signingSecret: secret, timestamp, body, signature, now })).toEqual({
      ok: true,
      provider: 'slack',
      timestamp: Number(timestamp)
    })
  })

  it('refuses a tampered body', () => {
    const signature = `v0=${hmac(secret, `v0:${timestamp}:${body}`)}`
    const verdict = verifySlackWebhook({ signingSecret: secret, timestamp, body: body + 'x', signature, now })
    expect(verdict).toMatchObject({ ok: false, provider: 'slack', reason: 'invalid-signature' })
  })

  it('refuses a stale timestamp', () => {
    const signature = `v0=${hmac(secret, `v0:${timestamp}:${body}`)}`
    const verdict = verifySlackWebhook({ signingSecret: secret, timestamp, body, signature, now: now + 6 * 60_000 })
    expect(verdict).toMatchObject({ ok: false, reason: 'stale-timestamp' })
  })

  it('refuses missing headers and malformed signatures', () => {
    expect(verifySlackWebhook({ signingSecret: secret, timestamp: '', body, signature: '', now })).toMatchObject({ ok: false, reason: 'missing-header' })
    expect(verifySlackWebhook({ signingSecret: secret, timestamp, body, signature: 'v1=abc', now })).toMatchObject({ ok: false, reason: 'malformed-header' })
  })
})

describe('github sha256 webhooks', () => {
  const secret = 'github-webhook-secret'
  const body = JSON.stringify({ action: 'opened' })

  it('accepts sha256=<hmac>', () => {
    const signature = `sha256=${hmac(secret, body)}`
    expect(verifyGithubWebhook({ secret, body, signature })).toEqual({ ok: true, provider: 'github' })
  })

  it('refuses a wrong signature, a missing prefix and an empty header', () => {
    expect(verifyGithubWebhook({ secret, body, signature: `sha256=${'0'.repeat(64)}` })).toMatchObject({ ok: false, reason: 'invalid-signature' })
    expect(verifyGithubWebhook({ secret, body, signature: hmac(secret, body) })).toMatchObject({ ok: false, reason: 'malformed-header' })
    expect(verifyGithubWebhook({ secret, body, signature: '' })).toMatchObject({ ok: false, reason: 'missing-header' })
  })
})

describe('stripe t/v1 webhooks', () => {
  const secret = 'stripe-webhook-secret'
  const body = JSON.stringify({ id: 'evt_1' })
  const timestamp = '1700000000'
  const now = Number(timestamp) * 1000

  it('accepts any matching v1 among several', () => {
    const good = hmac(secret, `${timestamp}.${body}`)
    const header = `t=${timestamp},v1=${'0'.repeat(64)},v1=${good}`
    expect(verifyStripeWebhook({ webhookSecret: secret, body, header, now })).toEqual({
      ok: true,
      provider: 'stripe',
      timestamp: Number(timestamp)
    })
  })

  it('refuses an old timestamp beyond tolerance', () => {
    const header = `t=${timestamp},v1=${hmac(secret, `${timestamp}.${body}`)}`
    expect(verifyStripeWebhook({ webhookSecret: secret, body, header, now: now + 6 * 60_000 })).toMatchObject({ ok: false, reason: 'stale-timestamp' })
  })

  it('refuses a header without t or v1', () => {
    expect(verifyStripeWebhook({ webhookSecret: secret, body, header: '', now })).toMatchObject({ ok: false, reason: 'missing-header' })
    expect(verifyStripeWebhook({ webhookSecret: secret, body, header: `t=${timestamp}`, now })).toMatchObject({ ok: false, reason: 'malformed-header' })
    expect(verifyStripeWebhook({ webhookSecret: secret, body, header: 'v1=abc', now })).toMatchObject({ ok: false, reason: 'malformed-header' })
  })
})

describe('discord ed25519 webhooks', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  // Raw 32-byte key: the SPKI DER ends with the key material.
  const rawPublicKey = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex')
  const body = JSON.stringify({ type: 1 })
  const timestamp = '1700000000'
  const now = Number(timestamp) * 1000
  const signatureFor = (payload: string): string => sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('hex')

  it('accepts a real ed25519 signature over timestamp + body', () => {
    const signature = signatureFor(`${timestamp}${body}`)
    expect(verifyDiscordWebhook({ publicKey: rawPublicKey, body, timestamp, signature, now })).toEqual({
      ok: true,
      provider: 'discord',
      timestamp: Number(timestamp)
    })
  })

  it('refuses a tampered body', () => {
    const signature = signatureFor(`${timestamp}${body}`)
    expect(verifyDiscordWebhook({ publicKey: rawPublicKey, body: body + ' ', timestamp, signature, now })).toMatchObject({ ok: false, reason: 'invalid-signature' })
  })

  it('refuses a stale timestamp, a bad key and a bad signature shape', () => {
    const signature = signatureFor(`${timestamp}${body}`)
    expect(verifyDiscordWebhook({ publicKey: rawPublicKey, body, timestamp, signature, now: now + 6 * 60_000 })).toMatchObject({ ok: false, reason: 'stale-timestamp' })
    expect(verifyDiscordWebhook({ publicKey: 'zz', body, timestamp, signature, now })).toMatchObject({ ok: false, reason: 'malformed-header' })
    expect(verifyDiscordWebhook({ publicKey: rawPublicKey, body, timestamp, signature: 'abcd', now })).toMatchObject({ ok: false, reason: 'malformed-header' })
  })
})

describe('zoom hmac webhooks', () => {
  const secretToken = 'zoom-secret-token'
  const body = JSON.stringify({ event: 'endpoint.url_validation' })
  const timestamp = '1700000000'
  const now = Number(timestamp) * 1000

  it('accepts v0=<hmac> over v0:timestamp:body', () => {
    const signature = `v0=${hmac(secretToken, `v0:${timestamp}:${body}`)}`
    expect(verifyZoomWebhook({ secretToken, body, timestamp, signature, now })).toEqual({
      ok: true,
      provider: 'zoom',
      timestamp: Number(timestamp)
    })
  })

  it('accepts an unprefixed hex signature (provider variant)', () => {
    const signature = hmac(secretToken, `v0:${timestamp}:${body}`)
    expect(verifyZoomWebhook({ secretToken, body, timestamp, signature, now }).ok).toBe(true)
  })

  it('refuses a tampered body and a stale timestamp', () => {
    const signature = `v0=${hmac(secretToken, `v0:${timestamp}:${body}`)}`
    expect(verifyZoomWebhook({ secretToken, body: body + 'x', timestamp, signature, now })).toMatchObject({ ok: false, reason: 'invalid-signature' })
    expect(verifyZoomWebhook({ secretToken, body, timestamp, signature, now: now + 11 * 60_000 })).toMatchObject({ ok: false, reason: 'stale-timestamp' })
  })
})

describe('requireVerifiedWebhook', () => {
  it('passes an accepted verdict through', () => {
    const verdict: WebhookVerdict = { ok: true, provider: 'github' }
    expect(() => requireVerifiedWebhook(verdict)).not.toThrow()
  })

  it('throws a typed error for a refusal, without echoing the request', () => {
    const verdict: WebhookVerdict = { ok: false, provider: 'stripe', reason: 'invalid-signature', detail: 'no v1 signature matches the request' }
    try {
      requireVerifiedWebhook(verdict)
      throw new Error('expected a throw')
    } catch (error) {
      expect(error).toBeInstanceOf(ConnectorWebhookError)
      const connectorError = error as ConnectorWebhookError
      expect(connectorError.kind).toBe('webhook-invalid')
      expect(connectorError.provider).toBe('stripe')
      expect(connectorError.message).toContain('invalid-signature')
    }
  })
})
