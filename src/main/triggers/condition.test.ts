import { afterEach, describe, expect, it } from 'vitest'
import { evaluateTriggerCondition } from './condition'
import {
  BASE_MANIFEST,
  makeEngineHarness,
  removeDir,
  type EngineHarness
} from './testSupport'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir))
})

async function harness(manifest: string): Promise<EngineHarness> {
  const made = await makeEngineHarness({ manifest })
  dirs.push(made.dir)
  return made
}

describe('EDAO trigger condition evaluation', () => {
  it('compiles and evaluates comparisons over payload fields', () => {
    const result = evaluateTriggerCondition(
      "amount >= 1000 && currency == 'USD' && !escalated",
      { amount: 2500, currency: 'USD', escalated: false }
    )
    expect(result).toEqual({ ok: true, compiled: true, errors: [] })
  })

  it('fails closed on malformed expressions', () => {
    const result = evaluateTriggerCondition('amount >', { amount: 5 })
    expect(result.ok).toBe(false)
    expect(result.compiled).toBe(false)
    expect(result.errors.length).toBeGreaterThan(0)
  })
})

describe('trigger admission with EDAO condition DSL', () => {
  const manifest = BASE_MANIFEST.replace(
    '    filter:\n      from: { not: [noreply@acme.test] }',
    [
      '    filter:',
      '      from: { not: [noreply@acme.test] }',
      "    condition: \"priority >= 3 && channel == 'email'\""
    ].join('\n')
  )

  it('refuses events that do not satisfy the condition', async () => {
    const h = await harness(manifest)
    const rejected = await h.engine.admit({
      kind: 'connector',
      triggerId: 'mail',
      connector: 'gmail',
      event: 'message.received',
      sourceEventId: 'evt-cond-1',
      payload: {
        from: 'customer@example.com',
        priority: 1,
        channel: 'email'
      }
    })
    expect(rejected).toMatchObject({ admitted: false, reason: 'filtered' })
    expect((await h.engine.snapshot()).queue).toEqual([])
  })

  it('admits events that satisfy both static filter and condition', async () => {
    const h = await harness(manifest)
    const admitted = await h.engine.admit({
      kind: 'connector',
      triggerId: 'mail',
      connector: 'gmail',
      event: 'message.received',
      sourceEventId: 'evt-cond-2',
      payload: {
        from: 'customer@example.com',
        priority: 4,
        channel: 'email'
      }
    })
    expect(admitted).toMatchObject({ admitted: true, triggerId: 'mail' })
  })
})
