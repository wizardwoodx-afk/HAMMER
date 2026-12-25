import { describe, it, expect } from 'vitest'

import {
  DriveEngine,
  DRIVE_VERSION,
  DRIVE_CRITERIA_KINDS,
  DRIVE_TACTICS,
  DRIVE_GOAL_PACKS,
  DRIVE_LOOP_POLICIES,
  DRIVE_CHECKPOINT_POLICIES,
  DRIVE_REPORT_SHAPES,
  DRIVE_SLASH_COMMANDS,
  DRIVE_SESSION_POLICIES,
  kindById,
  tacticById,
  packById,
  packsForClass,
  parseSlashInput,
  narrate,
  narrationCadence,
} from '@co-think/drive'

import {
  buildCriterion,
  parseCriterionString,
  formatCriterionString,
  criterionId,
  criteriaProgress,
} from '../src/criteria/criterion-build'
import { openGoal } from '../src/session/open-goal'
import { planSteps } from '../src/session/plan-goal'
import { activateStep, completeStep, failStep } from '../src/session/step-machine'
import { canTransition, transition, isTerminal, TERMINAL_STATUSES } from '../src/session/status-machine'
import { verifyCriteria, receiptFor, receiptCounts } from '../src/loop/verification-gate'
import { tickSession } from '../src/loop/tick-pipeline'
import { safetyGate, safetyGateHaltLine } from '../src/loop/safety-gate'
import { escalationLadder, escalationLadderIds, pickTactic } from '../src/tactics/tactic-ladder'
import { buildCheckpoint, resumeCardFor, lintCheckpoint } from '../src/checkpoints/checkpoint-build'
import { createCheckpointStore } from '../src/checkpoints/checkpoint-store'
import { recoverFromCrash } from '../src/checkpoints/crash-recovery'
import { checkpointBuildExample, checkpointBuildEdgeCases } from '../src/checkpoints/checkpoint-build'
import type { CriterionContext, DriveSession } from '../src/types'

const NOW = 1_800_000_000_000

function ctx(partial: Partial<CriterionContext> = {}): CriterionContext {
  return { fs: {}, now: NOW, ...partial }
}

function runningSession(criteria: ReturnType<typeof buildCriterion>[] = []): DriveSession {
  const opened = openGoal({ goal: 'ship the weekly report with checks', scope: 'the report folder only', at: NOW })
  const planned = planSteps(opened, [
    { title: 'collect the inputs', why: 'the report summarizes what exists' },
    { title: 'write the sections', why: 'structure before polish' },
  ])
  const active = activateStep(planned, planned.steps[0]!.id, NOW)
  return { ...active, criteria, status: 'running' }
}

describe('public surface and registries', () => {
  it('exposes the facade and every family registry with unique ids', () => {
    expect(DRIVE_VERSION).toBe('9.0.0')
    expect(DRIVE_CRITERIA_KINDS).toHaveLength(8)
    expect(DRIVE_TACTICS).toHaveLength(8)
    expect(DRIVE_SESSION_POLICIES).toHaveLength(1)
    expect(DRIVE_LOOP_POLICIES).toHaveLength(1)
    expect(DRIVE_CHECKPOINT_POLICIES).toHaveLength(1)
    expect(DRIVE_REPORT_SHAPES).toHaveLength(6)
    expect(DRIVE_SLASH_COMMANDS).toHaveLength(4)
    expect(new Set(DRIVE_GOAL_PACKS.map((p) => p.id)).size).toBe(DRIVE_GOAL_PACKS.length)
    expect(kindById('file-exists')?.id).toBe('file-exists')
    expect(tacticById('retry')?.id).toBe('retry')
    expect(packById(DRIVE_GOAL_PACKS[0]!.id)).toBeDefined()
    expect(packsForClass(DRIVE_GOAL_PACKS[0]!.goalClass).length).toBeGreaterThan(0)
  })
})

describe('session lifecycle', () => {
  it('opens deterministically, plans stable step ids, and moves through steps', () => {
    const a = openGoal({ goal: 'do the work', scope: 'only the work', at: NOW })
    const b = openGoal({ goal: 'do the work', scope: 'only the work', at: NOW })
    expect(a).toEqual(b)
    expect(a.status).toBe('opened')
    expect(a.steps).toHaveLength(0)

    const planned = planSteps(a, [{ title: 'first', why: 'because' }, { title: 'second', why: 'then' }])
    expect(planned.status).toBe('planning')
    expect(planned.steps.map((s) => s.id)).toEqual([
      `${a.id}-step-01`,
      `${a.id}-step-02`,
    ])

    const active = activateStep(planned, planned.steps[0]!.id, NOW + 1)
    expect(active.status).toBe('running')
    expect(active.activeStepId).toBe(planned.steps[0]!.id)

    const failed = failStep(active, planned.steps[0]!.id, 'tool was missing', NOW + 2)
    expect(failed.steps[0]!.status).toBe('failed')
    expect(failed.steps[0]!.attempts).toBe(1)
    expect(failed.steps[0]!.receipt).toBe('tool was missing')

    const retried = activateStep(failed, planned.steps[0]!.id, NOW + 3)
    expect(retried.steps[0]!.status).toBe('active')
    const done = completeStep(retried, planned.steps[0]!.id, ' second pass worked ', NOW + 4)
    expect(done.steps[0]!.status).toBe('done')
    expect(done.steps[0]!.receipt).toBe('second pass worked')
  })

  it('guards illegal status moves and closes only at terminals', () => {
    expect(canTransition('opened', 'planning')).toBe(true)
    expect(canTransition('running', 'done')).toBe(true)
    expect(canTransition('done', 'running')).toBe(false)
    expect(TERMINAL_STATUSES.every(isTerminal)).toBe(true)

    const session = runningSession()
    const closed = { ...session, status: 'done' as const }
    const illegal = transition(closed, 'running', NOW + 1)
    expect(illegal).toBe(closed)

    const halted = transition(session, 'halted-safety', NOW + 5, '  scope escape  ')
    expect(halted.status).toBe('halted-safety')
    expect(halted.closedAt).toBe(NOW + 5)
    expect(halted.activeStepId).toBeNull()
    expect(halted.haltReason).toBe('scope escape')
  })
})

describe('criteria', () => {
  it('parses and round-trips criterion strings and fails closed on bad input', () => {
    const line = 'command-succeeds :: the suite is green :: command="npm test"; exitCode="0"'
    const parsed = parseCriterionString(line)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.kind).toBe('command-succeeds')
    expect(parsed.params.command).toBe('npm test')
    const built = buildCriterion(parsed.kind, parsed.description, parsed.params, { seq: 2 })
    expect(built.id).toBe('c-command-succeeds-2')
    expect(formatCriterionString(built)).toBe(line)
    expect(parseCriterionString('nonsense')).toMatchObject({ ok: false })

    const rejected = buildCriterion('file-exists', 'a file exists', { bogus: 'x' })
    const result = rejected.verify(ctx())
    expect(result.satisfied).toBe(false)
    expect(result.detail).toContain('missing required param')
    expect(result.detail).toContain('unknown param')
    expect(criterionId('custom-check', -3)).toBe('c-custom-check-1')
  })

  it('verifies file criteria against the injected filesystem only', () => {
    const fs = {
      'reports/summary.md': {
        path: 'reports/summary.md', kind: 'file' as const, content: 'Week 42: all sections done.',
        mode: 'plain' as const, updatedAt: NOW - 1000,
      },
      'exports': { path: 'exports', kind: 'dir' as const, mode: 'plain' as const, updatedAt: NOW },
    }
    const exists = buildCriterion('file-exists', 'summary written', { path: 'reports/summary.md', type: 'file' })
    expect(exists.verify(ctx({ fs })).satisfied).toBe(true)
    expect(exists.verify(ctx()).satisfied).toBe(false)

    const contains = buildCriterion('file-contains', 'week named', { path: 'reports/summary.md', text: 'Week 42' })
    expect(contains.verify(ctx({ fs })).satisfied).toBe(true)
    expect(buildCriterion('file-contains', 'missing phrase', { path: 'reports/summary.md', text: 'Week 99' }).verify(ctx({ fs })).satisfied).toBe(false)

    const matches = buildCriterion('text-matches', 'week appears', { text: 'Week 42', source: 'file', path: 'reports/summary.md', casefold: 'false' })
    expect(matches.verify(ctx({ fs })).satisfied).toBe(true)

    const wrongType = buildCriterion('file-exists', 'expect file', { path: 'exports', type: 'file' })
    expect(wrongType.verify(ctx({ fs })).satisfied).toBe(false)
  })

  it('verifies command, output, url and count criteria against injected evidence', () => {
    const lastCommand = { command: 'npm test', exitCode: 0, out: ['Build complete for target web', 'All checks reported.'] }
    expect(buildCriterion('command-succeeds', 'tests clean', { command: 'npm test' }).verify(ctx({ lastCommand })).satisfied).toBe(true)
    expect(buildCriterion('output-contains', 'banner present', { text: 'Build complete for target web', where: 'line-1' }).verify(ctx({ lastCommand })).satisfied).toBe(true)
    expect(buildCriterion('output-contains', 'wrong line', { text: 'Build complete for target web', where: 'line-2' }).verify(ctx({ lastCommand })).satisfied).toBe(false)
    expect(buildCriterion('url-loads', 'docs load', { url: 'https://example.com/docs', minStatus: '200', minBytes: '10' }).verify(ctx({ lensPage: { url: 'https://example.com/docs', status: 200, textLength: 500 } })).satisfied).toBe(true)
    expect(buildCriterion('count-reaches', 'tests reach bar', { baseline: '41', target: '52', source: 'last-command-numbers', direction: 'at-least', metricNote: 'passing tests' }).verify(ctx({ lastCommand: { command: 'test', exitCode: 0, out: ['52 passing'] } })).satisfied).toBe(true)
    expect(buildCriterion('custom-check', 'human approval', { 'fn-id': 'user-approval' }).verify(ctx()).satisfied).toBe(false)

    const progress = criteriaProgress([
      buildCriterion('file-exists', 'a', { path: 'x' }),
      buildCriterion('file-exists', 'b', { path: 'y' }, { critical: false }),
    ])
    expect(progress.total).toBe(2)
    expect(progress.criticalOpen).toBe(1)
    expect(progress.allSatisfied).toBe(false)
  })
})

describe('verification and the never-stop loop', () => {
  it('carries verified state between ticks and composes honest receipts', () => {
    const verified = buildCriterion('file-exists', 'file is there', { path: 'x' })
    const saved = { ...verified, satisfied: true, lastDetail: 'verified earlier' }
    const session = runningSession([saved])
    const noChecks = verifyCriteria(session, { now: NOW, budgetLeft: 4, checks: {}, safetyFlags: [] })
    expect(noChecks.allDone).toBe(true)
    expect(noChecks.results[0]!.fresh).toBe(false)

    const failed = verifyCriteria(session, { now: NOW, budgetLeft: 4, checks: { [saved.id]: false }, safetyFlags: [] })
    expect(failed.allDone).toBe(false)
    expect(failed.results[0]!.fresh).toBe(true)
    expect(receiptCounts(failed)).toEqual({ done: 0, held: 1, total: 1, allDone: false })
    expect(receiptFor(failed, failed.results)).toContain('Held. 0 of 1')
  })

  it('runs safety, budget, blocked, verify and work in fixed order', () => {
    const session = runningSession()
    const base = { now: NOW, budgetLeft: 4, checks: {}, safetyFlags: [] }

    const halted = tickSession(session, { ...base, safetyFlags: ['scope-escape'] })
    expect(halted.outcome.status).toBe('halted-safety')
    expect(halted.outcome.halt).toBeTruthy()
    expect(halted.phasesRun).toEqual(['safety'])

    const paused = tickSession(session, { ...base, budgetLeft: 0 })
    expect(paused.outcome.status).toBe('paused-budget')
    expect(paused.phasesRun).toEqual(['safety', 'budget'])

    const waiting: DriveSession = { ...session, status: 'awaiting-user', pendingQuestion: 'which scope?' }
    const held = tickSession(waiting, base)
    expect(held.outcome.status).toBe('awaiting-user')

    const working = tickSession(session, base)
    expect(working.outcome.status).toBe('running')
    expect(working.phasesRun).toEqual(['safety', 'budget', 'blocked', 'verify', 'work'])
    expect(working.outcome.narrate.join(' ')).toContain('collect the inputs')

    const stalled: DriveSession = { ...session, stall: { level: 'critical', attempts: 4, lastTactic: 'ask' } }
    const asked = tickSession(stalled, base)
    expect(asked.outcome.status).toBe('blocked')
    expect(asked.outcome.ask).toBeTruthy()

    const allDone = buildCriterion('file-exists', 'done check', { path: 'x' })
    const settled: DriveSession = {
      ...session,
      criteria: [{ ...allDone, satisfied: true }],
      steps: session.steps.map((s) => ({ ...s, status: 'done' as const })),
      activeStepId: null,
    }
    const done = tickSession(settled, { ...base, checks: { [allDone.id]: true } })
    expect(done.outcome.status).toBe('done')
    expect(done.outcome.narrate.join(' ')).toMatch(/criterion/i)
  })

  it('halts on halt-grade safety signals with a non-empty line', () => {
    const verdict = safetyGate({ now: NOW, budgetLeft: 4, checks: {}, safetyFlags: ['secret-exposed'] })
    expect(verdict.halt).toBe(true)
    expect(safetyGateHaltLine(verdict).length).toBeGreaterThan(0)
    const clear = safetyGate({ now: NOW, budgetLeft: 4, checks: {}, safetyFlags: [] })
    expect(clear.halt).toBe(false)
  })
})

describe('tactics', () => {
  it('escalates through the ladder and never repeats a tried tactic', () => {
    expect(escalationLadderIds('none')).toEqual([])
    expect(escalationLadderIds('first')).toEqual(['retry'])
    expect(escalationLadderIds('escalating')).toEqual(['split', 'reroute', 'simplify', 'batch', 'reorder'])
    expect(escalationLadderIds('critical')).toEqual(['ask'])
    expect(escalationLadder('first')).not.toBe(escalationLadder('first'))

    const session = runningSession()
    expect(pickTactic(session, escalationLadder('escalating'))?.id).toBe('split')
    const withTried: DriveSession = {
      ...session,
      steps: session.steps.map((s, i) => (i === 0 ? { ...s, tacticsTried: ['split', 'reroute', 'simplify', 'batch', 'reorder'] } : s)),
      stall: { level: 'escalating', attempts: 5, lastTactic: 'reorder' },
    }
    expect(pickTactic(withTried, escalationLadder('escalating'))?.id).toBe('ask')
  })
})

describe('checkpoints and crash recovery', () => {
  it('builds deterministic, lint-clean checkpoints with a three-to-five-line card', () => {
    const { session, at, note } = checkpointBuildExample
    const one = buildCheckpoint(session, at, note)
    const two = buildCheckpoint(session, at, note)
    expect(one).toEqual(two)
    expect(one.id).toMatch(/^chk-\d+-[0-9a-z]{6}$/)
    const card = resumeCardFor(session)
    expect(card.length).toBeGreaterThanOrEqual(3)
    expect(card.length).toBeLessThanOrEqual(5)
    expect(card[0]).toContain('Goal:')
    expect(lintCheckpoint(one, session)).toEqual([])
  })

  it('dedupes in the store and reopens as running with the ladder reset', () => {
    const session = checkpointBuildEdgeCases.stalledSession
    const cp = buildCheckpoint(session, NOW, 'before the hard step')
    const store = createCheckpointStore()
    const first = store.add(cp, session.id)
    const again = store.add(cp, session.id)
    expect(first.added).toBe(true)
    expect(again.added).toBe(false)
    expect(store.count(session.id)).toBe(1)
    expect(store.latest(session.id)?.checkpoint.id).toBe(cp.id)

    const recovered = recoverFromCrash(session, store, NOW + 1)
    expect(recovered.session.status).toBe('running')
    expect(recovered.session.stall.level).toBe('none')
    expect(recovered.session.stall.attempts).toBe(0)
    expect(recovered.session.steps[0]!.status).toBe('done')
    expect(recovered.session.steps[1]!.status).toBe('active')
    expect(recovered.lines.length).toBeGreaterThan(0)
  })
})

describe('slash routing and narration', () => {
  it('routes commands deterministically and leaves conversation untouched', () => {
    expect(parseSlashInput('/goal ship the report').command).toBe('/goal')
    expect(parseSlashInput('/goal ship the report').rest).toBe('ship the report')
    expect(parseSlashInput('/goal stop').command).toBe('/goal stop')
    expect(parseSlashInput('/g status').command).toBe('/goal status')
    expect(parseSlashInput('/criteria').command).toBe('/goal criteria')
    expect(parseSlashInput('/help').command).toBe('help')
    expect(parseSlashInput('just talk to me')).toEqual({ command: null, rest: 'just talk to me', matched: null })
  })

  it('narrates session events with the registered shapes', () => {
    const session = runningSession()
    const lines = narrationCadence(session)
    expect(lines.length).toBeGreaterThan(0)
    const line = narrate('stall', { event: 'stall', goal: session.goal, stall: 'first', next: 'retry smaller' })
    expect(line.length).toBeGreaterThan(0)
  })
})

describe('DriveEngine facade', () => {
  it('runs an end-to-end goal from open through verify, checkpoint and recover', () => {
    const engine = new DriveEngine({ now: () => NOW })
    engine.boot(NOW)
    expect(engine.health().healthy).toBe(true)

    const opened = engine.open('/goal publish the release', 'the release folder only')
    expect(opened.session).not.toBeNull()
    const id = opened.session!.id
    expect(engine.get(id)?.status).toBe('opened')
    expect(engine.allSessions()).toHaveLength(1)

    const planned = engine.plan(id)
    expect(planned?.steps.length).toBeGreaterThan(0)

    const added = engine.addCriteria(id, ['file-exists :: report exists :: path="reports/report.md"; type="file"'])
    expect(added.issues).toEqual([])
    expect(added.session?.criteria).toHaveLength(1)

    const checked = engine.verify(id, { [added.session!.criteria[0]!.id]: true })
    expect(checked.allDone).toBe(true)

    const cpId = engine.checkpoint(id, 'holding before work', NOW + 1)
    expect(cpId).toMatch(/^chk-/)
    const recovered = engine.recover(id, NOW + 2)
    expect(recovered.session?.status).toBe('running')

    const snapshot = engine.snapshot()
    expect(snapshot.counters.sessionsOpened).toBe(1)
    expect(snapshot.counters.checkpoints).toBe(1)
    expect(snapshot.sessions).toHaveLength(1)

    const restored = new DriveEngine({ now: () => NOW })
    restored.restore(snapshot)
    expect(restored.get(id)).toBeDefined()
    expect(restored.getCounterValues().sessionsOpened).toBe(1)

    engine.stop()
    expect(engine.health().healthy).toBe(false)
    expect(engine.handleSlash('/goal stop now').command).toBe('/goal stop')
    expect(engine.report(id).length).toBeGreaterThan(0)
    expect(engine.tacticsFor('first').map((t) => t.id)).toEqual(['retry'])
    expect(engine.packsFor(DRIVE_GOAL_PACKS[0]!.goalClass).length).toBeGreaterThan(0)
  })
})
