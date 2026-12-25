/**
 * Wake Queue + Spend Budgets contract: coalescing inside vs outside the
 * window, FIFO drain, opt-in timer due marking, budget states at their
 * exact boundaries, estimated and unpriced spend accounting, UTC month
 * rollover, and ledger persistence across instances (queue entries are
 * in-memory only and never persist). Tmp-dir backed; no profile touched.
 */
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { WakeQueue, WakeQueueError, monthKey } from './wakeQueue'

const T0 = Date.UTC(2026, 11, 13, 12, 0, 0)

function makeQueue(startMs = T0) {
  const dir = mkdtempSync(join(tmpdir(), 'si-wake-queue-'))
  let nowMs = startMs
  const queue = new WakeQueue({ rootDir: dir, now: () => nowMs })
  return {
    queue,
    dir,
    advance(ms: number) {
      nowMs += ms
    },
    setNow(ms: number) {
      nowMs = ms
    },
    now: () => nowMs
  }
}

describe('monthKey', () => {
  it('derives YYYY-MM in UTC from epoch ms and ISO strings', () => {
    expect(monthKey(Date.UTC(2026, 11, 13, 23, 59))).toBe('2026-12')
    expect(monthKey('2026-12-13T23:59:59.000Z')).toBe('2026-12')
    expect(monthKey('2027-01-01T00:00:00.000Z')).toBe('2027-01')
    expect(monthKey('2026-12')).toBe('2026-12')
    expect(monthKey(0)).toBe('1970-01')
  })

  it('rejects unparseable input with a WakeQueueError', () => {
    expect(() => monthKey('not-a-date')).toThrow(WakeQueueError)
    expect(() => monthKey(Number.NaN)).toThrow(WakeQueueError)
  })
})

describe('enqueue coalescing', () => {
  it('coalesces a repeat inside the window and starts a new entry after it', () => {
    const { queue, advance, now } = makeQueue()

    const first = queue.enqueue({ agentId: 'agent-1', reason: 'assignment', taskId: 'task-1' })
    expect(first.coalesced).toBe(false)
    expect(first.entry.coalescedCount).toBe(0)
    expect(first.entry.requestedAt).toBe(new Date(T0).toISOString())

    advance(29_999)
    const second = queue.enqueue({ agentId: 'agent-1', reason: 'assignment', taskId: 'task-1' })
    expect(second.coalesced).toBe(true)
    expect(second.entry.id).toBe(first.entry.id)
    expect(second.entry.coalescedCount).toBe(1)
    expect(second.entry.requestedAt).toBe(new Date(now()).toISOString())
    expect(queue.pendingCount('agent-1')).toBe(1)

    // Exactly one default window after the refreshed request: no longer
    // younger than the window, so a fresh entry starts.
    advance(30_000)
    const third = queue.enqueue({ agentId: 'agent-1', reason: 'assignment', taskId: 'task-1' })
    expect(third.coalesced).toBe(false)
    expect(third.entry.id).not.toBe(first.entry.id)
    expect(third.entry.coalescedCount).toBe(0)
    expect(queue.pendingCount('agent-1')).toBe(2)
  })

  it('does not coalesce across agents, reasons, or tasks', () => {
    const { queue } = makeQueue()
    queue.enqueue({ agentId: 'agent-1', reason: 'assignment', taskId: 'task-1' })
    expect(queue.enqueue({ agentId: 'agent-2', reason: 'assignment', taskId: 'task-1' }).coalesced).toBe(false)
    expect(queue.enqueue({ agentId: 'agent-1', reason: 'comment', taskId: 'task-1' }).coalesced).toBe(false)
    expect(queue.enqueue({ agentId: 'agent-1', reason: 'assignment', taskId: 'task-2' }).coalesced).toBe(false)
    expect(queue.enqueue({ agentId: 'agent-1', reason: 'assignment' }).coalesced).toBe(false)
    expect(queue.pendingCount()).toBe(5)
    expect(queue.pendingCount('agent-1')).toBe(4)
    expect(queue.pendingCount('agent-2')).toBe(1)
  })

  it('honours a custom coalesce window', () => {
    const dir = mkdtempSync(join(tmpdir(), 'si-wake-queue-'))
    let nowMs = T0
    const queue = new WakeQueue({ rootDir: dir, now: () => nowMs, coalesceWindowMs: 5_000 })
    queue.enqueue({ agentId: 'agent-1', reason: 'routine' })
    nowMs += 4_999
    expect(queue.enqueue({ agentId: 'agent-1', reason: 'routine' }).coalesced).toBe(true)
    nowMs += 5_001
    expect(queue.enqueue({ agentId: 'agent-1', reason: 'routine' }).coalesced).toBe(false)
  })

  it('rejects invalid wake requests', () => {
    const { queue } = makeQueue()
    expect(() => queue.enqueue({ agentId: '', reason: 'manual' })).toThrow(WakeQueueError)
    expect(() => queue.enqueue({ agentId: 'agent-1', reason: 'bogus' as never })).toThrow(WakeQueueError)
    expect(() => queue.enqueue({ agentId: 'agent-1', reason: 'manual', taskId: '' })).toThrow(WakeQueueError)
  })
})

describe('peek and drain', () => {
  it('drains FIFO per agent, honouring max, leaving other agents untouched', () => {
    const { queue } = makeQueue()
    const a = queue.enqueue({ agentId: 'agent-1', reason: 'manual', taskId: 'task-1', detail: 'first' }).entry
    const b = queue.enqueue({ agentId: 'agent-1', reason: 'assignment', taskId: 'task-2' }).entry
    queue.enqueue({ agentId: 'agent-2', reason: 'manual', taskId: 'task-9' })

    expect(queue.peek('agent-1').map((e) => e.id)).toEqual([a.id, b.id])
    expect(queue.pendingCount('agent-1')).toBe(2)

    expect(queue.drain('agent-1', 1).map((e) => e.id)).toEqual([a.id])
    expect(queue.peek('agent-1').map((e) => e.id)).toEqual([b.id])

    expect(queue.drain('agent-1').map((e) => e.id)).toEqual([b.id])
    expect(queue.drain('agent-1')).toEqual([])
    expect(queue.pendingCount()).toBe(1)
    expect(queue.peek('agent-2')).toHaveLength(1)
  })

  it('peek returns copies that cannot rewrite the queued entry', () => {
    const { queue } = makeQueue()
    queue.enqueue({ agentId: 'agent-1', reason: 'manual' })
    const peeked = queue.peek('agent-1')[0]!
    peeked.coalescedCount = 999
    expect(queue.peek('agent-1')[0]!.coalescedCount).toBe(0)
  })
})

describe('opt-in timers', () => {
  it('never reports agents that never armed a timer', () => {
    const { queue, advance } = makeQueue()
    queue.enqueue({ agentId: 'agent-1', reason: 'manual' })
    advance(3_600_000)
    expect(queue.dueTimerAgents()).toEqual([])
  })

  it('reports due only once the interval elapses, then marks fired', () => {
    const { queue, now } = makeQueue()
    queue.setTimer('agent-1', 60)

    expect(queue.dueTimerAgents(now() + 59_000)).toEqual([])
    expect(queue.dueTimerAgents(now() + 60_000)).toEqual(['agent-1'])
    // Marked fired by the reporting call: not due again immediately.
    expect(queue.dueTimerAgents(now() + 60_000)).toEqual([])
    expect(queue.dueTimerAgents(now() + 119_999)).toEqual([])
    expect(queue.dueTimerAgents(now() + 120_000)).toEqual(['agent-1'])
  })

  it('still counts a timer agent as due while it has pending queue entries', () => {
    const { queue, advance } = makeQueue()
    queue.enqueue({ agentId: 'agent-1', reason: 'assignment', taskId: 'task-1' })
    queue.setTimer('agent-1', 30)
    advance(30_000)
    expect(queue.pendingCount('agent-1')).toBe(1)
    expect(queue.dueTimerAgents()).toEqual(['agent-1'])
  })

  it('stops reporting after setTimer null disables the timer', () => {
    const { queue, advance } = makeQueue()
    queue.setTimer('agent-1', 60)
    queue.setTimer('agent-1', null)
    advance(600_000)
    expect(queue.dueTimerAgents()).toEqual([])
  })

  it('rejects invalid timer intervals', () => {
    const { queue } = makeQueue()
    expect(() => queue.setTimer('agent-1', 0)).toThrow(WakeQueueError)
    expect(() => queue.setTimer('agent-1', -5)).toThrow(WakeQueueError)
    expect(() => queue.setTimer('', 60)).toThrow(WakeQueueError)
  })
})

describe('Spend Budgets states', () => {
  it('is unlimited with no budget set, and tracks spend against null pct', () => {
    const { queue } = makeQueue()
    const assessment = queue.recordSpend('project', 'project-1', 12.5)
    expect(assessment).toMatchObject({
      scopeKind: 'project',
      scopeId: 'project-1',
      spentUsd: 12.5,
      limitUsd: null,
      pct: null,
      state: 'unlimited'
    })
    expect(queue.isPaused('project', 'project-1')).toBe(false)
  })

  it('moves ok -> warning at exactly 80% -> paused at exactly 100%', () => {
    const { queue } = makeQueue()
    queue.setBudget('agent', 'agent-1', 100)

    let assessment = queue.recordSpend('agent', 'agent-1', 79)
    expect(assessment.state).toBe('ok')
    expect(assessment.pct).toBeCloseTo(79)
    expect(queue.isPaused('agent', 'agent-1')).toBe(false)

    assessment = queue.recordSpend('agent', 'agent-1', 1)
    expect(assessment.spentUsd).toBe(80)
    expect(assessment.pct).toBeCloseTo(80)
    expect(assessment.state).toBe('warning')
    expect(queue.isPaused('agent', 'agent-1')).toBe(false)

    assessment = queue.recordSpend('agent', 'agent-1', 20)
    expect(assessment.spentUsd).toBe(100)
    expect(assessment.pct).toBeCloseTo(100)
    expect(assessment.state).toBe('paused')
    expect(queue.isPaused('agent', 'agent-1')).toBe(true)
  })

  it('tracks estimated spend as a subset of total spend', () => {
    const { queue } = makeQueue()
    queue.setBudget('company', 'company', 200)
    queue.recordSpend('company', 'company', 30, { estimated: true })
    const assessment = queue.recordSpend('company', 'company', 10)
    expect(assessment.spentUsd).toBe(40)
    expect(assessment.estimatedUsd).toBe(30)
    expect(assessment.state).toBe('ok')
  })

  it('counts unpriced spend without adding dollars', () => {
    const { queue } = makeQueue()
    queue.setBudget('agent', 'agent-1', 100)
    queue.recordSpend('agent', 'agent-1', 10)
    const assessment = queue.recordSpend('agent', 'agent-1', 999, {
      unpriced: true,
      tokensIn: 100,
      tokensOut: 50
    })
    expect(assessment.spentUsd).toBe(10)
    expect(assessment.unpricedCount).toBe(1)
    expect(assessment.pct).toBeCloseTo(10)
    expect(assessment.state).toBe('ok')
  })

  it('rejects invalid budget and spend amounts', () => {
    const { queue } = makeQueue()
    expect(() => queue.setBudget('agent', 'agent-1', -1)).toThrow(WakeQueueError)
    expect(() => queue.setBudget('agent', 'agent-1', Number.NaN)).toThrow(WakeQueueError)
    expect(() => queue.recordSpend('agent', 'agent-1', -0.01)).toThrow(WakeQueueError)
    expect(() => queue.recordSpend('agent', '', 1)).toThrow(WakeQueueError)
  })
})

describe('ensureBudget', () => {
  it('seeds an absent budget and returns the assessment', () => {
    const { queue } = makeQueue()
    const assessment = queue.ensureBudget('project', 'task-1', 100)
    expect(assessment).toMatchObject({
      scopeKind: 'project',
      scopeId: 'task-1',
      spentUsd: 0,
      limitUsd: 100,
      pct: 0,
      state: 'ok'
    })
    expect(queue.assessment('project', 'task-1').limitUsd).toBe(100)
  })

  it('never overwrites an existing budget, so an operator raise wins over the default', () => {
    const { queue } = makeQueue()
    queue.setBudget('project', 'task-1', 250)
    queue.recordSpend('project', 'task-1', 90)
    const assessment = queue.ensureBudget('project', 'task-1', 100)
    expect(assessment.limitUsd).toBe(250)
    expect(assessment.state).toBe('ok')
  })

  it('persists the seeded budget across instances like setBudget', () => {
    const dir = mkdtempSync(join(tmpdir(), 'si-wake-queue-'))
    const now = () => T0
    new WakeQueue({ rootDir: dir, now }).ensureBudget('agent', 'agent-1', 75)
    expect(new WakeQueue({ rootDir: dir, now }).assessment('agent', 'agent-1').limitUsd).toBe(75)
  })

  it('rejects invalid amounts, scope kinds and ids', () => {
    const { queue } = makeQueue()
    expect(() => queue.ensureBudget('agent', 'agent-1', -1)).toThrow(WakeQueueError)
    expect(() => queue.ensureBudget('agent', 'agent-1', Number.NaN)).toThrow(WakeQueueError)
    expect(() => queue.ensureBudget('bogus' as never, 'agent-1', 10)).toThrow(WakeQueueError)
    expect(() => queue.ensureBudget('agent', '  ', 10)).toThrow(WakeQueueError)
  })
})

describe('month rollover', () => {
  it('resets current-month spend when the UTC month turns over', () => {
    const { queue, setNow } = makeQueue()
    queue.setBudget('agent', 'agent-1', 100)
    queue.recordSpend('agent', 'agent-1', 90, { estimated: true })
    queue.recordSpend('agent', 'agent-1', 5, { unpriced: true })
    expect(queue.assessment('agent', 'agent-1')).toMatchObject({
      spentUsd: 90,
      estimatedUsd: 90,
      unpricedCount: 1,
      state: 'warning'
    })

    setNow(Date.UTC(2027, 0, 1, 0, 0, 0))
    expect(queue.assessment('agent', 'agent-1')).toMatchObject({
      spentUsd: 0,
      estimatedUsd: 0,
      unpricedCount: 0,
      limitUsd: 100,
      pct: 0,
      state: 'ok'
    })
    expect(queue.spendInMonth('agent', 'agent-1', '2026-12')).toBe(90)
    expect(queue.spendInMonth('agent', 'agent-1', '2027-01')).toBe(0)

    queue.recordSpend('agent', 'agent-1', 4)
    expect(queue.spendInMonth('agent', 'agent-1', '2027-01')).toBe(4)
    expect(queue.spendInMonth('agent', 'agent-1', '2026-12')).toBe(90)
  })

  it('rejects malformed month keys in spendInMonth', () => {
    const { queue } = makeQueue()
    expect(() => queue.spendInMonth('agent', 'agent-1', '2026-13')).toThrow(WakeQueueError)
    expect(() => queue.spendInMonth('agent', 'agent-1', 'Dec 2026')).toThrow(WakeQueueError)
  })
})

describe('persistence', () => {
  it('round-trips budgets and spend across instances while the queue stays in-memory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'si-wake-queue-'))
    const now = () => T0
    const first = new WakeQueue({ rootDir: dir, now })
    first.setBudget('agent', 'agent-1', 100)
    first.recordSpend('agent', 'agent-1', 85, { estimated: true, tokensIn: 200, tokensOut: 80 })
    first.recordSpend('agent', 'agent-1', 0, { unpriced: true })
    first.enqueue({ agentId: 'agent-1', reason: 'manual', taskId: 'task-1' })

    // On disk: exactly the budgets + spend ledger shape.
    const parsed = JSON.parse(readFileSync(join(dir, 'spend-budgets.json'), 'utf8')) as {
      budgets: Record<string, { limitUsd: number }>
      spend: Record<string, Record<string, Record<string, number>>>
    }
    expect(parsed.budgets).toEqual({ 'agent:agent-1': { limitUsd: 100 } })
    expect(parsed.spend['agent:agent-1']!['2026-12']).toMatchObject({
      usd: 85,
      estimatedUsd: 85,
      unpricedCount: 1,
      tokensIn: 200,
      tokensOut: 80
    })

    const reopened = new WakeQueue({ rootDir: dir, now })
    expect(reopened.assessment('agent', 'agent-1')).toMatchObject({
      spentUsd: 85,
      estimatedUsd: 85,
      unpricedCount: 1,
      limitUsd: 100,
      state: 'warning'
    })
    expect(reopened.isPaused('agent', 'agent-1')).toBe(false)
    // Queue entries are in-memory only: nothing survives the new instance.
    expect(reopened.pendingCount()).toBe(0)
  })

  it('keeps budgets independent per scope kind and id', () => {
    const { queue } = makeQueue()
    queue.setBudget('company', 'company', 500)
    queue.setBudget('agent', 'agent-1', 50)
    queue.recordSpend('agent', 'agent-1', 50)
    expect(queue.isPaused('agent', 'agent-1')).toBe(true)
    expect(queue.assessment('company', 'company').state).toBe('ok')
    expect(queue.assessment('project', 'project-1').state).toBe('unlimited')
  })

  it('projects spend without recording it, with wouldWarn/wouldPause edges', () => {
    const { queue } = makeQueue()
    queue.setBudget('agent', 'agent-1', 100)
    queue.recordSpend('agent', 'agent-1', 79)

    const within = queue.projectedAssessment('agent', 'agent-1', 0.5)
    expect(within.state).toBe('ok')
    expect(within.wouldWarn).toBe(false)
    expect(within.wouldPause).toBe(false)
    expect(within.projectedAddUsd).toBe(0.5)

    const warns = queue.projectedAssessment('agent', 'agent-1', 1)
    expect(warns.state).toBe('warning')
    expect(warns.wouldWarn).toBe(true)
    expect(warns.wouldPause).toBe(false)
    expect(warns.spentUsd).toBe(80)

    const pauses = queue.projectedAssessment('agent', 'agent-1', 21)
    expect(pauses.state).toBe('paused')
    expect(pauses.wouldPause).toBe(true)
    expect(pauses.pct).toBeCloseTo(100)

    // Nothing was recorded by any projection.
    const after = queue.assessment('agent', 'agent-1')
    expect(after.spentUsd).toBe(79)
    expect(after.state).toBe('ok')
  })

  it('projects unlimited scopes as unlimited and rejects bad projections', () => {
    const { queue } = makeQueue()
    const projected = queue.projectedAssessment('project', 'project-9', 500)
    expect(projected.state).toBe('unlimited')
    expect(projected.pct).toBeNull()
    expect(() => queue.projectedAssessment('agent', 'agent-1', -1)).toThrow(WakeQueueError)
    expect(() => queue.projectedAssessment('agent', 'agent-1', Number.NaN)).toThrow(WakeQueueError)
  })
})

describe('returned-entry isolation', () => {
  it('hands out copies so a caller cannot mutate the live queue entry', () => {
    const { queue } = makeQueue()
    const { entry } = queue.enqueue({ agentId: 'agent-1', reason: 'manual', taskId: 'task-1' })
    entry.coalescedCount = 999
    entry.detail = 'tampered'
    const peeked = queue.peek('agent-1')[0]!
    expect(peeked.coalescedCount).toBe(0)
    expect(peeked.detail).toBeUndefined()
  })
})

describe('persist failure atomicity', () => {
  it('does not apply a budget in memory when the ledger cannot be saved', async () => {
    const { queue, dir } = makeQueue()
    // Load the (missing) ledger first, then block the ledger path with a
    // directory so the atomic rename in persist() must fail.
    expect(queue.assessment('agent', 'agent-1').state).toBe('unlimited')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(dir, 'spend-budgets.json'), { recursive: true })

    expect(() => queue.setBudget('agent', 'agent-1', 100)).toThrow(WakeQueueError)
    expect(queue.assessment('agent', 'agent-1').limitUsd).toBeNull()
    expect(() => queue.recordSpend('agent', 'agent-1', 5)).toThrow(WakeQueueError)
    expect(queue.assessment('agent', 'agent-1').spentUsd).toBe(0)
  })

  it('lists every configured budget with its current assessment (dashboard view)', () => {
    const { queue } = makeQueue()
    expect(queue.listBudgets()).toEqual([])
    queue.setBudget('agent', 'agent-1', 100)
    queue.setBudget('company', 'company', 200)
    queue.recordSpend('agent', 'agent-1', 85)
    const budgets = queue.listBudgets()
    expect(budgets.map((b) => `${b.scopeKind}:${b.scopeId}`)).toEqual([
      'agent:agent-1',
      'company:company'
    ])
    expect(budgets[0]).toMatchObject({ spentUsd: 85, limitUsd: 100, state: 'warning' })
    expect(budgets[0]?.pct).toBeCloseTo(85)
    expect(budgets[1]).toMatchObject({ spentUsd: 0, limitUsd: 200, state: 'ok' })
  })
})
