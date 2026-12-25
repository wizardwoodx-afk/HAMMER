/**
 * SelfImpulse — the sovereign router's spend circuit breakers tests:
 * per-scope caps, trip/refuse windows, UTC day resets, half-open probes
 * and durable persistence, all driven by an injected clock.
 */

import { describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DAY_MS,
  DEFAULT_BREAKER_CAPS,
  MANUAL_RESET_SENTINEL,
  SpendBreakers,
  breakerKey,
  createBreakersFile,
  nextUtcMidnight,
  rollIfExpired,
  startOfUtcDay,
  toBreakerState,
  validateBreakerBook
} from './index'
import type { BreakerRecord } from './index'
import { isSelfImpulseError } from '@shared/sovereign'
import type { SelfImpulseError } from '@shared/sovereign'

/** Fresh tmp dir for a test. */
async function makeTmpDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'si-breakers-'))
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

/** Assert a sync call throws a SelfImpulseError with the given code. */
function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown = null
  try {
    fn()
  } catch (e) {
    caught = e
  }
  expect(caught, 'expected the call to throw').not.toBeNull()
  expect(isSelfImpulseError(caught)).toBe(true)
  expect((caught as SelfImpulseError).code).toBe(code)
}

/** A mutable deterministic clock. */
function testClock(start: number): { now: () => number; advance: (ms: number) => void } {
  let current = start
  return { now: () => current, advance: (ms: number) => (current += ms) }
}

/** Small caps so trips are cheap to stage. */
const CAPS = { workflowMicros: 1_000, agentMicros: 2_000, dailyMicros: 5_000 }

/** A fresh breakers instance over a tmp file. */
async function makeBreakers(
  dir: string,
  clock: () => number
): Promise<{ breakers: SpendBreakers; file: string }> {
  const file = join(dir, 'breakers.json')
  const breakers = new SpendBreakers({ state: createBreakersFile(file), caps: CAPS, clock })
  await breakers.ready()
  return { breakers, file }
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe('UTC window math', () => {
  it('startOfUtcDay / nextUtcMidnight are hand-computed', () => {
    const ms = Date.UTC(2026, 1, 15, 13, 45, 30, 500)
    expect(startOfUtcDay(ms)).toBe(Date.UTC(2026, 1, 15, 0, 0, 0, 0))
    expect(nextUtcMidnight(ms)).toBe(Date.UTC(2026, 1, 16, 0, 0, 0, 0))
    // Exactly midnight is the start of its own day.
    const midnight = Date.UTC(2026, 1, 15, 0, 0, 0, 0)
    expect(startOfUtcDay(midnight)).toBe(midnight)
    expect(nextUtcMidnight(midnight)).toBe(Date.UTC(2026, 1, 16, 0, 0, 0, 0))
    expect(DAY_MS).toBe(86_400_000)
    expectCode(() => startOfUtcDay(-1), 'INVALID_INPUT')
  })

  it('breakerKey composes scope:ref and validates its parts', () => {
    expect(breakerKey('workflow', 'wf_1')).toBe('workflow:wf_1')
    expect(breakerKey('daily', 'day')).toBe('daily:day')
    expectCode(() => breakerKey('sprint' as 'workflow', 'x'), 'INVALID_INPUT')
    expectCode(() => breakerKey('agent', ''), 'INVALID_INPUT')
    expectCode(() => breakerKey('agent', 'x'.repeat(161)), 'INVALID_INPUT')
    expectCode(() => breakerKey('agent', 'nul\0byte'), 'INVALID_INPUT')
  })

  it('rollIfExpired: daily resets on the UTC day, agent rolls 24h, workflow never', () => {
    const daily: BreakerRecord = {
      scope: 'daily',
      ref: 'day',
      capMicros: 1_000,
      spentMicros: 900,
      status: 'closed',
      trippedAtMs: null,
      windowStartMs: Date.UTC(2026, 1, 14, 0),
      resetsAtMs: Date.UTC(2026, 1, 15, 0),
      probesRemaining: 0
    }
    // Before the boundary: unchanged.
    expect(rollIfExpired(daily, Date.UTC(2026, 1, 14, 23, 59))).toBe(daily)
    // After the boundary: a fresh window anchored on the new UTC day.
    const rolled = rollIfExpired(daily, Date.UTC(2026, 1, 16, 9, 30))
    expect(rolled).toMatchObject({
      spentMicros: 0,
      status: 'closed',
      trippedAtMs: null,
      windowStartMs: Date.UTC(2026, 1, 16, 0),
      resetsAtMs: Date.UTC(2026, 1, 17, 0)
    })
    // Agent: the new window anchors at `now` with a 24h boundary.
    const agent: BreakerRecord = { ...daily, scope: 'agent', ref: 'cwk_1' }
    const rolledAgent = rollIfExpired(agent, Date.UTC(2026, 1, 16, 9, 30))
    expect(rolledAgent).toMatchObject({
      spentMicros: 0,
      windowStartMs: Date.UTC(2026, 1, 16, 9, 30),
      resetsAtMs: Date.UTC(2026, 1, 17, 9, 30)
    })
    // Workflow: resetsAtMs null → never rolls.
    const workflow: BreakerRecord = { ...daily, scope: 'workflow', ref: 'wf', resetsAtMs: null }
    expect(rollIfExpired(workflow, Date.UTC(2027, 0, 1))).toBe(workflow)
  })

  it('toBreakerState projects the wire shape (manual sentinel for workflow)', () => {
    const workflow: BreakerRecord = {
      scope: 'workflow',
      ref: 'wf_1',
      capMicros: 1_000,
      spentMicros: 1_000,
      status: 'open',
      trippedAtMs: 100,
      windowStartMs: 0,
      resetsAtMs: null,
      probesRemaining: 0
    }
    const state = toBreakerState(workflow)
    expect(state).toEqual({
      scope: 'workflow',
      ref: 'wf_1',
      capMicros: 1_000,
      spentMicros: 1_000,
      open: true,
      trippedAt: new Date(100).toISOString(),
      resetsAt: MANUAL_RESET_SENTINEL
    })
    // A half-open breaker is NOT open in wire terms.
    const halfOpen = toBreakerState({ ...workflow, status: 'half-open', spentMicros: 0, trippedAtMs: null, probesRemaining: 1 })
    expect(halfOpen.open).toBe(false)
    expect(MANUAL_RESET_SENTINEL).toBe('9999-12-31T23:59:59.999Z')
  })

  it('validateBreakerBook accepts a good book and rejects drift', () => {
    expect(validateBreakerBook({ records: {} })).toEqual({ records: {} })
    const good = validateBreakerBook({
      records: {
        'workflow:wf': {
          scope: 'workflow',
          ref: 'wf',
          capMicros: 10,
          spentMicros: 5,
          status: 'closed',
          trippedAtMs: null,
          windowStartMs: 0,
          resetsAtMs: null,
          probesRemaining: 0
        }
      }
    })
    expect(good.records['workflow:wf']?.capMicros).toBe(10)
    let thrown: unknown = null
    try {
      validateBreakerBook({ records: { 'workflow:wf': { scope: 'nope' } } })
    } catch (e) {
      thrown = e
    }
    expect(isSelfImpulseError(thrown)).toBe(true)
    expect((thrown as SelfImpulseError).code).toBe('STORAGE_CORRUPT')
  })
})

// ---------------------------------------------------------------------------
// Trip / refuse mechanics
// ---------------------------------------------------------------------------

describe('SpendBreakers — record and assertAllowed', () => {
  it('books spend incrementally and trips exactly at spent ≥ cap', async () => {
    const dir = await makeTmpDir()
    const clock = testClock(Date.UTC(2026, 1, 10, 9))
    const { breakers } = await makeBreakers(dir, clock.now)

    const s1 = await breakers.record('workflow', 'wf_1', 400)
    expect(s1).toMatchObject({ scope: 'workflow', ref: 'wf_1', spentMicros: 400, open: false })
    const s2 = await breakers.record('workflow', 'wf_1', 599)
    expect(s2.spentMicros).toBe(999)
    expect(s2.open).toBe(false)
    const s3 = await breakers.record('workflow', 'wf_1', 1)
    expect(s3.spentMicros).toBe(1_000)
    expect(s3.open).toBe(true)
    expect(s3.trippedAt).not.toBeNull()
  })

  it('while open, assertAllowed refuses with BUDGET_EXCEEDED carrying the breaker details', async () => {
    const dir = await makeTmpDir()
    const clock = testClock(Date.UTC(2026, 1, 10, 9))
    const { breakers } = await makeBreakers(dir, clock.now)
    await breakers.record('workflow', 'wf_1', 1_000) // trips the 1000 cap

    let thrown: unknown = null
    try {
      await breakers.assertAllowed('workflow', 'wf_1')
    } catch (e) {
      thrown = e
    }
    expect(isSelfImpulseError(thrown)).toBe(true)
    const err = thrown as SelfImpulseError
    expect(err.code).toBe('BUDGET_EXCEEDED')
    const details = err.details as Record<string, unknown>
    expect(details.breakerScope).toBe('workflow')
    expect(details.breakerRef).toBe('wf_1')
    expect(details.capMicros).toBe(1_000)
    expect(details.spentMicros).toBe(1_000)
    expect(details.status).toBe('open')

    // willRefuse peeks without throwing.
    expect(await breakers.willRefuse('workflow', 'wf_1')).toBe(true)
    // A never-seen scope is allowed and does not create state.
    await breakers.assertAllowed('workflow', 'wf_other')
    expect(await breakers.willRefuse('workflow', 'wf_other')).toBe(false)
    expect((await breakers.list()).map((b) => b.ref)).toEqual(['wf_1'])
  })

  it('receipts booked while open still count (accounting never loses money)', async () => {
    const dir = await makeTmpDir()
    const clock = testClock(Date.UTC(2026, 1, 10, 9))
    const { breakers } = await makeBreakers(dir, clock.now)
    await breakers.record('workflow', 'wf_1', 1_000)
    await breakers.record('workflow', 'wf_1', 250) // in-flight receipt
    const state = await breakers.state('workflow', 'wf_1')
    expect(state.spentMicros).toBe(1_250)
    expect(state.open).toBe(true)
  })

  it('scopes are independent: an open workflow does not touch the agent or day', async () => {
    const dir = await makeTmpDir()
    const clock = testClock(Date.UTC(2026, 1, 10, 9))
    const { breakers } = await makeBreakers(dir, clock.now)
    await breakers.record('workflow', 'wf_1', 1_000)
    await breakers.assertAllowed('agent', 'cwk_1')
    await breakers.assertAllowed('daily', 'day')
    await breakers.assertAllowed('workflow', 'wf_2')
    // Agent cap is 2000, daily 5000.
    const agent = await breakers.record('agent', 'cwk_1', 2_000)
    expect(agent.open).toBe(true)
    const daily = await breakers.record('daily', 'day', 4_999)
    expect(daily.open).toBe(false)
  })

  it('the daily scope keys everything under the conventional "day" ref', async () => {
    const dir = await makeTmpDir()
    const clock = testClock(Date.UTC(2026, 1, 10, 9))
    const { breakers } = await makeBreakers(dir, clock.now)
    const state = await breakers.state('daily', 'day')
    expect(state.capMicros).toBe(5_000)
    expect(state.resetsAt).toBe(new Date(Date.UTC(2026, 1, 11, 0)).toISOString())
    // DEFAULT_BREAKER_CAPS documents the production defaults.
    expect(DEFAULT_BREAKER_CAPS).toEqual({
      workflowMicros: 5_000_000,
      agentMicros: 10_000_000,
      dailyMicros: 25_000_000
    })
  })

  it('records zero-micros receipts without creating spurious trips', async () => {
    const dir = await makeTmpDir()
    const clock = testClock(Date.UTC(2026, 1, 10, 9))
    const { breakers } = await makeBreakers(dir, clock.now)
    const state = await breakers.record('workflow', 'wf_free', 0)
    expect(state.spentMicros).toBe(0)
    expect(state.open).toBe(false)
    expect(await breakers.willRefuse('workflow', 'wf_free')).toBe(false)
  })

  it('validates scope, ref and micros', async () => {
    const dir = await makeTmpDir()
    const { breakers } = await makeBreakers(dir, () => 0)
    await expectReject(breakers.record('epoch' as 'daily', 'day', 1), 'INVALID_INPUT')
    await expectReject(breakers.record('daily', '', 1), 'INVALID_INPUT')
    await expectReject(breakers.record('daily', 'day', -1), 'INVALID_INPUT')
    await expectReject(breakers.record('daily', 'day', 1.5), 'INVALID_INPUT')
    await expectReject(breakers.assertAllowed('nope' as 'daily', 'day'), 'INVALID_INPUT')
  })

  it('rejects invalid caps at construction', () => {
    let thrown: unknown = null
    try {
      new SpendBreakers({
        state: createBreakersFile('/tmp/never-used.json'),
        caps: { workflowMicros: 0, agentMicros: 10, dailyMicros: 10 }
      })
    } catch (e) {
      thrown = e
    }
    expect(isSelfImpulseError(thrown)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Window resets
// ---------------------------------------------------------------------------

describe('SpendBreakers — daily reset at the UTC boundary', () => {
  it('a tripped daily breaker self-heals at midnight UTC', async () => {
    const dir = await makeTmpDir()
    // Start at 23:00 UTC on Feb 10.
    const clock = testClock(Date.UTC(2026, 1, 10, 23, 0))
    const { breakers } = await makeBreakers(dir, clock.now)
    await breakers.record('daily', 'day', 5_000) // trips
    expect(await breakers.willRefuse('daily', 'day')).toBe(true)
    expect((await breakers.state('daily', 'day')).resetsAt).toBe(
      new Date(Date.UTC(2026, 1, 11, 0)).toISOString()
    )

    // One millisecond before midnight: still open.
    clock.advance(59 * 60 * 1000 + 59 * 1_000 + 999) // 23:59:59.999
    expect(await breakers.willRefuse('daily', 'day')).toBe(true)

    // At midnight: rolled fresh — closed, zero spend, next boundary.
    clock.advance(1)
    expect(await breakers.willRefuse('daily', 'day')).toBe(false)
    const healed = await breakers.state('daily', 'day')
    expect(healed.spentMicros).toBe(0)
    expect(healed.open).toBe(false)
    expect(healed.resetsAt).toBe(new Date(Date.UTC(2026, 1, 12, 0)).toISOString())
    await breakers.assertAllowed('daily', 'day')
  })

  it('an agent breaker rolls its 24h window anchored at first activity', async () => {
    const dir = await makeTmpDir()
    const clock = testClock(Date.UTC(2026, 1, 10, 9))
    const { breakers } = await makeBreakers(dir, clock.now)
    await breakers.record('agent', 'cwk_1', 2_000) // trips the 2000 cap
    expect(await breakers.willRefuse('agent', 'cwk_1')).toBe(true)
    clock.advance(DAY_MS - 1)
    expect(await breakers.willRefuse('agent', 'cwk_1')).toBe(true)
    clock.advance(1)
    expect(await breakers.willRefuse('agent', 'cwk_1')).toBe(false)
    const rolled = await breakers.state('agent', 'cwk_1')
    expect(rolled.spentMicros).toBe(0)
    expect(rolled.resetsAt).toBe(new Date(Date.UTC(2026, 1, 11, 9) + DAY_MS).toISOString())
  })

  it('a workflow breaker NEVER auto-resets (manual sentinel)', async () => {
    const dir = await makeTmpDir()
    const clock = testClock(Date.UTC(2026, 1, 10, 9))
    const { breakers } = await makeBreakers(dir, clock.now)
    await breakers.record('workflow', 'wf_1', 1_000)
    clock.advance(365 * DAY_MS)
    expect(await breakers.willRefuse('workflow', 'wf_1')).toBe(true)
    expect((await breakers.state('workflow', 'wf_1')).resetsAt).toBe(MANUAL_RESET_SENTINEL)
  })
})

// ---------------------------------------------------------------------------
// Half-open probing
// ---------------------------------------------------------------------------

describe('SpendBreakers — half-open probes after a reset', () => {
  it('a manual reset opens a fresh half-open window with exactly one probe', async () => {
    const dir = await makeTmpDir()
    const clock = testClock(Date.UTC(2026, 1, 10, 9))
    const { breakers } = await makeBreakers(dir, clock.now)
    await breakers.record('workflow', 'wf_1', 1_000)
    clock.advance(1_000)
    const reset = await breakers.reset('workflow', 'wf_1')
    expect(reset.spentMicros).toBe(0)
    expect(reset.open).toBe(false) // half-open is not open in wire terms

    // The probe allowance: one assertAllowed passes…
    await breakers.assertAllowed('workflow', 'wf_1')
    // …the second is refused (allowance spent).
    await expectReject(breakers.assertAllowed('workflow', 'wf_1'), 'BUDGET_EXCEEDED')
    expect(await breakers.willRefuse('workflow', 'wf_1')).toBe(true)
  })

  it('a probe receipt closes the breaker when the spend lands under the cap', async () => {
    const dir = await makeTmpDir()
    const clock = testClock(Date.UTC(2026, 1, 10, 9))
    const { breakers } = await makeBreakers(dir, clock.now)
    await breakers.record('workflow', 'wf_1', 1_000)
    await breakers.reset('workflow', 'wf_1')
    await breakers.assertAllowed('workflow', 'wf_1')
    const closed = await breakers.record('workflow', 'wf_1', 400)
    expect(closed.spentMicros).toBe(400)
    expect(closed.open).toBe(false)
    await breakers.assertAllowed('workflow', 'wf_1') // closed → normal sends
  })

  it('a probe receipt over the cap re-trips immediately', async () => {
    const dir = await makeTmpDir()
    const clock = testClock(Date.UTC(2026, 1, 10, 9))
    const { breakers } = await makeBreakers(dir, clock.now)
    await breakers.record('workflow', 'wf_1', 1_000)
    await breakers.reset('workflow', 'wf_1')
    await breakers.assertAllowed('workflow', 'wf_1')
    const reTripped = await breakers.record('workflow', 'wf_1', 1_200)
    expect(reTripped.open).toBe(true)
    await expectReject(breakers.assertAllowed('workflow', 'wf_1'), 'BUDGET_EXCEEDED')
  })

  it('resetting a never-seen scope returns the would-be closed state, no record', async () => {
    const dir = await makeTmpDir()
    const clock = testClock(Date.UTC(2026, 1, 10, 9))
    const { breakers } = await makeBreakers(dir, clock.now)
    const state = await breakers.reset('agent', 'cwk_new')
    expect(state.spentMicros).toBe(0)
    expect(state.capMicros).toBe(2_000)
    expect((await breakers.list()).map((b) => b.ref)).toEqual([])
  })

  it('completeWorkflow is the natural-path reset for the workflow scope', async () => {
    const dir = await makeTmpDir()
    const clock = testClock(Date.UTC(2026, 1, 10, 9))
    const { breakers } = await makeBreakers(dir, clock.now)
    await breakers.record('workflow', 'wf_1', 1_000)
    const fresh = await breakers.completeWorkflow('wf_1')
    expect(fresh.spentMicros).toBe(0)
    await breakers.assertAllowed('workflow', 'wf_1') // the single probe
    await expectReject(breakers.assertAllowed('workflow', 'wf_1'), 'BUDGET_EXCEEDED')
  })
})

// ---------------------------------------------------------------------------
// Caps override + persistence
// ---------------------------------------------------------------------------

describe('SpendBreakers — setCap and persistence', () => {
  it('setCap overrides per-ref and trips immediately when spend already meets it', async () => {
    const dir = await makeTmpDir()
    const clock = testClock(Date.UTC(2026, 1, 10, 9))
    const { breakers } = await makeBreakers(dir, clock.now)
    await breakers.record('workflow', 'wf_1', 500)
    const lowered = await breakers.setCap('workflow', 'wf_1', 400)
    expect(lowered.capMicros).toBe(400)
    expect(lowered.open).toBe(true) // 500 ≥ 400 → immediate trip
    await expectReject(breakers.assertAllowed('workflow', 'wf_1'), 'BUDGET_EXCEEDED')

    // Raising the cap back does NOT auto-close a tripped breaker — the
    // trip stands until a manual reset (that is what reset is for).
    const raised = await breakers.setCap('workflow', 'wf_1', 2_000)
    expect(raised.open).toBe(true)
    await breakers.reset('workflow', 'wf_1')
    await breakers.assertAllowed('workflow', 'wf_1') // the probe passes
    // setCap on a never-seen scope pre-configures without creating spend.
    const pre = await breakers.setCap('agent', 'cwk_pre', 300)
    expect(pre).toMatchObject({ capMicros: 300, spentMicros: 0, open: false })
    await expectReject(breakers.setCap('daily', 'day', 0), 'INVALID_INPUT')
  })

  it('per-ref cap overrides apply from construction', async () => {
    const file = join(await makeTmpDir(), 'breakers.json')
    const breakers = new SpendBreakers({
      state: createBreakersFile(file),
      caps: CAPS,
      perRefCaps: { 'workflow:wf_tight': 100 },
      clock: () => 0
    })
    await breakers.ready()
    const state = await breakers.state('workflow', 'wf_tight')
    expect(state.capMicros).toBe(100)
    const tripped = await breakers.record('workflow', 'wf_tight', 100)
    expect(tripped.open).toBe(true)
  })

  it('persists the whole book across restarts (windows included)', async () => {
    const dir = await makeTmpDir()
    const file = join(dir, 'breakers.json')
    const start = Date.UTC(2026, 1, 10, 23, 30)
    const clock = testClock(start)
    const first = new SpendBreakers({ state: createBreakersFile(file), caps: CAPS, clock: clock.now })
    await first.ready()
    await first.record('workflow', 'wf_1', 1_000)
    await first.record('agent', 'cwk_1', 700)
    await first.record('daily', 'day', 300)
    await first.setCap('agent', 'cwk_2', 123)

    const reopened = new SpendBreakers({ state: createBreakersFile(file), caps: CAPS, clock: clock.now })
    await reopened.ready()
    expect(await reopened.willRefuse('workflow', 'wf_1')).toBe(true)
    expect((await reopened.state('agent', 'cwk_1')).spentMicros).toBe(700)
    expect((await reopened.state('agent', 'cwk_2')).capMicros).toBe(123)
    expect((await reopened.state('daily', 'day')).spentMicros).toBe(300)

    // The daily window rolls after midnight even across the restart.
    clock.advance(DAY_MS)
    const healed = await reopened.state('daily', 'day')
    expect(healed.spentMicros).toBe(0)
    // The workflow stays open across the restart.
    expect(await reopened.willRefuse('workflow', 'wf_1')).toBe(true)
  })

  it('state() of a never-seen scope does not create a record', async () => {
    const dir = await makeTmpDir()
    const clock = testClock(Date.UTC(2026, 1, 10, 9))
    const { breakers } = await makeBreakers(dir, clock.now)
    const state = await breakers.state('workflow', 'wf_ghost')
    expect(state).toMatchObject({ capMicros: 1_000, spentMicros: 0, open: false })
    expect(await breakers.list()).toEqual([])
  })

  it('list() is sorted by scope then ref', async () => {
    const dir = await makeTmpDir()
    const clock = testClock(Date.UTC(2026, 1, 10, 9))
    const { breakers } = await makeBreakers(dir, clock.now)
    await breakers.record('workflow', 'wf_b', 1)
    await breakers.record('agent', 'cwk_z', 1)
    await breakers.record('workflow', 'wf_a', 1)
    await breakers.record('daily', 'day', 1)
    const refs = (await breakers.list()).map((b) => `${b.scope}:${b.ref}`)
    expect(refs).toEqual(['agent:cwk_z', 'daily:day', 'workflow:wf_a', 'workflow:wf_b'])
  })
})
