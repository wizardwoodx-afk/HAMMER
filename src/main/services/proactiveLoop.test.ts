/**
 * Proactive Loop contract.
 *
 * The engine contract, extended: saturating signal scores,
 * the enforced initiative lifecycle and its budget fence, watch floors /
 * cool-downs / caps, the heartbeat's one-action-per-cycle discipline and
 * quiet streak, the nudge ladder (owner -> manager -> human), restart-safe
 * cadence occurrence ids, the master pause, and state that survives a
 * restart but never silently resets a corrupt file.
 *
 * Every test runs against a fake clock and a temp state file; no profile,
 * no Electron, no network.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_SIGNAL_BARS,
  HeartbeatLoop,
  InitiativeLedger,
  ProactiveLoop,
  ProactiveLoopError,
  ProactiveStateFile,
  SignalCollector,
  WatchLedger,
  budgetSnapshotFromAssessment,
  canTransitionInitiative,
  dedupeSignals,
  defaultCadence,
  emptyProactiveLoopState,
  liveSignal,
  managerFromChain,
  saturate,
  type CadenceDefinition,
  type ClockPort,
  type ProactiveLoopPorts,
  type SignalKind,
  type SubmissionInput,
  type TaskSnapshot,
  type WatchInput
} from './proactiveLoop'
import type { SpendAssessment } from './wakeQueue'

const T0 = '2026-12-16T12:00:00.000Z' // a Wednesday

/* ── Harness ────────────────────────────────────────────────────────────── */

interface TestClock extends ClockPort {
  advance(ms: number): void
}

function makeClock(start = T0): TestClock {
  let at = Date.parse(start)
  return {
    now: () => new Date(at),
    nowIso: () => new Date(at).toISOString(),
    advance: (ms: number) => {
      at += ms
    }
  }
}

const dirs: string[] = []

function freshDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'si-proactive-loop-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

interface Harness {
  loop: ProactiveLoop
  clock: TestClock
  statePath: string
  stateFile: ProactiveStateFile
  submissions: SubmissionInput[]
  notifications: string[]
  ports: ProactiveLoopPorts
  reopen(): ProactiveLoop
}

function makeLoop(
  options: {
    ports?: Partial<ProactiveLoopPorts>
    clock?: TestClock
    cadence?: CadenceDefinition[]
    dailyCapMicros?: number
    statePath?: string
    nudgeRungCooldownMinutes?: number
  } = {}
): Harness {
  const clock = options.clock ?? makeClock()
  const submissions: SubmissionInput[] = []
  const notifications: string[] = []
  const ports: ProactiveLoopPorts = {
    tasks: async () => [],
    goals: async () => [],
    responsibilities: async () => [],
    inbox: async () => [],
    budget: async () => ({ spentMicros: 0, capMicros: 10_000_000 }),
    submit: async (input) => {
      submissions.push(input)
      return { deliveryId: 'dlx_test' }
    },
    notify: (message) => notifications.push(message),
    clock,
    ...options.ports
  }
  const statePath = options.statePath ?? join(freshDir(), 'state.json')
  const stateFile = new ProactiveStateFile(statePath, options.dailyCapMicros)
  const loop = new ProactiveLoop({
    ports,
    stateFile,
    cadence: options.cadence,
    dailyCapMicros: options.dailyCapMicros,
    nudgeRungCooldownMinutes: options.nudgeRungCooldownMinutes
  })
  return {
    loop,
    clock,
    statePath,
    stateFile,
    submissions,
    notifications,
    ports,
    reopen: () =>
      new ProactiveLoop({
        ports,
        stateFile: new ProactiveStateFile(statePath),
        nudgeRungCooldownMinutes: options.nudgeRungCooldownMinutes
      })
  }
}

function task(overrides: Partial<TaskSnapshot> = {}): TaskSnapshot {
  return {
    taskId: 'tsk_1',
    title: 'stuck work',
    status: 'open',
    ownerId: null,
    createdAt: T0,
    updatedAt: T0,
    ...overrides
  }
}

async function createWatch(loop: ProactiveLoop, overrides: Partial<WatchInput> = {}) {
  return loop.watches.create({
    coworkerId: 'cwk_alpha',
    label: 'Aging work',
    signalKinds: ['task_aging'],
    disposition: 'draft_initiative',
    cooldownMinutes: 30,
    maxPerDay: 3,
    severityFloor: 0.5,
    ...overrides
  })
}

/* ── Signal scoring (pure) ─────────────────────────────────────────────── */

describe('signal scoring', () => {
  const clock = makeClock()

  it('saturate is 0 below the floor, 1 at the ceiling, smooth between', () => {
    expect(saturate(1, 2, 7)).toBe(0)
    expect(saturate(7, 2, 7)).toBe(1)
    expect(saturate(100, 2, 7)).toBe(1)
    expect(saturate(4, 2, 7)).toBeGreaterThan(0)
    expect(saturate(4, 2, 7)).toBeLessThan(1)
    // A degenerate bar (floor >= saturation) becomes a step.
    expect(saturate(4, 5, 5)).toBe(0)
    expect(saturate(5, 5, 5)).toBe(1)
  })

  it('a task aging past the floor produces task_aging, saturating at the ceiling', () => {
    const collector = new SignalCollector(DEFAULT_SIGNAL_BARS)
    const signals = collector.fromTasks([task({ createdAt: '2026-12-01T12:00:00Z' })], clock.now)
    expect(signals).toHaveLength(1)
    expect(signals[0]!.kind).toBe('task_aging')
    expect(signals[0]!.severity).toBe(1) // 15 days saturates
  })

  it('a fresh task produces nothing', () => {
    const collector = new SignalCollector()
    expect(
      collector.fromTasks([task({ createdAt: '2026-12-16T11:00:00Z' })], clock.now)
    ).toHaveLength(0)
  })

  it('done and cancelled tasks are ignored', () => {
    const collector = new SignalCollector()
    const old = '2026-12-01T12:00:00Z'
    expect(
      collector.fromTasks(
        [task({ status: 'done', createdAt: old }), task({ taskId: 'tsk_2', status: 'cancelled', createdAt: old })],
        clock.now
      )
    ).toHaveLength(0)
  })

  it('a claimed task gone quiet produces handoff_stalled', () => {
    const collector = new SignalCollector()
    const signals = collector.fromTasks(
      [task({ status: 'claimed', createdAt: '2026-12-16T00:00:00Z', updatedAt: '2026-12-16T00:00:00Z' })],
      clock.now
    )
    expect(signals.some((signal) => signal.kind === 'handoff_stalled')).toBe(true)
  })

  it('a goal at risk scores at least 0.6 and climbs with risk age', () => {
    const collector = new SignalCollector()
    const base = {
      goalId: 'goal_1',
      title: 'Ship the thing',
      level: 'company' as const,
      status: 'at_risk' as const,
      ownerId: null,
      percent: 40
    }
    const fresh = collector.fromGoals([{ ...base, markedAtRiskAt: null }], clock.now)
    const old = collector.fromGoals(
      [{ ...base, markedAtRiskAt: '2026-12-09T12:00:00Z' }],
      clock.now
    )
    expect(fresh).toHaveLength(1)
    expect(fresh[0]!.severity).toBeGreaterThanOrEqual(0.6)
    expect(old[0]!.severity).toBe(1)
    // Active goals raise nothing.
    expect(
      collector.fromGoals([{ ...base, status: 'active', markedAtRiskAt: null }], clock.now)
    ).toHaveLength(0)
  })

  it('a KPI gap scores by absolute gap, saturating at the bar', () => {
    const collector = new SignalCollector()
    const shape = {
      coworkerId: 'cwk_alpha',
      area: 'Support SLA',
      goodIs: 'answered inside 4h',
      metric: 'percentage' as const,
      target: 95,
      current: 20,
      onTrack: false
    }
    expect(collector.fromResponsibilities([{ ...shape, gap: 0.5 }], clock.now)).toHaveLength(0)
    const big = collector.fromResponsibilities([{ ...shape, gap: 60 }], clock.now)
    expect(big).toHaveLength(1)
    expect(big[0]!.severity).toBe(1)
    // A negative gap is a gap too (signed values are absolute-d).
    const behind = collector.fromResponsibilities([{ ...shape, gap: -60 }], clock.now)
    expect(behind[0]!.severity).toBe(1)
    expect(
      collector.fromResponsibilities([{ ...shape, gap: 60, onTrack: true }], clock.now)
    ).toHaveLength(0)
  })

  it('inbox idleness scores from the since time', () => {
    const collector = new SignalCollector()
    const item = {
      coworkerId: 'cwk_alpha',
      kind: 'awaiting_answer' as const,
      subjectId: null
    }
    expect(
      collector.fromInbox([{ ...item, since: '2026-12-16T10:00:00Z' }], clock.now)
    ).toHaveLength(0)
    const idle = collector.fromInbox([{ ...item, since: '2026-12-14T12:00:00Z' }], clock.now)
    expect(idle).toHaveLength(1)
    expect(idle[0]!.severity).toBe(1)
  })

  it('budget pressure starts at 70% and saturates at 95%', () => {
    const collector = new SignalCollector()
    const at = (spentMicros: number): { spentMicros: number; capMicros: number } => ({
      spentMicros,
      capMicros: 10_000_000
    })
    expect(collector.fromBudget(at(5_000_000), clock.now)).toHaveLength(0)
    expect(collector.fromBudget(at(7_500_000), clock.now)).toHaveLength(1)
    expect(collector.fromBudget(at(9_600_000), clock.now)[0]!.severity).toBe(1)
    // No ceiling means no pressure - never a division by zero.
    expect(collector.fromBudget({ spentMicros: 5, capMicros: 0 }, clock.now)).toHaveLength(0)
  })

  it('dedupe keeps the strongest signal per kind + subject + owner', () => {
    const nowIso = T0
    const make = (severity: number, owner: string | null = null) => ({
      kind: 'task_aging' as SignalKind,
      subjectId: 'tsk_1',
      forCoworkerId: owner,
      severity,
      observedAt: nowIso,
      context: null
    })
    const deduped = dedupeSignals([make(0.4), make(0.9), make(0.6), make(0.5, 'cwk_beta')])
    expect(deduped).toHaveLength(2)
    expect(deduped[0]!.severity).toBe(0.9)
  })

  it('liveSignal clamps severity into 0..1', () => {
    expect(
      liveSignal('file_changed', { subjectId: 'a', forCoworkerId: null, severity: 4, context: null }, T0)
        .severity
    ).toBe(1)
    expect(
      liveSignal('channel_mention', { subjectId: 'a', forCoworkerId: null, severity: -1, context: null }, T0)
        .severity
    ).toBe(0)
  })
})

/* ── Initiative lifecycle ──────────────────────────────────────────────── */

describe('initiative lifecycle', () => {
  it('walks the legal path and refuses every illegal jump', () => {
    expect(canTransitionInitiative('candidate', 'triaged')).toBe(true)
    expect(canTransitionInitiative('triaged', 'drafted')).toBe(true)
    expect(canTransitionInitiative('drafted', 'dispatched')).toBe(true)
    expect(canTransitionInitiative('dispatched', 'observed')).toBe(true)
    expect(canTransitionInitiative('observed', 'settled')).toBe(true)
    expect(canTransitionInitiative('parked', 'triaged')).toBe(true)
    expect(canTransitionInitiative('candidate', 'dispatched')).toBe(false)
    expect(canTransitionInitiative('settled', 'triaged')).toBe(false)
    expect(canTransitionInitiative('dismissed', 'triaged')).toBe(false)
    expect(canTransitionInitiative('observed', 'dispatched')).toBe(false)
  })

  it('propose validates its inputs', async () => {
    const { loop } = makeLoop()
    const base = {
      coworkerId: 'cwk_alpha',
      watchId: null,
      signalKinds: ['task_aging' as SignalKind],
      title: 'Chase the aging ticket',
      brief: 'The oldest ticket has been open 12 days; triage it today.',
      requiresApproval: false,
      budgetCapMicros: 100_000
    }
    await expect(loop.initiatives.propose({ ...base, signalKinds: [] })).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
    await expect(loop.initiatives.propose({ ...base, title: '  ' })).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
    await expect(loop.initiatives.propose({ ...base, brief: '' })).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
    await expect(loop.initiatives.propose({ ...base, budgetCapMicros: -1 })).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
  })

  it('gets, lists newest first and filters', async () => {
    const { loop, clock } = makeLoop()
    const first = await loop.initiatives.propose({
      coworkerId: 'cwk_alpha',
      watchId: null,
      signalKinds: ['task_aging'],
      title: 'One',
      brief: 'brief one',
      requiresApproval: false,
      budgetCapMicros: 0
    })
    clock.advance(60_000)
    const second = await loop.initiatives.propose({
      coworkerId: 'cwk_beta',
      watchId: null,
      signalKinds: ['kpi_gap'],
      title: 'Two',
      brief: 'brief two',
      requiresApproval: false,
      budgetCapMicros: 0
    })
    expect((await loop.initiatives.get(first.id)).title).toBe('One')
    await expect(loop.initiatives.get('ini_missing')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    const all = await loop.initiatives.list()
    expect(all).toHaveLength(2)
    expect(all[0]!.id).toBe(second.id) // newest first
    expect(await loop.initiatives.list({ coworkerId: 'cwk_alpha' })).toHaveLength(1)
    expect(await loop.initiatives.list({ status: 'candidate' })).toHaveLength(2)
  })

  it('refuses a transition the table does not allow', async () => {
    const { loop } = makeLoop()
    const initiative = await loop.initiatives.propose({
      coworkerId: 'cwk_alpha',
      watchId: null,
      signalKinds: ['task_aging'],
      title: 'X',
      brief: 'Y',
      requiresApproval: false,
      budgetCapMicros: 0
    })
    await expect(loop.initiatives.transition(initiative.id, 'settled')).rejects.toMatchObject({
      code: 'CONFLICT'
    })
  })

  it('dispatch refuses to cross the daily proactive ceiling', async () => {
    const { loop } = makeLoop()
    const first = await loop.initiatives.propose({
      coworkerId: 'cwk_alpha',
      watchId: null,
      signalKinds: ['task_aging'],
      title: 'Chase the aging ticket',
      brief: 'Triage it today.',
      requiresApproval: false,
      budgetCapMicros: 900_000
    })
    await loop.initiatives.transition(first.id, 'triaged')
    await loop.initiatives.transition(first.id, 'drafted')
    // The first dispatch fits inside the default 5-dollar daily cap...
    await loop.initiatives.dispatch({
      initiativeId: first.id,
      runId: 'run_1',
      estimatedCostMicros: 2_500_000
    })
    expect(await loop.initiatives.budgetHasRoom(2_500_000)).toBe(true)
    expect(await loop.initiatives.budgetHasRoom(2_500_001)).toBe(false)
    // ...but a second one that would cross the ceiling is refused.
    const second = await loop.initiatives.propose({
      coworkerId: 'cwk_alpha',
      watchId: null,
      signalKinds: ['kpi_gap'],
      title: 'Second spendy initiative',
      brief: 'This one would cross the ceiling.',
      requiresApproval: false,
      budgetCapMicros: 900_000
    })
    await loop.initiatives.transition(second.id, 'triaged')
    await loop.initiatives.transition(second.id, 'drafted')
    await expect(
      loop.initiatives.dispatch({
        initiativeId: second.id,
        runId: 'run_2',
        estimatedCostMicros: 4_000_000
      })
    ).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
    // The refusal changed nothing: no run id, no spend booked for it.
    expect((await loop.initiatives.get(second.id)).status).toBe('drafted')
  })

  it('concurrent dispatches cannot both spend past the daily ceiling', async () => {
    /* REGRESSION: dispatch checked the budget against a state read made
       outside the serialized mutation, so two dispatches started together
       both saw the old spend and each booked its estimate over the other. */
    const { loop } = makeLoop()
    const draft = async (title: string) => {
      const initiative = await loop.initiatives.propose({
        coworkerId: 'cwk_alpha',
        watchId: null,
        signalKinds: ['task_aging'],
        title,
        brief: 'Concurrent spend probe.',
        requiresApproval: false,
        budgetCapMicros: 3_000_000
      })
      await loop.initiatives.transition(initiative.id, 'triaged')
      await loop.initiatives.transition(initiative.id, 'drafted')
      return initiative
    }
    const a = await draft('A')
    const b = await draft('B')
    const results = await Promise.allSettled([
      loop.initiatives.dispatch({ initiativeId: a.id, runId: 'run_a', estimatedCostMicros: 3_000_000 }),
      loop.initiatives.dispatch({ initiativeId: b.id, runId: 'run_b', estimatedCostMicros: 3_000_000 })
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'BUDGET_EXCEEDED' }
    })
    // Exactly one estimate is booked: the second dispatch did not overwrite it.
    expect(await loop.initiatives.budgetHasRoom(2_000_000)).toBe(true)
    expect(await loop.initiatives.budgetHasRoom(2_000_001)).toBe(false)
  })

  it('concurrent transitions of one initiative cannot both apply', async () => {
    /* REGRESSION: transition checked the current status from a snapshot read
       before the write, so two concurrent moves both passed the check and the
       later save silently dropped the earlier one. */
    const { loop } = makeLoop()
    const initiative = await loop.initiatives.propose({
      coworkerId: 'cwk_alpha',
      watchId: null,
      signalKinds: ['task_aging'],
      title: 'One move only',
      brief: 'Two callers race.',
      requiresApproval: false,
      budgetCapMicros: 0
    })
    const results = await Promise.allSettled([
      loop.initiatives.transition(initiative.id, 'dismissed'),
      /* Dismiss is terminal, so this second move is legal only from the
         stale snapshot the old implementation checked it against. */
      loop.initiatives.transition(initiative.id, 'triaged')
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'CONFLICT' }
    })
    expect((await loop.initiatives.get(initiative.id)).status).toBe('dismissed')
  })

  it('consequential initiatives cannot dispatch without an approval', async () => {
    const { loop } = makeLoop()
    const initiative = await loop.initiatives.propose({
      coworkerId: 'cwk_alpha',
      watchId: null,
      signalKinds: ['cadence_event'],
      title: 'Change the charter (consequential)',
      brief: 'Amend the escalation ladder.',
      requiresApproval: true,
      budgetCapMicros: 100_000
    })
    await loop.initiatives.transition(initiative.id, 'triaged')
    await loop.initiatives.transition(initiative.id, 'drafted')
    await expect(
      loop.initiatives.dispatch({
        initiativeId: initiative.id,
        runId: 'run_x',
        estimatedCostMicros: 50_000
      })
    ).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' })
    // With an approval id riding along, the same dispatch is allowed.
    await loop.initiatives.transition(initiative.id, 'parked')
    await loop.initiatives.transition(initiative.id, 'triaged')
    await loop.initiatives.transition(initiative.id, 'drafted', { approvalId: 'apv_1' })
    const dispatched = await loop.initiatives.dispatch({
      initiativeId: initiative.id,
      runId: 'run_x',
      estimatedCostMicros: 50_000
    })
    expect(dispatched.status).toBe('dispatched')
    expect(dispatched.runId).toBe('run_x')
  })

  it('pausing refuses dispatch', async () => {
    const { loop } = makeLoop()
    const initiative = await loop.initiatives.propose({
      coworkerId: 'cwk_alpha',
      watchId: null,
      signalKinds: ['task_aging'],
      title: 'X',
      brief: 'Y',
      requiresApproval: false,
      budgetCapMicros: 0
    })
    await loop.initiatives.transition(initiative.id, 'triaged')
    await loop.initiatives.transition(initiative.id, 'drafted')
    await loop.setPaused(true)
    await expect(
      loop.initiatives.dispatch({ initiativeId: initiative.id, runId: 'run_1', estimatedCostMicros: 1 })
    ).rejects.toMatchObject({ code: 'PAUSED' })
  })

  it('settles through observed and refuses a second settlement', async () => {
    const { loop } = makeLoop()
    const initiative = await loop.initiatives.propose({
      coworkerId: 'cwk_alpha',
      watchId: null,
      signalKinds: ['task_aging'],
      title: 'X',
      brief: 'Y',
      requiresApproval: false,
      budgetCapMicros: 0
    })
    await loop.initiatives.transition(initiative.id, 'triaged')
    await loop.initiatives.transition(initiative.id, 'drafted')
    await loop.initiatives.dispatch({ initiativeId: initiative.id, runId: 'run_1', estimatedCostMicros: 0 })
    const settled = await loop.initiatives.settle(initiative.id, 'the ticket moved to review')
    expect(settled.status).toBe('settled')
    expect(settled.outcome).toBe('the ticket moved to review')
    expect(settled.settledAt).not.toBeNull()
    await expect(loop.initiatives.settle(initiative.id, 'again')).rejects.toMatchObject({
      code: 'CONFLICT'
    })
  })

  it('recordSpend books against today only', async () => {
    const clock = makeClock()
    const { loop } = makeLoop({ clock })
    await loop.initiatives.recordSpend(1_000_000)
    let overview = await loop.overview()
    expect(overview.spendTodayMicros).toBe(1_000_000)
    clock.advance(24 * 3_600_000)
    overview = await loop.overview()
    expect(overview.spendTodayMicros).toBe(0)
    await loop.initiatives.recordSpend(200_000)
    expect((await loop.overview()).spendTodayMicros).toBe(200_000)
  })
})

/* ── Watch ledger ──────────────────────────────────────────────────────── */

describe('watch ledger', () => {
  it('validates creation inputs', async () => {
    const { loop } = makeLoop()
    await expect(createWatch(loop, { signalKinds: [] })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(createWatch(loop, { cooldownMinutes: 0 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(createWatch(loop, { cooldownMinutes: 10_081 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(createWatch(loop, { maxPerDay: 0 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(createWatch(loop, { maxPerDay: 51 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(createWatch(loop, { severityFloor: 1.2 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(createWatch(loop, { label: ' ' })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('honors floors, cool-downs and caps with honest reasons', async () => {
    const clock = makeClock()
    const { loop } = makeLoop({ clock })
    const watch = await createWatch(loop, { cooldownMinutes: 60, maxPerDay: 1 })
    expect(watch.enabled).toBe(true)
    const now = clock.nowIso()
    expect((await loop.watches.shouldFire(watch.id, { kind: 'task_aging', severity: 0.9 }, now)).fire).toBe(true)
    await loop.watches.recordFire(watch.id, now)
    // Cool-down: same minute, refused.
    const cooling = await loop.watches.shouldFire(watch.id, { kind: 'task_aging', severity: 0.9 }, now)
    expect(cooling).toEqual({ fire: false, reason: 'cooling_down' })
    // Below the floor: refused with the honest reason.
    const floor = await loop.watches.shouldFire(
      watch.id,
      { kind: 'task_aging', severity: 0.2 },
      clock.nowIso()
    )
    expect(floor).toEqual({ fire: false, reason: 'below_floor' })
    // Wrong kind.
    const kind = await loop.watches.shouldFire(watch.id, { kind: 'kpi_gap', severity: 0.9 }, clock.nowIso())
    expect(kind).toEqual({ fire: false, reason: 'kind_mismatch' })
    // Past the cool-down, the daily cap is now the wall.
    clock.advance(2 * 3_600_000)
    const cap = await loop.watches.shouldFire(watch.id, { kind: 'task_aging', severity: 0.9 }, clock.nowIso())
    expect(cap).toEqual({ fire: false, reason: 'daily_cap' })
    // A new day resets the cap.
    clock.advance(24 * 3_600_000)
    expect((await loop.watches.shouldFire(watch.id, { kind: 'task_aging', severity: 0.9 }, clock.nowIso())).fire).toBe(true)
  })

  it('lists by owner, toggles enabled, and caps firing history at 50', async () => {
    const clock = makeClock()
    const { loop } = makeLoop({ clock })
    const watch = await createWatch(loop)
    await createWatch(loop, { coworkerId: 'cwk_beta' })
    expect(await loop.watches.list()).toHaveLength(2)
    expect(await loop.watches.list('cwk_alpha')).toHaveLength(1)
    expect((await loop.watches.setEnabled(watch.id, false)).enabled).toBe(false)
    for (let i = 0; i < 55; i++) {
      clock.advance(60_000)
      await loop.watches.recordFire(watch.id, clock.nowIso())
    }
    const stored = (await loop.watches.list('cwk_alpha'))[0]!
    expect(stored.firedAt).toHaveLength(50)
    // Newest first.
    expect(stored.firedAt[0]).toBe(clock.nowIso())
  })
})

/* ── Heartbeat ─────────────────────────────────────────────────────────── */

describe('heartbeat', () => {
  it('ends quiet on a calm company and grows the quiet streak', async () => {
    const { loop, stateFile } = makeLoop()
    const first = await loop.beatOnce('cwk_alpha')
    expect(first.decision).toBe('quiet')
    expect(first.quiet).toBe(true)
    expect(first.initiativeId).toBeNull()
    await loop.beatOnce('cwk_alpha')
    const state = await stateFile.read()
    expect(state.heartbeats.cwk_alpha).toMatchObject({ cycle: 2, quietStreak: 2 })
  })

  it('proposes exactly one initiative when a watched signal crosses the bar', async () => {
    const aged = new Date(Date.parse(T0) - 30 * 86_400_000).toISOString()
    const { loop } = makeLoop({
      ports: {
        tasks: async () => [
          task({ taskId: 'tsk_a', createdAt: aged, updatedAt: aged }),
          task({ taskId: 'tsk_b', title: 'another ancient one', createdAt: aged, updatedAt: aged })
        ]
      }
    })
    const watch = await createWatch(loop, { maxPerDay: 5 })
    const brief = await loop.beatOnce('cwk_alpha')
    expect(brief.decision).toBe('candidate')
    expect(brief.initiativeId).not.toBeNull()
    expect(brief.quiet).toBe(false)
    // One action per cycle, even with two strong signals.
    const initiatives = await loop.initiatives.list()
    expect(initiatives).toHaveLength(1)
    expect(initiatives[0]!.watchId).toBe(watch.id)
    expect(initiatives[0]!.title).toContain('task aging')
    // The watch stamped its firing.
    expect((await loop.watches.list('cwk_alpha'))[0]!.firedAt).toHaveLength(1)
  })

  it('a message_owner watch submits instead of minting an initiative', async () => {
    const aged = new Date(Date.parse(T0) - 30 * 86_400_000).toISOString()
    const { loop, submissions } = makeLoop({
      ports: { tasks: async () => [task({ createdAt: aged, updatedAt: aged })] }
    })
    const watch = await createWatch(loop, { disposition: 'message_owner' })
    const brief = await loop.beatOnce('cwk_alpha')
    expect(brief.decision).toBe('candidate')
    expect(brief.initiativeId).toBeNull()
    expect(submissions).toHaveLength(1)
    expect(submissions[0]!.refId).toBe(watch.id)
    expect(submissions[0]!.lane).toBe('main')
    expect(submissions[0]!.prompt).toContain('Aging work')
    expect(await loop.initiatives.list()).toHaveLength(0)
  })

  it('a surface_only watch records the brief without disturbing anyone', async () => {
    const aged = new Date(Date.parse(T0) - 30 * 86_400_000).toISOString()
    const { loop, submissions } = makeLoop({
      ports: { tasks: async () => [task({ createdAt: aged, updatedAt: aged })] }
    })
    await createWatch(loop, { disposition: 'surface_only' })
    const brief = await loop.beatOnce('cwk_alpha')
    expect(brief.decision).toBe('surface_only')
    expect(brief.quiet).toBe(false)
    expect(submissions).toHaveLength(0)
    expect(await loop.initiatives.list()).toHaveLength(0)
  })

  it('scopes signals to their owner (null owner means everyone)', async () => {
    const aged = new Date(Date.parse(T0) - 30 * 86_400_000).toISOString()
    const { loop } = makeLoop({
      ports: {
        tasks: async () => [
          task({ taskId: 'tsk_a', ownerId: 'cwk_beta', createdAt: aged, updatedAt: aged })
        ]
      }
    })
    await createWatch(loop, { maxPerDay: 5 })
    expect((await loop.beatOnce('cwk_alpha')).decision).toBe('quiet')
  })

  it('the master pause freezes the heartbeat without touching its counters', async () => {
    const { loop, stateFile } = makeLoop()
    await loop.setPaused(true)
    const brief = await loop.beatOnce('cwk_alpha')
    expect(brief.quiet).toBe(true)
    expect(brief.decision).toBe('quiet')
    const state = await stateFile.read()
    expect(state.heartbeats.cwk_alpha).toBeUndefined()
    expect(state.paused).toBe(true)
    await loop.setPaused(false)
    expect((await loop.beatOnce('cwk_alpha')).quiet).toBe(true)
    expect((await stateFile.read()).heartbeats.cwk_alpha?.cycle).toBe(1)
  })
})

/* ── Nudge ladder ──────────────────────────────────────────────────────── */

describe('nudge ladder', () => {
  it('validates opening and refuses double resolution', async () => {
    const { loop } = makeLoop()
    await expect(
      loop.nudges.open({ ownerId: 'cwk_alpha', owedTo: null, what: ' ', subjectId: null, dueAt: T0 })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      loop.nudges.open({ ownerId: '', owedTo: null, what: 'x', subjectId: null, dueAt: T0 })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      loop.nudges.open({ ownerId: 'cwk_alpha', owedTo: null, what: 'x', subjectId: null, dueAt: 'soon' })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const nudge = await loop.nudges.open({
      ownerId: 'cwk_alpha',
      owedTo: null,
      what: 'the acceptance memo',
      subjectId: 'tsk_1',
      dueAt: T0
    })
    expect(nudge.rung).toBe(0)
    await loop.nudges.resolve(nudge.id, 'delivered')
    await expect(loop.nudges.resolve(nudge.id, 'delivered')).rejects.toMatchObject({
      code: 'CONFLICT'
    })
    expect(await loop.nudges.openList()).toHaveLength(0)
  })

  it('escalates by lateness: rung 1 under 4h, rung 2 under 48h, rung 3 beyond', async () => {
    const clock = makeClock()
    const { loop } = makeLoop({ clock })
    const open = (hoursLate: number, what: string) =>
      loop.nudges.open({
        ownerId: 'cwk_alpha',
        owedTo: null,
        what,
        subjectId: null,
        dueAt: new Date(Date.parse(T0) - hoursLate * 3_600_000).toISOString()
      })
    await open(3, 'three hours')
    await open(5, 'five hours')
    await open(49, 'two days')
    const due = await loop.nudges.escalateDue(clock.nowIso())
    expect(due.map((entry) => [entry.nudge.what, entry.toRung])).toEqual([
      ['three hours', 1],
      ['five hours', 2],
      ['two days', 3]
    ])
    // Not late at all: nothing.
    await loop.nudges.open({ ownerId: 'cwk_alpha', owedTo: null, what: 'future', subjectId: null, dueAt: '2026-12-17T00:00:00Z' })
    expect(await loop.nudges.escalateDue(clock.nowIso())).toHaveLength(3)
  })

  it('advances one rung at a time, and the cool-down holds the next', async () => {
    const clock = makeClock()
    const { loop } = makeLoop({ clock, nudgeRungCooldownMinutes: 240 })
    const nudge = await loop.nudges.open({
      ownerId: 'cwk_alpha',
      owedTo: null,
      what: 'two days late',
      subjectId: null,
      dueAt: new Date(Date.parse(T0) - 49 * 3_600_000).toISOString()
    })
    await loop.nudges.confirmEscalation(nudge.id, 1)
    // Idempotent: a concurrent sweep that already stamped this rung gets the
    // current record back instead of aborting the pass with a CONFLICT.
    await expect(loop.nudges.confirmEscalation(nudge.id, 1)).resolves.toMatchObject({
      id: nudge.id,
      rung: 1
    })
    // Target rung 3 is due by lateness, but the cool-down since rung 1 holds.
    expect(await loop.nudges.escalateDue(clock.nowIso())).toHaveLength(0)
    clock.advance(5 * 3_600_000)
    expect((await loop.nudges.escalateDue(clock.nowIso()))[0]!.toRung).toBe(3)
  })

  it('the sweep delivers rung 1 to the owner and advances the record', async () => {
    const clock = makeClock()
    const { loop, submissions } = makeLoop({ clock })
    await loop.nudges.open({
      ownerId: 'cwk_owner',
      owedTo: null,
      what: 'the acceptance memo',
      subjectId: 'tsk_1',
      dueAt: new Date(Date.parse(T0) - 3 * 3_600_000).toISOString()
    })
    const due = await loop.escalateNudges()
    expect(due).toHaveLength(1)
    expect(submissions[0]!.coworkerId).toBe('cwk_owner')
    expect(submissions[0]!.prompt).toContain('rung 1')
    expect((await loop.nudges.openList())[0]!.rung).toBe(1)
    // Immediately re-running does not double-escalate (cool-down holds).
    expect(await loop.nudges.escalateDue(clock.nowIso())).toHaveLength(0)
  })

  it('rung 2 goes to the manager and rung 3 reaches the human', async () => {
    const clock = makeClock()
    const { loop, submissions, notifications } = makeLoop({ clock })
    loop.setManagerResolver((coworkerId) => (coworkerId === 'cwk_owner' ? 'cwk_manager' : null))
    await loop.nudges.open({
      ownerId: 'cwk_owner',
      owedTo: null,
      what: 'manager-bound',
      subjectId: null,
      dueAt: new Date(Date.parse(T0) - 5 * 3_600_000).toISOString()
    })
    await loop.nudges.open({
      ownerId: 'cwk_owner',
      owedTo: null,
      what: 'human-bound',
      subjectId: null,
      dueAt: new Date(Date.parse(T0) - 49 * 3_600_000).toISOString()
    })
    await loop.escalateNudges()
    const toManager = submissions.find((entry) => entry.prompt.includes('manager-bound'))
    const toHuman = submissions.find((entry) => entry.prompt.includes('human-bound'))
    expect(toManager?.coworkerId).toBe('cwk_manager')
    expect(toHuman?.prompt).toContain('human-attention')
    expect(notifications).toHaveLength(1)
    expect(notifications[0]).toContain('human-bound')
  })

  it('the master pause freezes the sweep', async () => {
    const clock = makeClock()
    const { loop, submissions } = makeLoop({ clock })
    await loop.nudges.open({
      ownerId: 'cwk_owner',
      owedTo: null,
      what: 'late',
      subjectId: null,
      dueAt: new Date(Date.parse(T0) - 3 * 3_600_000).toISOString()
    })
    await loop.setPaused(true)
    expect(await loop.escalateNudges()).toEqual([])
    expect(submissions).toHaveLength(0)
  })

  it('overlapping sweeps share one pass and deliver a nudge once', async () => {
    const clock = makeClock()
    const delivered: SubmissionInput[] = []
    let release: (() => void) | null = null
    const { loop } = makeLoop({
      clock,
      ports: {
        submit: async (input) => {
          delivered.push(input)
          await new Promise<void>((resolve) => {
            release = resolve
          })
          return { deliveryId: 'dlx_slow' }
        }
      }
    })
    await loop.nudges.open({
      ownerId: 'cwk_owner',
      owedTo: null,
      what: 'slow delivery',
      subjectId: null,
      dueAt: new Date(Date.parse(T0) - 3 * 3_600_000).toISOString()
    })
    const first = loop.escalateNudges()
    const second = loop.escalateNudges()
    for (let i = 0; i < 200 && release === null; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    release!()
    await Promise.all([first, second])
    expect(delivered).toHaveLength(1)
    expect((await loop.nudges.openList())[0]!.rung).toBe(1)
  })

  it('a nudge resolved mid-sweep is skipped instead of aborting the rest', async () => {
    const clock = makeClock()
    const delivered: SubmissionInput[] = []
    const harness = makeLoop({
      clock,
      ports: {
        submit: async (input) => {
          delivered.push(input)
          if (delivered.length === 1) {
            // Resolve the nudge being delivered, under the sweep's feet.
            const open = await harness.loop.nudges.openList()
            await harness.loop.nudges.resolve(open[0]!.id, 'delivered')
          }
          return { deliveryId: 'dlx' }
        }
      }
    })
    const late = new Date(Date.parse(T0) - 3 * 3_600_000).toISOString()
    await harness.loop.nudges.open({ ownerId: 'cwk_a', owedTo: null, what: 'first', subjectId: null, dueAt: late })
    await harness.loop.nudges.open({ ownerId: 'cwk_b', owedTo: null, what: 'second', subjectId: null, dueAt: late })
    const deliveredEscalations = await harness.loop.escalateNudges()
    // The first confirm hit a resolved nudge (CONFLICT) and was skipped; the
    // second nudge was still delivered.
    expect(delivered).toHaveLength(2)
    expect(deliveredEscalations).toHaveLength(1)
    expect(deliveredEscalations[0]!.nudge.what).toBe('second')
  })

  it('prunes resolved nudges past the retention window on the next nudge write', async () => {
    const clock = makeClock()
    const harness = makeLoop({ clock })
    const old = await harness.loop.nudges.open({
      ownerId: 'cwk_owner',
      owedTo: null,
      what: 'old history',
      subjectId: null,
      dueAt: T0
    })
    await harness.loop.nudges.resolve(old.id, 'delivered')
    clock.advance(31 * 86_400_000)
    await harness.loop.nudges.open({
      ownerId: 'cwk_owner',
      owedTo: null,
      what: 'fresh',
      subjectId: null,
      dueAt: T0
    })
    const state = await harness.stateFile.read()
    expect(state.nudges.some((nudge) => nudge.id === old.id)).toBe(false)
    expect(state.nudges).toHaveLength(1)
  })
})

/* ── Cadence ───────────────────────────────────────────────────────────── */

function cadence(overrides: Partial<CadenceDefinition> = {}): CadenceDefinition {
  return {
    kind: 'daily_standup',
    on: 'daily',
    hourUtc: 0,
    chairId: 'cwk_chair',
    attendeeIds: [],
    agenda: ['One signal per attendee.'],
    skipAfterHours: 48,
    ...overrides
  }
}

describe('cadence', () => {
  it('defaultCadence produces the full operating rhythm', () => {
    const definitions = defaultCadence({
      ceoId: 'cwk_ceo',
      cooId: 'cwk_coo',
      cfoId: 'cwk_cfo',
      ctoId: 'cwk_cto',
      engineeringIds: [],
      revenueIds: []
    })
    expect(definitions).toHaveLength(8)
    expect(new Set(definitions.map((entry) => entry.kind)).size).toBe(8)
    expect(definitions.every((entry) => entry.agenda.length > 0)).toBe(true)
    expect(definitions.map((entry) => entry.kind)).toContain('monthly_board_pack')
    expect(definitions.map((entry) => entry.kind)).toContain('quarterly_security_review')
  })

  it('occurrence ids are stable kind#scheduledFor strings', async () => {
    const clock = makeClock('2026-12-21T12:00:00.000Z') // a Monday
    const harness = makeLoop({ clock, cadence: [cadence({ on: 'weekly' })] })
    const fired = await harness.loop.cadencePass()
    expect(fired).toEqual(['daily_standup#2026-12-21T00:00:00.000Z'])
    expect(harness.submissions[0]!.refId).toBe(fired[0])
    // The same occurrence computed again is filtered by the recorded id.
    expect(await harness.loop.cadencePass()).toEqual([])
  })

  it('fires a due occurrence exactly once, restart-safe', async () => {
    const clock = makeClock()
    const harness = makeLoop({ clock, cadence: [cadence()] })
    const first = await harness.loop.cadencePass()
    expect(first).toHaveLength(1)
    expect(first[0]).toBe(`daily_standup#2026-12-16T00:00:00.000Z`)
    expect(harness.submissions[0]!.lane).toBe('routine')
    expect(harness.submissions[0]!.refId).toBe(first[0])
    // Same engine: nothing left.
    expect(await harness.loop.cadencePass()).toHaveLength(0)
    // Fresh engine over the same state file (the restart): nothing re-fires.
    expect(await harness.reopen().cadencePass()).toHaveLength(0)
    expect(harness.submissions).toHaveLength(1)
  })

  it('skips an occurrence older than its skip window', async () => {
    const clock = makeClock()
    const harness = makeLoop({ clock, cadence: [cadence({ skipAfterHours: 2 })] })
    // 12:00 local UTC, occurrence at 00:00 -> 12h late > 2h.
    expect(await harness.loop.cadencePass()).toHaveLength(0)
    expect(harness.submissions).toHaveLength(0)
  })

  it('weekly occurrences land only on Mondays', async () => {
    const clock = makeClock()
    const harness = makeLoop({
      clock,
      cadence: [cadence({ on: 'weekly', skipAfterHours: 24 * 14 })]
    })
    const fired = await harness.loop.cadencePass()
    // Wednesday 2026-12-16: the horizon's Mondays are 12-21 and 12-28, both
    // in the future, so nothing is due yet.
    expect(fired).toHaveLength(0)
  })

  it('the master pause freezes the cadence', async () => {
    const clock = makeClock()
    const harness = makeLoop({ clock, cadence: [cadence()] })
    await harness.loop.setPaused(true)
    expect(await harness.loop.cadencePass()).toHaveLength(0)
    expect(harness.submissions).toHaveLength(0)
    await harness.loop.setPaused(false)
    expect(await harness.loop.cadencePass()).toHaveLength(1)
  })

  it('the day budget is a hard stop', async () => {
    const clock = makeClock()
    const harness = makeLoop({ clock, cadence: [cadence()], dailyCapMicros: 100 })
    await harness.loop.initiatives.recordSpend(100)
    expect(await harness.loop.cadencePass()).toHaveLength(0)
    expect(harness.submissions).toHaveLength(0)
  })

  it('overlapping passes share one in-flight pass and fire an occurrence once', async () => {
    const clock = makeClock()
    const delivered: SubmissionInput[] = []
    let release: (() => void) | null = null
    const harness = makeLoop({
      clock,
      cadence: [cadence()],
      ports: {
        submit: async (input) => {
          delivered.push(input)
          await new Promise<void>((resolve) => {
            release = resolve
          })
          return { deliveryId: 'dlx_slow' }
        }
      }
    })
    const first = harness.loop.cadencePass()
    const second = harness.loop.cadencePass()
    // Let the first pass reach the submit gate, then join it from a third call.
    for (let i = 0; i < 200 && release === null; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    const third = harness.loop.cadencePass()
    release!()
    const [a, b, c] = await Promise.all([first, second, third])
    expect(delivered).toHaveLength(1)
    expect(a).toEqual(['daily_standup#2026-12-16T00:00:00.000Z'])
    expect(b).toEqual(a)
    expect(c).toEqual(a)
    // The reservation is recorded, so the next pass has nothing left.
    expect(await harness.loop.cadencePass()).toEqual([])
    expect(delivered).toHaveLength(1)
  })
})

/* ── Persistence ───────────────────────────────────────────────────────── */

describe('persistence', () => {
  it('survives a restart: watches and heartbeats come back from disk', async () => {
    const { loop, reopen } = makeLoop()
    await createWatch(loop, { label: 'Durable watch' })
    await loop.beatOnce('cwk_alpha')
    const second = reopen()
    expect((await second.watches.list())[0]!.label).toBe('Durable watch')
    expect((await second.overview()).watchedCoworkers).toBe(1)
  })

  it('seeds a missing file with the configured daily cap', async () => {
    const { stateFile } = makeLoop({ dailyCapMicros: 7_500_000 })
    const state = await stateFile.read()
    expect(state.dailyCapMicros).toBe(7_500_000)
    expect(state.paused).toBe(false)
  })

  it('refuses a corrupt file and leaves it byte-for-byte unchanged', async () => {
    const path = join(freshDir(), 'state.json')
    const corrupt = '{ this is not json'
    writeFileSync(path, corrupt)
    const store = new ProactiveStateFile(path)
    await expect(store.read()).rejects.toMatchObject({ code: 'STORAGE_CORRUPT' })
    expect(readFileSync(path, 'utf8')).toBe(corrupt)
  })

  it('refuses a document from a newer version', async () => {
    const path = join(freshDir(), 'state.json')
    writeFileSync(path, JSON.stringify({ version: 2 }))
    await expect(new ProactiveStateFile(path).read()).rejects.toMatchObject({
      code: 'STORAGE_CORRUPT'
    })
  })

  it('tolerates unknown extra fields on load', async () => {
    const path = join(freshDir(), 'state.json')
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        watches: [],
        initiatives: [],
        nudges: [],
        heartbeats: {},
        paused: false,
        spendDayKey: '',
        spendDayMicros: 0,
        dailyCapMicros: 5_000_000,
        firedOccurrences: [],
        futureField: { anything: true }
      })
    )
    expect((await new ProactiveStateFile(path).read()).dailyCapMicros).toBe(5_000_000)
  })

  it('errors are typed', () => {
    const error = new ProactiveLoopError('CONFLICT', 'nope')
    expect(error).toBeInstanceOf(Error)
    expect(error.code).toBe('CONFLICT')
    expect(error.name).toBe('ProactiveLoopError')
  })
})

/* ── Adapters ──────────────────────────────────────────────────────────── */

describe('adapters to the services this app owns', () => {
  it('managerFromChain reads the second chain entry', async () => {
    const resolver = managerFromChain(async (id) =>
      id === 'cwk_a' ? [{ id: 'cwk_a' }, { id: 'cwk_mgr' }] : [{ id }]
    )
    expect(await resolver('cwk_a')).toBe('cwk_mgr')
    expect(await resolver('cwk_lonely')).toBeNull()
  })

  it('budgetSnapshotFromAssessment converts dollars to micros', () => {
    const assessment = {
      scopeKind: 'company',
      scopeId: 'org',
      spentUsd: 1.5,
      estimatedUsd: 0,
      unpricedCount: 0,
      limitUsd: 3,
      pct: 50,
      state: 'ok'
    } satisfies SpendAssessment
    expect(budgetSnapshotFromAssessment(assessment)).toEqual({
      spentMicros: 1_500_000,
      capMicros: 3_000_000
    })
    expect(
      budgetSnapshotFromAssessment({ ...assessment, limitUsd: null })
    ).toEqual({ spentMicros: 1_500_000, capMicros: 0 })
  })
})

describe('HeartbeatLoop scheduling', () => {
  /* REGRESSION: the scheduled cycle used to be `void this.cycle().finally(...)`.
     A rejecting cycle (a collector port down, a corrupt state file) became an
     unhandled rejection in the main process, which can take the app down. */
  it('logs a failed cycle and keeps scheduling instead of rejecting unhandled', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const clock = makeClock()
      const stateFile = new ProactiveStateFile(join(freshDir(), 'state.json'))
      // Prime the cache so the cycle does no real I/O under fake timers.
      await stateFile.read()
      const ports: ProactiveLoopPorts = {
        tasks: async () => {
          throw new Error('collector exploded')
        },
        goals: async () => [],
        responsibilities: async () => [],
        inbox: async () => [],
        budget: async () => ({ spentMicros: 0, capMicros: 0 }),
        submit: async () => ({ deliveryId: 'dlx_test' }),
        clock
      }
      const loop = new HeartbeatLoop({
        coworkerId: 'cwk_1',
        stateFile,
        watches: new WatchLedger(stateFile, undefined, clock),
        initiatives: new InitiativeLedger(stateFile, undefined, clock),
        ports,
        options: { periodMs: 10_000, jitter: 0 }
      })

      loop.start()
      await vi.advanceTimersByTimeAsync(10_001)

      expect(warn).toHaveBeenCalledWith(
        '[proactiveLoop] heartbeat cycle failed:',
        expect.objectContaining({ message: 'collector exploded' })
      )
      // The failed beat did not stop the loop: the next one is scheduled.
      expect(loop.isRunning).toBe(true)
      loop.stop()
    } finally {
      warn.mockRestore()
      vi.useRealTimers()
    }
  })

  /* REGRESSION: stop() only cleared the timer. A cycle already in flight then
     hit its finally and re-armed the timer, so "stop" kept beating. */
  it('a stop during an in-flight cycle is not undone by that cycle re-arming', async () => {
    vi.useFakeTimers()
    try {
      const clock = makeClock()
      /* In-memory state: the test is about scheduling, not persistence. */
      let state = emptyProactiveLoopState(0)
      const stateFile = {
        read: async () => structuredClone(state),
        mutate: async (change: (current: typeof state) => typeof state) => {
          state = change(structuredClone(state))
          return structuredClone(state)
        }
      } as unknown as ProactiveStateFile
      let release!: () => void
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      const ports: ProactiveLoopPorts = {
        tasks: async () => {
          await held
          return []
        },
        goals: async () => [],
        responsibilities: async () => [],
        inbox: async () => [],
        budget: async () => ({ spentMicros: 0, capMicros: 0 }),
        submit: async () => ({ deliveryId: 'dlx_test' }),
        clock
      }
      const loop = new HeartbeatLoop({
        coworkerId: 'cwk_1',
        stateFile,
        watches: new WatchLedger(stateFile, undefined, clock),
        initiatives: new InitiativeLedger(stateFile, undefined, clock),
        ports,
        options: { periodMs: 10_000, jitter: 0 }
      })

      loop.start()
      await vi.advanceTimersByTimeAsync(10_001) // the cycle starts and blocks on the port
      loop.stop()
      release()
      await vi.advanceTimersByTimeAsync(10_001)

      expect(loop.isRunning).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
