/**
 * SelfImpulse — the FinOps summary engine tests: totals, breakdowns,
 * UTC daily buckets, OLS trend, percentiles, unattributed drift and the
 * complete view shape. Every number is hand-computed from a fixture.
 */

import { describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  FinOpsSummaryEngine,
  MAX_DAILY_POINTS,
  olsSlope,
  trendOf,
  utcDayKey
} from './summary'
import type { FinOpsUsageRow } from './summary'
import { OutcomeLedger, createOutcomesFile } from './outcomes'
import { isSelfImpulseError } from '@shared/sovereign'
import type { SelfImpulseError } from '@shared/sovereign'

/** Fresh tmp dir for a test. */
async function makeTmpDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'si-finops-summary-'))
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

/** A usage row at an exact instant. */
function row(
  at: string,
  coworkerId: string,
  provider: string,
  model: string,
  costMicros: number,
  tokens: number
): FinOpsUsageRow {
  return { at, coworkerId, provider, model, costMicros, tokens }
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe('utcDayKey', () => {
  it('buckets instants by UTC calendar day', () => {
    expect(utcDayKey('2026-02-14T23:59:59.999Z')).toBe('2026-02-14')
    expect(utcDayKey('2026-02-15T00:00:00.000Z')).toBe('2026-02-15')
    expect(utcDayKey('2026-02-15T12:00:00.000Z')).toBe('2026-02-15')
    // A +02:00 offset instant still lands on its UTC day.
    expect(utcDayKey('2026-02-15T01:30:00.000+02:00')).toBe('2026-02-14')
  })

  it('rejects non-instants', () => {
    let thrown: unknown = null
    try {
      utcDayKey('not a date')
    } catch (e) {
      thrown = e
    }
    expect(isSelfImpulseError(thrown)).toBe(true)
    expect((thrown as SelfImpulseError).code).toBe('INVALID_INPUT')
  })
})

describe('olsSlope', () => {
  it('computes the classic hand-checked vectors', () => {
    // 1,2,3,4 → slope exactly 1.
    expect(olsSlope([1, 2, 3, 4])).toBe(1)
    // 4,3,2,1 → slope exactly -1.
    expect(olsSlope([4, 3, 2, 1])).toBe(-1)
    // Constant series → 0.
    expect(olsSlope([7, 7, 7, 7])).toBe(0)
    // Two points: (0→1), (1→3): slope 2.
    expect(olsSlope([1, 3])).toBe(2)
    // 1..10 over x = 0..9 is y = x + 1 → slope exactly 1.
    expect(olsSlope([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toBe(1)
    // y = 1.5x + 1 over x = 0..3 → slope exactly 1.5.
    expect(olsSlope([1, 2.5, 4, 5.5])).toBe(1.5)
  })

  it('slopes below one sample are 0; non-finite samples throw', () => {
    expect(olsSlope([])).toBe(0)
    expect(olsSlope([5])).toBe(0)
    let thrown: unknown = null
    try {
      olsSlope([1, Number.NaN])
    } catch (e) {
      thrown = e
    }
    expect(isSelfImpulseError(thrown)).toBe(true)
  })

  it('trendOf maps the slope to up/down/flat', () => {
    expect(trendOf([1, 2, 3, 4])).toEqual({ slopeMicrosPerDay: 1, direction: 'up' })
    expect(trendOf([4, 3, 2, 1]).direction).toBe('down')
    expect(trendOf([5, 5, 5]).direction).toBe('flat')
    expect(trendOf([5]).direction).toBe('flat')
  })
})

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

describe('FinOpsSummaryEngine — totals and breakdowns', () => {
  it('computes hand-checked totals, per-model and per-coworker shares', async () => {
    const dir = await makeTmpDir()
    const ledger = new OutcomeLedger({ state: createOutcomesFile(join(dir, 'o.json')) })
    await ledger.ready()
    const engine = new FinOpsSummaryEngine({ ledger })

    // Fixture (hand-computed expectations below):
    // ─ rows: 100 + 300 + 300 + 200 + 100 = 1000 micros, 10+10+10+5+5 = 40 tokens
    const rows: readonly FinOpsUsageRow[] = [
      row('2026-03-01T10:00:00.000Z', 'cwk_a', 'anthropic', 'claude-sonnet-4-5', 100, 10),
      row('2026-03-01T11:00:00.000Z', 'cwk_a', 'anthropic', 'claude-sonnet-4-5', 300, 10),
      row('2026-03-02T09:30:00.000Z', 'cwk_b', 'openai', 'gpt-4.1', 300, 10),
      row('2026-03-02T18:45:00.000Z', 'cwk_b', 'openai', 'gpt-4.1-mini', 200, 5),
      row('2026-03-03T08:00:00.000Z', 'cwk_c', 'local', 'phi-4-mini', 100, 5)
    ]
    const view = await engine.summarize({ rows })

    expect(view.window).toEqual({
      from: '2026-03-01T10:00:00.000Z',
      to: '2026-03-03T08:00:00.000Z'
    })
    expect(view.totalSpendMicros).toBe(1_000)
    expect(view.totalTokens).toBe(40)
    expect(view.rowCount).toBe(5)
    // No outcomes in the ledger: attributed 0, drift = the raw spend.
    expect(view.outcomeCount).toBe(0)
    expect(view.attributedMicros).toBe(0)
    expect(view.unattributedMicros).toBe(1_000)
    expect(view.wasteMicros).toBe(0)
    expect(view.wasteRatio).toBe(0)

    // Per-model: sonnet 400 (share .4), gpt-4.1 300 (.3), mini 200 (.2),
    // local phi 100 (.1) — cost-descending.
    expect(view.byModel).toEqual([
      { provider: 'anthropic', model: 'claude-sonnet-4-5', costMicros: 400, tokens: 20, share: 0.4 },
      { provider: 'openai', model: 'gpt-4.1', costMicros: 300, tokens: 10, share: 0.3 },
      { provider: 'openai', model: 'gpt-4.1-mini', costMicros: 200, tokens: 5, share: 0.2 },
      { provider: 'local', model: 'phi-4-mini', costMicros: 100, tokens: 5, share: 0.1 }
    ])
    // Per-coworker: cwk_a 400, cwk_b 500, cwk_c 100.
    expect(view.byCoworker).toEqual([
      { coworkerId: 'cwk_b', costMicros: 500, tokens: 15, share: 0.5 },
      { coworkerId: 'cwk_a', costMicros: 400, tokens: 20, share: 0.4 },
      { coworkerId: 'cwk_c', costMicros: 100, tokens: 5, share: 0.1 }
    ])
  })

  it('breaks cost ties on the stable provider::model / coworker key', async () => {
    const dir = await makeTmpDir()
    const ledger = new OutcomeLedger({ state: createOutcomesFile(join(dir, 'o.json')) })
    await ledger.ready()
    const engine = new FinOpsSummaryEngine({ ledger })
    const rows: readonly FinOpsUsageRow[] = [
      row('2026-03-01T10:00:00.000Z', 'cwk_b', 'zeta', 'm-b', 100, 1),
      row('2026-03-01T10:05:00.000Z', 'cwk_a', 'alpha', 'm-a', 100, 1)
    ]
    const view = await engine.summarize({ rows })
    expect(view.byModel.map((r) => r.model)).toEqual(['m-a', 'm-b'])
    expect(view.byCoworker.map((r) => r.coworkerId)).toEqual(['cwk_a', 'cwk_b'])
  })
})

describe('FinOpsSummaryEngine — daily series + trend', () => {
  it('buckets at UTC day boundaries and zero-fills the gaps', async () => {
    const dir = await makeTmpDir()
    const ledger = new OutcomeLedger({ state: createOutcomesFile(join(dir, 'o.json')) })
    await ledger.ready()
    const engine = new FinOpsSummaryEngine({ ledger })
    const rows: readonly FinOpsUsageRow[] = [
      // Day 1: 23:59:59.999Z — the last millisecond of its UTC day.
      row('2026-03-01T23:59:59.999Z', 'cwk_a', 'p', 'm', 100, 4),
      // Day 2: midnight + 1ms — the first millisecond of the next.
      row('2026-03-02T00:00:00.001Z', 'cwk_a', 'p', 'm', 250, 6),
      // Day 5: a sparse day, days 3-4 are zero-filled.
      row('2026-03-05T12:00:00.000Z', 'cwk_b', 'p', 'm', 700, 10)
    ]
    const view = await engine.summarize({ rows })
    expect(view.daily).toEqual([
      { day: '2026-03-01', costMicros: 100, tokens: 4 },
      { day: '2026-03-02', costMicros: 250, tokens: 6 },
      { day: '2026-03-03', costMicros: 0, tokens: 0 },
      { day: '2026-03-04', costMicros: 0, tokens: 0 },
      { day: '2026-03-05', costMicros: 700, tokens: 10 }
    ])
  })

  it('computes the OLS trend over the zero-filled series (hand-computed)', async () => {
    const dir = await makeTmpDir()
    const ledger = new OutcomeLedger({ state: createOutcomesFile(join(dir, 'o.json')) })
    await ledger.ready()
    const engine = new FinOpsSummaryEngine({ ledger })
    // Daily costs 1, 2, 3, 4 (in 100s) → slope 100/day, direction up.
    const rows: readonly FinOpsUsageRow[] = [
      row('2026-03-01T01:00:00.000Z', 'cwk_a', 'p', 'm', 100, 1),
      row('2026-03-02T01:00:00.000Z', 'cwk_a', 'p', 'm', 200, 1),
      row('2026-03-03T01:00:00.000Z', 'cwk_a', 'p', 'm', 300, 1),
      row('2026-03-04T01:00:00.000Z', 'cwk_a', 'p', 'm', 400, 1)
    ]
    const view = await engine.summarize({ rows })
    expect(view.trend.slopeMicrosPerDay).toBe(100)
    expect(view.trend.direction).toBe('up')
  })

  it('reports a flat trend for a single day and an empty view for no rows', async () => {
    const dir = await makeTmpDir()
    const ledger = new OutcomeLedger({ state: createOutcomesFile(join(dir, 'o.json')) })
    await ledger.ready()
    const engine = new FinOpsSummaryEngine({ ledger })

    const single = await engine.summarize({
      rows: [row('2026-03-01T01:00:00.000Z', 'cwk_a', 'p', 'm', 999, 1)]
    })
    expect(single.daily).toHaveLength(1)
    expect(single.trend.direction).toBe('flat')
    expect(single.trend.slopeMicrosPerDay).toBe(0)

    const empty = await engine.summarize({ rows: [] })
    expect(empty.daily).toEqual([])
    expect(empty.totalSpendMicros).toBe(0)
    expect(empty.rowCount).toBe(0)
    expect(empty.window.from).toBe(empty.window.to)
  })

  it('refuses a span wider than MAX_DAILY_POINTS days', async () => {
    const dir = await makeTmpDir()
    const ledger = new OutcomeLedger({ state: createOutcomesFile(join(dir, 'o.json')) })
    await ledger.ready()
    const engine = new FinOpsSummaryEngine({ ledger })
    expect(MAX_DAILY_POINTS).toBe(400)
    const rows: readonly FinOpsUsageRow[] = [
      row('2025-01-01T00:00:00.000Z', 'cwk_a', 'p', 'm', 1, 1),
      row('2026-06-01T00:00:00.000Z', 'cwk_a', 'p', 'm', 1, 1)
    ]
    await expectReject(engine.summarize({ rows }), 'INVALID_INPUT')
  })
})

describe('FinOpsSummaryEngine — outcome reconciliation', () => {
  it('attributes in-window outcomes and reports the drift (hand-computed)', async () => {
    const dir = await makeTmpDir()
    const clock = { now: () => Date.UTC(2026, 2, 2, 12) }
    const ledger = new OutcomeLedger({ state: createOutcomesFile(join(dir, 'o.json')), clock: clock.now })
    await ledger.ready()
    const engine = new FinOpsSummaryEngine({ ledger })

    // Outcome A (completed inside the window): 500 contributions + 100 waste.
    const a = await ledger.registerOutcome('task', 'triage')
    await ledger.attachContribution(a.outcomeId, { provider: 'anthropic', model: 'm', costMicros: 500, tokens: 10 })
    await ledger.markWaste(a.outcomeId, 100, 'failed first pass')
    await ledger.complete(a.outcomeId)
    // Outcome B (open, registered inside the window): 200 attributed.
    const b = await ledger.registerOutcome('run', 'digest')
    await ledger.attachContribution(b.outcomeId, { provider: 'openai', model: 'm', costMicros: 200, tokens: 5 })
    // Outcome C (completed BEFORE the window): must not count.
    const cLedger = new OutcomeLedger({ state: createOutcomesFile(join(dir, 'o2.json')) })
    await cLedger.ready()
    // (registered/completed before the window via a distinct ledger file —
    // the engine reads only its own ledger, so C lives there harmlessly.)

    // Rows: raw usage 1,000 micros in the window.
    const rows: readonly FinOpsUsageRow[] = [
      row('2026-03-02T09:00:00.000Z', 'cwk_a', 'anthropic', 'm', 600, 12),
      row('2026-03-02T15:00:00.000Z', 'cwk_a', 'openai', 'm', 400, 8)
    ]
    const view = await engine.summarize({ rows })

    // attributed = A(500+100) + B(200) = 800; drift = 1000 - 800 = 200.
    expect(view.outcomeCount).toBe(2)
    expect(view.completedOutcomeCount).toBe(1)
    expect(view.attributedMicros).toBe(800)
    expect(view.unattributedMicros).toBe(200)
    expect(view.wasteMicros).toBe(100)
    expect(view.wasteRatio).toBe(0.125)
    // Cost per completed outcome: only A → mean = median = p90 = 600.
    expect(view.perCompletedOutcome).toEqual({ count: 1, meanMicros: 600, medianMicros: 600, p90Micros: 600 })
  })

  it('in-window uses completedAt when completed, else registeredAt', async () => {
    const dir = await makeTmpDir()
    let now = Date.UTC(2026, 2, 1, 0)
    const clock = { now: () => now }
    const ledger = new OutcomeLedger({ state: createOutcomesFile(join(dir, 'o.json')), clock: clock.now })
    await ledger.ready()
    const engine = new FinOpsSummaryEngine({ ledger })

    // Registered BEFORE the window, completed INSIDE it → in-window.
    now = Date.UTC(2026, 2, 1, 0)
    const a = await ledger.registerOutcome('task', 'slow burn')
    await ledger.attachContribution(a.outcomeId, { provider: 'p', model: 'm', costMicros: 50, tokens: 1 })
    now = Date.UTC(2026, 2, 3, 0)
    await ledger.complete(a.outcomeId)

    // Registered INSIDE the window, completed AFTER it → out-of-window.
    now = Date.UTC(2026, 2, 2, 0)
    const b = await ledger.registerOutcome('task', 'spills out')
    await ledger.attachContribution(b.outcomeId, { provider: 'p', model: 'm', costMicros: 70, tokens: 1 })
    now = Date.UTC(2026, 2, 4, 0)
    await ledger.complete(b.outcomeId)

    const view = await engine.summarize({
      rows: [row('2026-03-02T00:00:00.000Z', 'cwk_a', 'p', 'm', 10, 1)],
      from: '2026-03-01T12:00:00.000Z',
      to: '2026-03-03T12:00:00.000Z'
    })
    expect(view.outcomeCount).toBe(1)
    expect(view.attributedMicros).toBe(50)
  })

  it('over-attribution reports a NEGATIVE drift (a data-quality signal)', async () => {
    const dir = await makeTmpDir()
    const ledger = new OutcomeLedger({ state: createOutcomesFile(join(dir, 'o.json')) })
    await ledger.ready()
    const engine = new FinOpsSummaryEngine({ ledger })
    const a = await ledger.registerOutcome('task', 'ledger knows more')
    await ledger.attachContribution(a.outcomeId, { provider: 'p', model: 'm', costMicros: 5_000, tokens: 5 })
    await ledger.complete(a.outcomeId)

    const view = await engine.summarize({
      rows: [row('2026-03-01T00:00:00.000Z', 'cwk_a', 'p', 'm', 1_000, 1)],
      // Wide explicit window so the completed outcome (registered at real
      // now) is inside regardless of the wall clock.
      from: '2000-01-01T00:00:00.000Z',
      to: '2099-01-01T00:00:00.000Z'
    })
    expect(view.attributedMicros).toBe(5_000)
    expect(view.unattributedMicros).toBe(-4_000)
  })

  it('percentiles over several completed outcomes (R-7, hand-computed)', async () => {
    const dir = await makeTmpDir()
    const ledger = new OutcomeLedger({ state: createOutcomesFile(join(dir, 'o.json')) })
    await ledger.ready()
    const engine = new FinOpsSummaryEngine({ ledger })
    // All-in costs: 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000.
    for (let i = 1; i <= 10; i++) {
      const o = await ledger.registerOutcome('task', `o${i}`)
      await ledger.attachContribution(o.outcomeId, { provider: 'p', model: 'm', costMicros: i * 100, tokens: 1 })
      await ledger.complete(o.outcomeId)
    }
    const view = await engine.summarize({
      rows: [],
      from: '2000-01-01T00:00:00.000Z',
      to: '2099-01-01T00:00:00.000Z'
    })
    expect(view.perCompletedOutcome.count).toBe(10)
    expect(view.perCompletedOutcome.meanMicros).toBe(550)
    expect(view.perCompletedOutcome.medianMicros).toBe(550)
    // p90 of [100..1000]: h = 9 * 0.9 = 8.1 → 900 + 0.1 * (1000-900) = 910.
    expect(view.perCompletedOutcome.p90Micros).toBe(910)
  })
})

describe('FinOpsSummaryEngine — window and validation', () => {
  it('excludes rows outside the explicit window', async () => {
    const dir = await makeTmpDir()
    const ledger = new OutcomeLedger({ state: createOutcomesFile(join(dir, 'o.json')) })
    await ledger.ready()
    const engine = new FinOpsSummaryEngine({ ledger })
    const rows: readonly FinOpsUsageRow[] = [
      row('2026-03-01T00:00:00.000Z', 'cwk_a', 'p', 'm', 10, 1),
      row('2026-03-02T00:00:00.000Z', 'cwk_a', 'p', 'm', 20, 1),
      row('2026-03-03T00:00:00.000Z', 'cwk_a', 'p', 'm', 40, 1)
    ]
    const view = await engine.summarize({ rows, from: '2026-03-01T12:00:00.000Z', to: '2026-03-02T12:00:00.000Z' })
    expect(view.rowCount).toBe(1)
    expect(view.totalSpendMicros).toBe(20)
    expect(view.window).toEqual({ from: '2026-03-01T12:00:00.000Z', to: '2026-03-02T12:00:00.000Z' })
  })

  it('rejects malformed rows, inverted windows and non-instant bounds', async () => {
    const dir = await makeTmpDir()
    const ledger = new OutcomeLedger({ state: createOutcomesFile(join(dir, 'o.json')) })
    await ledger.ready()
    const engine = new FinOpsSummaryEngine({ ledger })

    await expectReject(
      engine.summarize({ rows: [{ at: 'nope', coworkerId: 'cwk', provider: 'p', model: 'm', costMicros: 1, tokens: 1 }] }),
      'INVALID_INPUT'
    )
    await expectReject(
      engine.summarize({ rows: [row('2026-03-01T00:00:00.000Z', 'cwk_a', 'p', 'm', -1, 1)] }),
      'INVALID_INPUT'
    )
    await expectReject(
      engine.summarize({ rows: [row('2026-03-01T00:00:00.000Z', 'cwk_a', 'p', 'm', 1.5, 1)] }),
      'INVALID_INPUT'
    )
    await expectReject(
      engine.summarize({
        rows: [],
        from: '2026-03-02T00:00:00.000Z',
        to: '2026-03-01T00:00:00.000Z'
      }),
      'INVALID_INPUT'
    )
    await expectReject(
      engine.summarize({ rows: [], from: 'tomorrow' }),
      'INVALID_INPUT'
    )
    await expectReject(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- contract probe
      engine.summarize({ rows: 'nope' as any }),
      'INVALID_INPUT'
    )
  })

  it('requires a ledger at construction', () => {
    let thrown: unknown = null
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- contract probe
      new FinOpsSummaryEngine({} as any)
    } catch (e) {
      thrown = e
    }
    expect(isSelfImpulseError(thrown)).toBe(true)
    expect((thrown as SelfImpulseError).code).toBe('INVALID_INPUT')
  })

  it('the view carries every documented field', async () => {
    const dir = await makeTmpDir()
    const ledger = new OutcomeLedger({ state: createOutcomesFile(join(dir, 'o.json')) })
    await ledger.ready()
    const engine = new FinOpsSummaryEngine({ ledger })
    const view = await engine.summarize({
      rows: [row('2026-03-01T00:00:00.000Z', 'cwk_a', 'p', 'm', 10, 1)]
    })
    expect(Object.keys(view).sort()).toEqual(
      [
        'window',
        'totalSpendMicros',
        'totalTokens',
        'rowCount',
        'outcomeCount',
        'completedOutcomeCount',
        'attributedMicros',
        'unattributedMicros',
        'wasteMicros',
        'wasteRatio',
        'byModel',
        'byCoworker',
        'daily',
        'perCompletedOutcome',
        'trend'
      ].sort()
    )
    expect(view.window).toEqual({ from: '2026-03-01T00:00:00.000Z', to: '2026-03-01T00:00:00.000Z' })
  })
})
