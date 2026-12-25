/**
 * SelfImpulse — the FinOps cost-per-outcome ledger tests: registration,
 * contribution accounting, waste marks, the complete-then-freeze contract,
 * range queries and persistence.
 */

import { describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  OutcomeLedger,
  createOutcomesFile,
  toOutcomeCost,
  type OutcomeContribution
} from './outcomes'
import { isSelfImpulseError } from '@shared/sovereign'
import type { SelfImpulseError } from '@shared/sovereign'

/** Fresh tmp dir for a test. */
async function makeTmpDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'si-finops-'))
}

/** The epoch the suite's clock starts at. */
const T0 = Date.UTC(2026, 0, 15, 9, 0, 0)
function testClock(): { now: () => number; advance: (ms: number) => void } {
  let current = T0
  return { now: () => current, advance: (ms: number) => (current += ms) }
}

/** Assert a promise rejects with a SelfImpulseError of the given code. */
async function expectReject(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise
  } catch (e) {
    expect(isSelfImpulseError(e)).toBe(true)
    expect((e as SelfImpulseError).code).toBe(code)
    return
  }
  throw new Error(`expected the call to reject with ${code}, but it resolved`)
}

/** A fresh ledger over a tmp file. */
async function makeLedger(
  dir: string,
  clock?: () => number
): Promise<{ ledger: OutcomeLedger; file: string }> {
  const file = join(dir, 'outcomes.json')
  const ledger = new OutcomeLedger({ state: createOutcomesFile(file), clock })
  await ledger.ready()
  return { ledger, file }
}

describe('OutcomeLedger — registerOutcome', () => {
  it('opens a record with a fresh otc_ id, zero spend and registeredAt from the clock', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const { ledger } = await makeLedger(dir, clock.now)
    const record = await ledger.registerOutcome('task', 'Morning inbox triage')
    expect(record.outcomeId).toMatch(/^otc_[0-9a-z]{10,32}$/)
    expect(record.kind).toBe('task')
    expect(record.label).toBe('Morning inbox triage')
    expect(record.registeredAt).toBe(new Date(T0).toISOString())
    expect(record.completedAt).toBeNull()
    expect(record.contributions).toEqual([])
    expect(record.wasteMarks).toEqual([])
    expect(record.totalMicros).toBe(0)
    expect(record.wasteMicros).toBe(0)
    expect(record.frozen).toBe(false)
  })

  it('accepts all three kinds and rejects everything else', async () => {
    const dir = await makeTmpDir()
    const { ledger } = await makeLedger(dir)
    for (const kind of ['task', 'run', 'workflow'] as const) {
      const record = await ledger.registerOutcome(kind, `a ${kind} outcome`)
      expect(record.kind).toBe(kind)
    }
    await expectReject(
      ledger.registerOutcome('project' as 'task', 'bad kind'),
      'INVALID_INPUT'
    )
  })

  it('rejects empty and over-long labels', async () => {
    const dir = await makeTmpDir()
    const { ledger } = await makeLedger(dir)
    await expectReject(ledger.registerOutcome('task', ''), 'INVALID_INPUT')
    await expectReject(ledger.registerOutcome('task', 'x'.repeat(201)), 'INVALID_INPUT')
  })

  it('assigns distinct ids per registration', async () => {
    const dir = await makeTmpDir()
    const { ledger } = await makeLedger(dir)
    const a = await ledger.registerOutcome('task', 'one')
    const b = await ledger.registerOutcome('task', 'two')
    expect(a.outcomeId).not.toBe(b.outcomeId)
  })
})

describe('OutcomeLedger — contributions and waste', () => {
  it('accumulates contributions and the running total', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const { ledger } = await makeLedger(dir, clock.now)
    const { outcomeId } = await ledger.registerOutcome('run', 'Weekly digest run')

    const c1: OutcomeContribution = { provider: 'anthropic', model: 'claude-sonnet-4-5', costMicros: 1_500, tokens: 3_000 }
    const c2: OutcomeContribution = { provider: 'openai', model: 'gpt-4.1', costMicros: 700, tokens: 1_800 }
    const after1 = await ledger.attachContribution(outcomeId, c1)
    expect(after1.totalMicros).toBe(1_500)
    expect(after1.contributions).toEqual([c1])
    const after2 = await ledger.attachContribution(outcomeId, c2)
    expect(after2.totalMicros).toBe(2_200)
    expect(after2.contributions).toEqual([c1, c2])
    expect(after2.frozen).toBe(false)

    // Hand-computed waste bookkeeping.
    const wasted = await ledger.markWaste(outcomeId, 300, 'retry loop after a 429')
    clock.advance(60_000)
    const wastedAgain = await ledger.markWaste(outcomeId, 90, 'prompt exceeded context')
    expect(wasted.wasteMicros).toBe(300)
    expect(wastedAgain.wasteMicros).toBe(390)
    expect(wastedAgain.wasteMarks).toHaveLength(2)
    expect(wastedAgain.wasteMarks[0]).toMatchObject({ micros: 300, reason: 'retry loop after a 429' })
    expect(wastedAgain.wasteMarks[1]?.at).toBe(new Date(T0 + 60_000).toISOString())
    expect(wastedAgain.totalMicros).toBe(2_200)
  })

  it('rejects malformed contributions, waste amounts and ids', async () => {
    const dir = await makeTmpDir()
    const { ledger } = await makeLedger(dir)
    const { outcomeId } = await ledger.registerOutcome('task', 'valid')
    await expectReject(
      ledger.attachContribution(outcomeId, { provider: '', model: 'm', costMicros: 1, tokens: 1 }),
      'INVALID_INPUT'
    )
    await expectReject(
      ledger.attachContribution(outcomeId, { provider: 'p', model: 'm', costMicros: -1, tokens: 1 }),
      'INVALID_INPUT'
    )
    await expectReject(
      ledger.attachContribution(outcomeId, { provider: 'p', model: 'm', costMicros: 1.5, tokens: 1 }),
      'INVALID_INPUT'
    )
    await expectReject(ledger.markWaste(outcomeId, 0, 'nothing spent'), 'INVALID_INPUT')
    await expectReject(ledger.markWaste(outcomeId, -5, 'negative'), 'INVALID_INPUT')
    await expectReject(ledger.markWaste(outcomeId, 10.5, 'fractional'), 'INVALID_INPUT')
    await expectReject(ledger.markWaste(outcomeId, 10, ''), 'INVALID_INPUT')
    await expectReject(ledger.markWaste(outcomeId, 10, 'r'.repeat(513)), 'INVALID_INPUT')
    await expectReject(ledger.attachContribution('not-an-id', c('p', 'm', 1)), 'INVALID_INPUT')
    await expectReject(ledger.markWaste('also-not-an-id', 10, 'why'), 'INVALID_INPUT')
    await expectReject(ledger.attachContribution('otc_0000000000missing', c('p', 'm', 1)), 'NOT_FOUND')
  })

  function c(provider: string, model: string, costMicros: number): OutcomeContribution {
    return { provider, model, costMicros, tokens: 10 }
  }
})

describe('OutcomeLedger — complete freezes the record', () => {
  it('freezes: completedAt set, totals re-derived from the entries', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const { ledger } = await makeLedger(dir, clock.now)
    const { outcomeId } = await ledger.registerOutcome('workflow', 'Quarterly report')
    await ledger.attachContribution(outcomeId, c('anthropic', 'claude-sonnet-4-5', 1_000))
    await ledger.attachContribution(outcomeId, c('openai', 'gpt-4.1', 250))
    await ledger.markWaste(outcomeId, 50, 'bad first attempt')
    // The running total drifts nothing, but complete re-derives anyway.
    clock.advance(120_000)
    const frozen = await ledger.complete(outcomeId)
    expect(frozen.frozen).toBe(true)
    expect(frozen.completedAt).toBe(new Date(T0 + 120_000).toISOString())
    expect(frozen.totalMicros).toBe(1_250)
    expect(frozen.wasteMicros).toBe(50)
  })

  it('refuses contributions, waste and a second complete after the freeze', async () => {
    const dir = await makeTmpDir()
    const { ledger } = await makeLedger(dir)
    const { outcomeId } = await ledger.registerOutcome('task', 'freeze me')
    await ledger.attachContribution(outcomeId, c('p', 'm', 100))
    await ledger.complete(outcomeId)

    await expectReject(ledger.attachContribution(outcomeId, c('p', 'm', 1)), 'CONFLICT')
    await expectReject(ledger.markWaste(outcomeId, 1, 'late'), 'CONFLICT')
    await expectReject(ledger.complete(outcomeId), 'CONFLICT')
    // The record did not move.
    const record = await ledger.byOutcome(outcomeId)
    expect(record.totalMicros).toBe(100)
    expect(record.wasteMicros).toBe(0)
    expect(record.contributions).toHaveLength(1)
  })

  it('completing an unknown id is NOT_FOUND', async () => {
    const dir = await makeTmpDir()
    const { ledger } = await makeLedger(dir)
    await expectReject(ledger.complete('otc_0000000000nope1'), 'NOT_FOUND')
    await expectReject(ledger.byOutcome('otc_0000000000nope1'), 'NOT_FOUND')
  })

  it('an empty outcome still freezes with zero totals', async () => {
    const dir = await makeTmpDir()
    const { ledger } = await makeLedger(dir)
    const { outcomeId } = await ledger.registerOutcome('task', 'nothing spent')
    const frozen = await ledger.complete(outcomeId)
    expect(frozen.totalMicros).toBe(0)
    expect(frozen.wasteMicros).toBe(0)
    expect(frozen.frozen).toBe(true)
  })

  function c(provider: string, model: string, costMicros: number): OutcomeContribution {
    return { provider, model, costMicros, tokens: 0 }
  }
})

describe('OutcomeLedger — projections and queries', () => {
  it('toOutcomeCost refuses open records and projects completed ones', async () => {
    const dir = await makeTmpDir()
    const { ledger } = await makeLedger(dir)
    const open = await ledger.registerOutcome('task', 'still open')
    let thrown: unknown = null
    try {
      toOutcomeCost(open)
    } catch (e) {
      thrown = e
    }
    expect(isSelfImpulseError(thrown)).toBe(true)
    expect((thrown as SelfImpulseError).code).toBe('INVALID_INPUT')

    const closed = await ledger.complete(open.outcomeId)
    const projected = toOutcomeCost({ ...closed, completedAt: closed.completedAt ?? '' })
    expect(projected.outcomeId).toBe(open.outcomeId)
    expect(projected.kind).toBe('task')
    expect(projected.completedAt).toBe(closed.completedAt)
    expect(projected.totalMicros).toBe(0)
  })

  it('listOutcomes filters by registeredAt range (inclusive) and sorts', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const { ledger } = await makeLedger(dir, clock.now)
    const a = await ledger.registerOutcome('task', 'first')
    clock.advance(3_600_000)
    const b = await ledger.registerOutcome('task', 'second')
    clock.advance(3_600_000)
    const c = await ledger.registerOutcome('task', 'third')

    const all = await ledger.listOutcomes()
    expect(all.map((r) => r.outcomeId)).toEqual([a.outcomeId, b.outcomeId, c.outcomeId])

    const fromB = await ledger.listOutcomes({ from: b.registeredAt })
    expect(fromB.map((r) => r.label)).toEqual(['second', 'third'])
    const toB = await ledger.listOutcomes({ to: b.registeredAt })
    expect(toB.map((r) => r.label)).toEqual(['first', 'second'])
    const between = await ledger.listOutcomes({ from: a.registeredAt, to: b.registeredAt })
    expect(between.map((r) => r.label)).toEqual(['first', 'second'])
    // Inclusive bounds.
    const point = await ledger.listOutcomes({ from: b.registeredAt, to: b.registeredAt })
    expect(point.map((r) => r.label)).toEqual(['second'])
    await expectReject(ledger.listOutcomes({ from: 'not-a-date' }), 'INVALID_INPUT')
    await expectReject(ledger.listOutcomes({ to: 'yesterday!' }), 'INVALID_INPUT')
  })

  it('listOutcomeCosts returns only completed records in the window', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const { ledger } = await makeLedger(dir, clock.now)
    const open = await ledger.registerOutcome('task', 'open one')
    await ledger.attachContribution(open.outcomeId, c('p', 'm', 500))
    clock.advance(60_000)
    const done = await ledger.registerOutcome('task', 'closed one')
    await ledger.attachContribution(done.outcomeId, c('p', 'm', 300))
    await ledger.markWaste(done.outcomeId, 100, 'flaky tool call')
    await ledger.complete(done.outcomeId)

    const costs = await ledger.listOutcomeCosts()
    expect(costs).toHaveLength(1)
    expect(costs[0]?.outcomeId).toBe(done.outcomeId)
    expect(costs[0]?.totalMicros).toBe(300)
    expect(costs[0]?.wasteMicros).toBe(100)
    // Excluded by range.
    expect(await ledger.listOutcomeCosts({ from: '2099-01-01T00:00:00.000Z' })).toEqual([])

    function c(provider: string, model: string, costMicros: number): OutcomeContribution {
      return { provider, model, costMicros, tokens: 1 }
    }
  })

  it('totals aggregates counts, spend, attributed and the waste ratio (hand-computed)', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const { ledger } = await makeLedger(dir, clock.now)
    // Outcome A: 1000 contributions + 200 waste, completed.
    const a = await ledger.registerOutcome('task', 'A')
    await ledger.attachContribution(a.outcomeId, c1(1_000))
    await ledger.markWaste(a.outcomeId, 200, 'wasted attempt')
    await ledger.complete(a.outcomeId)
    // Outcome B: 400 contributions, still open.
    clock.advance(3_600_000)
    const b = await ledger.registerOutcome('task', 'B')
    await ledger.attachContribution(b.outcomeId, c1(400))
    // Outcome C: no money at all, completed.
    clock.advance(3_600_000)
    const c = await ledger.registerOutcome('task', 'C')
    await ledger.complete(c.outcomeId)

    const totals = await ledger.totals()
    // Hand computation: outcomes 3, completed 2, open 1.
    // totalMicros = 1000 + 400 = 1400; waste = 200.
    // attributed = 1600; wasteRatio = 200 / 1600 = 0.125.
    expect(totals).toEqual({
      outcomes: 3,
      completed: 2,
      open: 1,
      totalMicros: 1_400,
      wasteMicros: 200,
      attributedMicros: 1_600,
      wasteRatio: 0.125
    })

    // Range-restricted totals.
    const onlyB = await ledger.totals({ from: b.registeredAt })
    expect(onlyB).toEqual({
      outcomes: 2,
      completed: 1,
      open: 1,
      totalMicros: 400,
      wasteMicros: 0,
      attributedMicros: 400,
      wasteRatio: 0
    })

    // Nothing attributed → waste ratio is exactly 0, never NaN.
    const empty = await ledger.totals({ from: '2099-01-01T00:00:00.000Z' })
    expect(empty.wasteRatio).toBe(0)
    expect(empty.attributedMicros).toBe(0)

    function c1(costMicros: number): OutcomeContribution {
      return { provider: 'anthropic', model: 'claude-haiku-4', costMicros, tokens: 0 }
    }
  })
})

describe('OutcomeLedger — persistence', () => {
  it('round trips records, contributions, waste and freeze flags through disk', async () => {
    const dir = await makeTmpDir()
    const file = join(dir, 'outcomes.json')
    const clock = testClock()
    const first = new OutcomeLedger({ state: createOutcomesFile(file), clock: clock.now })
    await first.ready()
    const a = await first.registerOutcome('workflow', 'Migration workflow')
    await first.attachContribution(a.outcomeId, { provider: 'anthropic', model: 'claude-sonnet-4-5', costMicros: 2_500, tokens: 9_000 })
    await first.attachContribution(a.outcomeId, { provider: 'mistral', model: 'mistral-large', costMicros: 800, tokens: 4_000 })
    await first.markWaste(a.outcomeId, 120, 'provider timeout retry')
    const b = await first.registerOutcome('task', 'open task')
    await first.attachContribution(b.outcomeId, { provider: 'openai', model: 'gpt-4.1', costMicros: 90, tokens: 500 })
    await first.complete(a.outcomeId)

    const reopened = new OutcomeLedger({ state: createOutcomesFile(file), clock: clock.now })
    await reopened.ready()
    expect(await reopened.totals()).toEqual(await first.totals())
    const recordA = await reopened.byOutcome(a.outcomeId)
    expect(recordA.frozen).toBe(true)
    expect(recordA.totalMicros).toBe(3_300)
    expect(recordA.wasteMicros).toBe(120)
    expect(recordA.contributions).toHaveLength(2)
    expect(recordA.wasteMarks[0]?.reason).toBe('provider timeout retry')
    // The open record is still open after the round trip.
    const recordB = await reopened.byOutcome(b.outcomeId)
    expect(recordB.frozen).toBe(false)
    expect(recordB.completedAt).toBeNull()
    // Freeze semantics survive the restart.
    await expectReject(
      reopened.attachContribution(a.outcomeId, { provider: 'x', model: 'y', costMicros: 1, tokens: 0 }),
      'CONFLICT'
    )
  })

  it('quarantines a corrupt ledger file and continues from empty', async () => {
    const dir = await makeTmpDir()
    const file = join(dir, 'outcomes.json')
    const first = new OutcomeLedger({ state: createOutcomesFile(file) })
    await first.ready()
    const a = await first.registerOutcome('task', 'will be lost')
    expect((await first.totals()).outcomes).toBe(1)

    const { writeFile } = await import('node:fs/promises')
    await writeFile(file, '[[ not json', 'utf8')
    const reopened = new OutcomeLedger({ state: createOutcomesFile(file) })
    await reopened.ready()
    expect((await reopened.totals()).outcomes).toBe(0)
    // Still usable after quarantine.
    const fresh = await reopened.registerOutcome('task', 'fresh start')
    expect(fresh.outcomeId).not.toBe(a.outcomeId)
    expect((await reopened.totals()).outcomes).toBe(1)
  })
})
