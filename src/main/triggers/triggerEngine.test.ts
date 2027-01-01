import { afterEach, describe, expect, it } from 'vitest'
import { triggerWebhookSignature } from './webhook'
import type { TriggerDelivery } from './events'
import type { TriggerAdmissionResult } from './triggerEngine'
import {
  BASE_MANIFEST,
  DEFAULT_NOW,
  makeEngineHarness,
  removeDir,
  type EngineHarness
} from './testSupport'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir))
})

async function harness(manifest = BASE_MANIFEST): Promise<EngineHarness> {
  const made = await makeEngineHarness({ manifest })
  dirs.push(made.dir)
  return made
}

function expectAdmitted(result: TriggerAdmissionResult): Extract<TriggerAdmissionResult, { admitted: true }> {
  if (!result.admitted) throw new Error(`expected admission, got ${result.reason}: ${result.detail}`)
  return result
}

type ConnectorDelivery = Extract<TriggerDelivery, { kind: 'connector' }>
type WebhookDelivery = Extract<TriggerDelivery, { kind: 'webhook' }>

function connectorEvent(overrides: Partial<ConnectorDelivery> = {}): ConnectorDelivery {
  return {
    kind: 'connector',
    triggerId: 'mail',
    connector: 'gmail',
    event: 'message.received',
    sourceEventId: 'evt-1',
    payload: { from: 'customer@example.com', subject: 'Hello' },
    ...overrides
  }
}

interface WebhookOptions {
  nonce?: string
  body?: string
  timestamp?: number
  signWith?: string
}

function webhookDelivery(options: WebhookOptions = {}): WebhookDelivery {
  const body = options.body ?? JSON.stringify({ action: 'opened', pull_request: { number: 7 } })
  const timestamp = options.timestamp ?? Math.floor(DEFAULT_NOW / 1000)
  const nonce = options.nonce ?? 'nonce-12345678'
  return {
    kind: 'webhook',
    triggerId: 'hook',
    rawBody: body,
    headers: {
      'x-triggers-signature': triggerWebhookSignature(
        options.signWith ?? 'hook-secret',
        String(timestamp),
        nonce,
        body
      ),
      'x-triggers-timestamp': String(timestamp),
      'x-triggers-nonce': nonce
    },
    payload: {}
  }
}

describe('trigger admission: source and filter', () => {
  it('refuses a filtered event before it can be queued or dispatched', async () => {
    const h = await harness()
    const rejected = await h.engine.admit(
      connectorEvent({ payload: { from: 'noreply@acme.test', subject: 'auto' } })
    )
    expect(rejected).toMatchObject({ admitted: false, reason: 'filtered' })
    expect((await h.engine.snapshot()).queue).toEqual([])

    const entries = await h.engine.log()
    expect(entries.some((entry) => entry.kind === 'rejected' && entry.reason === 'filtered')).toBe(true)
    expect(entries.some((entry) => entry.kind === 'admitted')).toBe(false)

    expectAdmitted(
      await h.engine.admit(
        connectorEvent({ sourceEventId: 'evt-2', payload: { from: 'customer@example.com' } })
      )
    )
  })

  it('refuses unknown, disabled and wrong-kind triggers', async () => {
    const h = await harness()
    expect(await h.engine.admit(connectorEvent({ triggerId: 'ghost' }))).toMatchObject({
      admitted: false,
      reason: 'unknown-trigger'
    })
    expect(
      await h.engine.admit({
        kind: 'webhook',
        triggerId: 'mail',
        rawBody: '{}',
        headers: {},
        payload: {}
      })
    ).toMatchObject({ admitted: false, reason: 'type-mismatch' })

    const disabled = await harness(
      BASE_MANIFEST.replace('    event: message.received', '    event: message.received\n    enabled: false')
    )
    expect(await disabled.engine.admit(connectorEvent())).toMatchObject({
      admitted: false,
      reason: 'disabled'
    })
  })

  it('refuses a manifest from another workspace', async () => {
    const h = await harness(BASE_MANIFEST.replace('  id: workspace-a', '  id: workspace-b'))
    expect(await h.engine.admit(connectorEvent())).toMatchObject({
      admitted: false,
      reason: 'workspace-mismatch'
    })
  })

  it('checks a connector event against its connector and event glob', async () => {
    const h = await harness()
    expectAdmitted(await h.engine.admit(connectorEvent({ sourceEventId: 'c-1' })))
    expect(
      await h.engine.admit(connectorEvent({ sourceEventId: 'c-2', connector: 'slack' }))
    ).toMatchObject({ admitted: false, reason: 'source-mismatch' })
    expect(
      await h.engine.admit(connectorEvent({ sourceEventId: 'c-3', event: 'message.sent' }))
    ).toMatchObject({ admitted: false, reason: 'source-mismatch' })
  })

  it('checks an app event against its app and event glob', async () => {
    const h = await harness()
    expectAdmitted(
      await h.engine.admit({
        kind: 'app',
        triggerId: 'app-ping',
        app: 'slack',
        event: 'message.created',
        sourceEventId: 'a-1',
        payload: { text: 'hi' }
      })
    )
    expect(
      await h.engine.admit({
        kind: 'app',
        triggerId: 'app-ping',
        app: 'slack',
        event: 'reaction.added',
        sourceEventId: 'a-2',
        payload: {}
      })
    ).toMatchObject({ admitted: false, reason: 'source-mismatch' })
    expect(
      await h.engine.admit({
        kind: 'app',
        triggerId: 'app-ping',
        app: 'discord',
        event: 'message.created',
        sourceEventId: 'a-3',
        payload: {}
      })
    ).toMatchObject({ admitted: false, reason: 'source-mismatch' })
  })

  it('admits only merged change requests into the watched base', async () => {
    const h = await harness()
    expectAdmitted(
      await h.engine.admit({
        kind: 'change_request',
        triggerId: 'merge',
        changeRequestId: 'cr-1',
        base: 'main',
        merged: true,
        sourceEventId: 'merge-1',
        payload: {}
      })
    )
    expect(
      await h.engine.admit({
        kind: 'change_request',
        triggerId: 'merge',
        changeRequestId: 'cr-2',
        base: 'main',
        merged: false,
        sourceEventId: 'merge-2',
        payload: {}
      })
    ).toMatchObject({ admitted: false, reason: 'not-merged' })
    expect(
      await h.engine.admit({
        kind: 'change_request',
        triggerId: 'merge',
        changeRequestId: 'cr-3',
        base: 'dev',
        merged: true,
        sourceEventId: 'merge-3',
        payload: {}
      })
    ).toMatchObject({ admitted: false, reason: 'source-mismatch' })
  })

  it('admits a cron slot once and refuses a non-slot or a repeat', async () => {
    const h = await harness()
    expectAdmitted(
      await h.engine.admit({
        kind: 'schedule',
        triggerId: 'daily',
        scheduledFor: DEFAULT_NOW,
        payload: {}
      })
    )
    expect(
      await h.engine.admit({
        kind: 'schedule',
        triggerId: 'daily',
        scheduledFor: DEFAULT_NOW + 1000,
        payload: {}
      })
    ).toMatchObject({ admitted: false, reason: 'not-scheduled' })
    expect(
      await h.engine.admit({
        kind: 'schedule',
        triggerId: 'daily',
        scheduledFor: DEFAULT_NOW,
        payload: {}
      })
    ).toMatchObject({ admitted: false, reason: 'duplicate' })
  })

  it('applies a reloaded manifest to the next admission', async () => {
    const h = await harness()
    expectAdmitted(await h.engine.admit(connectorEvent({ sourceEventId: 'before-reload' })))
    await h.writeManifest(
      BASE_MANIFEST.replace('    event: message.received', '    event: message.received\n    enabled: false')
    )
    await h.reloadManifest()
    expect(await h.engine.admit(connectorEvent({ sourceEventId: 'after-reload' }))).toMatchObject({
      admitted: false,
      reason: 'disabled'
    })
  })
})

describe('trigger admission: webhook authentication', () => {
  it('admits a signed webhook and refuses a replayed nonce', async () => {
    const h = await harness()
    expectAdmitted(await h.engine.admit(webhookDelivery({ nonce: 'nonce-aaaaaaaa' })))
    expect(await h.engine.admit(webhookDelivery({ nonce: 'nonce-aaaaaaaa' }))).toMatchObject({
      admitted: false,
      reason: 'replay'
    })
  })

  it('keeps replay protection across a restart', async () => {
    const h = await harness()
    expectAdmitted(await h.engine.admit(webhookDelivery({ nonce: 'nonce-bbbbbbbb' })))
    const restarted = await h.openEngine()
    expect(await restarted.admit(webhookDelivery({ nonce: 'nonce-bbbbbbbb' }))).toMatchObject({
      admitted: false,
      reason: 'replay'
    })
  })

  it('refuses a bad signature, a stale timestamp and an oversized body', async () => {
    const h = await harness()
    expect(await h.engine.admit(webhookDelivery({ signWith: 'wrong-secret' }))).toMatchObject({
      admitted: false,
      reason: 'invalid-signature'
    })
    expect(
      await h.engine.admit(
        webhookDelivery({ timestamp: Math.floor(DEFAULT_NOW / 1000) - 301 })
      )
    ).toMatchObject({ admitted: false, reason: 'stale-timestamp' })

    const small = await harness(
      BASE_MANIFEST.replace(
        '    secretEnv: HOOK_SECRET',
        '    secretEnv: HOOK_SECRET\n    maxBodyBytes: 10'
      )
    )
    expect(await small.engine.admit(webhookDelivery())).toMatchObject({
      admitted: false,
      reason: 'too-large'
    })
  })

  it('refuses when the secret is unavailable or the body is not a JSON object', async () => {
    const noSecret = await makeEngineHarness({ secrets: {} })
    dirs.push(noSecret.dir)
    expect(await noSecret.engine.admit(webhookDelivery())).toMatchObject({
      admitted: false,
      reason: 'missing-secret'
    })

    const h = await harness()
    expect(await h.engine.admit(webhookDelivery({ body: 'not json' }))).toMatchObject({
      admitted: false,
      reason: 'invalid-payload'
    })
    expect(await h.engine.admit(webhookDelivery({ body: '[1,2]' }))).toMatchObject({
      admitted: false,
      reason: 'invalid-payload'
    })
  })
})

describe('trigger admission: dedupe, cooldown and concurrency', () => {
  it('deduplicates by source event id, and by payload when there is none', async () => {
    const h = await harness()
    expectAdmitted(await h.engine.admit(connectorEvent({ sourceEventId: 'same' })))
    expect(await h.engine.admit(connectorEvent({ sourceEventId: 'same' }))).toMatchObject({
      admitted: false,
      reason: 'duplicate'
    })
    expectAdmitted(await h.engine.admit(connectorEvent({ sourceEventId: 'different' })))

    const noId = await harness()
    expectAdmitted(await noId.engine.admit(connectorEvent({ sourceEventId: undefined })))
    expect(await noId.engine.admit(connectorEvent({ sourceEventId: undefined }))).toMatchObject({
      admitted: false,
      reason: 'duplicate'
    })
    expectAdmitted(
      await noId.engine.admit(connectorEvent({ sourceEventId: undefined, payload: { other: true } }))
    )
  })

  it('enforces the per-trigger cooldown', async () => {
    const h = await harness(
      BASE_MANIFEST.replace('    event: message.received', '    event: message.received\n    cooldownSeconds: 60')
    )
    expectAdmitted(await h.engine.admit(connectorEvent({ sourceEventId: 'cd-1' })))
    expect(await h.engine.admit(connectorEvent({ sourceEventId: 'cd-2' }))).toMatchObject({
      admitted: false,
      reason: 'cooldown'
    })
    h.clock.now += 60_000
    expectAdmitted(await h.engine.admit(connectorEvent({ sourceEventId: 'cd-3' })))
  })

  it('refuses a new event while the trigger has an active run, and frees it after expiry', async () => {
    const h = await harness()
    expectAdmitted(await h.engine.admit(connectorEvent({ sourceEventId: 'busy-1' })))
    const leased = await h.engine.lease({ owner: 'worker-1', leaseMs: 60_000 })
    expect(leased.leased).toBe(true)

    expect(await h.engine.admit(connectorEvent({ sourceEventId: 'busy-2' }))).toMatchObject({
      admitted: false,
      reason: 'busy'
    })
    h.clock.now += 61_000
    expectAdmitted(await h.engine.admit(connectorEvent({ sourceEventId: 'busy-3' })))
  })
})
