/**
 * SelfImpulse — behavioral tests for `@main/durable/saga`.
 *
 * A saga is the Ctrl+Z backbone, so the tests pin the rollback contract:
 *
 * - `register` assigns strictly increasing ords; reads declare a `null`
 *   compensation; `registerMutation` refuses to degrade reversibility;
 * - the step state machine only allows legal transitions;
 * - `sagaView` reversibility: an executed mutation with an unconsumed
 *   compensation is reversible; a consumed NON-reentrant compensation is a
 *   blocker with the reason; reentrant compensations never block;
 * - `compensate` walks executed steps in REVERSE ord (the executor call
 *   order is recorded and asserted), skips reads, retires pending steps as
 *   skipped, and halts on the first executor failure leaving the earlier
 *   steps executed and named in the report — and resuming the rollback
 *   finishes exactly where it halted;
 * - `undo` records the human decision in the real journal;
 * - everything survives a fresh `SagaRegistry` over the same directory.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isSelfImpulseError, newId, SelfImpulseError } from '@shared/sovereign'
import type { Compensation, JournalFrame, RunId, SagaStep, SagaStepId } from '@shared/sovereign'

/** The contract infers `stepId` as plain string; the API takes the branded id. */
const sid = (step: SagaStep): SagaStepId => step.stepId as SagaStepId
import { JournalWriter, journalFileFor, readRun } from './journal'
import { SagaRegistry, sagaFileFor, validateCompensation, validateSagaStep } from './saga'
import type { SagaCompensationReport } from './saga'

let dir: string
let registry: SagaRegistry

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'si-saga-'))
  registry = new SagaRegistry(dir)
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

async function expectSiError(
  code: string,
  fn: () => unknown | Promise<unknown>,
  messagePattern?: RegExp
): Promise<SelfImpulseError> {
  let thrown: unknown = undefined
  try {
    await fn()
  } catch (e) {
    thrown = e
  }
  expect(thrown).toBeInstanceOf(SelfImpulseError)
  expect(isSelfImpulseError(thrown)).toBe(true)
  const error = thrown as SelfImpulseError
  expect(error.code).toBe(code)
  if (messagePattern !== undefined) expect(error.message).toMatch(messagePattern)
  return error
}

function comp(tool: string, reentrant = false): Compensation {
  return { tool, args: { undo: tool }, reentrant }
}

/** A run whose saga is `mutations` (executed) + `read` (executed) + `pending`. */
interface PreparedSaga {
  runId: RunId
  mutations: SagaStep[]
  read: SagaStep
  pending: SagaStep
}

async function prepareExecutedSaga(reg: SagaRegistry): Promise<PreparedSaga> {
  const runId = newId<RunId>('srun')
  const m1 = await reg.registerMutation(runId, 'fs.write', { path: 'a.txt' }, comp('fs.delete'))
  const read = await reg.register(runId, 'fs.read', { path: 'a.txt' }, null)
  const m2 = await reg.registerMutation(runId, 'fs.move', { from: 'a', to: 'b' }, comp('fs.move'))
  const pending = await reg.registerMutation(runId, 'fs.write', { path: 'later' }, comp('fs.delete'))
  for (const step of [m1, read, m2]) {
    await reg.markExecuted(runId, sid(step))
  }
  return { runId, mutations: [m1, m2], read, pending }
}

/** An executor that records (step ord, tool) per call and can be told to fail. */
function recordingExecutor(
  calls: Array<{ ord: number; tool: string }>,
  failOnOrd?: number
): (compensation: Compensation, step: SagaStep) => Promise<void> {
  return async (compensation, step): Promise<void> => {
    calls.push({ ord: step.ord, tool: compensation.tool })
    if (step.ord === failOnOrd) {
      throw new Error(`compensation for ord ${step.ord} exploded`)
    }
  }
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

describe('SagaRegistry.register', () => {
  it('assigns strictly increasing ords starting at 1', async () => {
    const runId = newId<RunId>('srun')
    const first = await registry.register(runId, 'fs.read', {}, null)
    const second = await registry.registerMutation(runId, 'fs.write', {}, comp('fs.delete'))
    const third = await registry.register(runId, 'fs.read', {}, null)
    expect(first.ord).toBe(1)
    expect(second.ord).toBe(2)
    expect(third.ord).toBe(3)
    expect(first.status).toBe('pending')
    expect(first.executedAt).toBeNull()
    expect(first.compensatedAt).toBeNull()
  })

  it('stores a null compensation for reads (no reverse action)', async () => {
    const runId = newId<RunId>('srun')
    const step = await registry.register(runId, 'fs.read', { path: '/x' }, null)
    expect(step.compensation).toBeNull()
  })

  it('keeps ords independent per run', async () => {
    const runA = newId<RunId>('srun')
    const runB = newId<RunId>('srun')
    const a1 = await registry.register(runA, 't', {}, null)
    const b1 = await registry.register(runB, 't', {}, null)
    const a2 = await registry.register(runA, 't', {}, null)
    expect(a1.ord).toBe(1)
    expect(a2.ord).toBe(2)
    expect(b1.ord).toBe(1)
  })

  it('registerMutation refuses a null compensation', async () => {
    const runId = newId<RunId>('srun')
    await expectSiError(
      'INVALID_INPUT',
      () => registry.registerMutation(runId, 'fs.write', {}, null as unknown as Compensation),
      /non-null compensation/
    )
  })

  it('validates the compensation shape at registration', async () => {
    const runId = newId<RunId>('srun')
    await expectSiError('INVALID_INPUT', () => registry.register(runId, 'fs.write', {}, { tool: '' } as unknown as Compensation))
    await expectSiError(
      'INVALID_INPUT',
      () => registry.register(runId, 'fs.write', {}, { tool: 'x', reentrant: true } as unknown as Compensation),
      /args is required/
    )
    await expectSiError(
      'INVALID_INPUT',
      () => registry.register(runId, 'fs.write', {}, { tool: 'x', args: {}, reentrant: 'yes' } as unknown as Compensation),
      /reentrant must be a boolean/
    )
  })

  it('rejects a bad runId and an empty tool', async () => {
    await expectSiError('INVALID_INPUT', () => registry.register('not-a-run' as RunId, 't', {}, null))
    await expectSiError('INVALID_INPUT', () => registry.register(newId<RunId>('srun'), '', {}, null))
  })

  it('rejects non-JSON-safe arguments at the persistence boundary', async () => {
    const runId = newId<RunId>('srun')
    await expectSiError(
      'INVALID_INPUT',
      () => registry.register(runId, 'fs.write', { bad: () => 'boom' }, comp('fs.delete'))
    )
  })

  it('steps() returns the run in ord order; unknown runs are empty', async () => {
    const { runId } = await prepareExecutedSaga(registry)
    const steps = await registry.steps(runId)
    expect(steps.map((s) => s.ord)).toEqual([1, 2, 3, 4])
    expect(await registry.steps(newId<RunId>('srun'))).toEqual([])
    await expectSiError('INVALID_INPUT', () => registry.steps('nope' as RunId))
  })
})

// ---------------------------------------------------------------------------
// Step state machine
// ---------------------------------------------------------------------------

describe('step transitions', () => {
  it('markExecuted moves pending → executed with an ISO stamp', async () => {
    const runId = newId<RunId>('srun')
    const step = await registry.register(runId, 't', {}, null)
    const executed = await registry.markExecuted(runId, sid(step))
    expect(executed.status).toBe('executed')
    expect(executed.executedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('markFailed moves pending → failed; markSkipped moves pending → skipped', async () => {
    const runId = newId<RunId>('srun')
    const a = await registry.register(runId, 'a', {}, null)
    const b = await registry.register(runId, 'b', {}, null)
    expect((await registry.markFailed(runId, sid(a))).status).toBe('failed')
    expect((await registry.markSkipped(runId, sid(b))).status).toBe('skipped')
  })

  it('markCompensated moves executed → compensated with an ISO stamp', async () => {
    const runId = newId<RunId>('srun')
    const step = await registry.registerMutation(runId, 't', {}, comp('undo'))
    await registry.markExecuted(runId, sid(step))
    const compensated = await registry.markCompensated(runId, sid(step))
    expect(compensated.status).toBe('compensated')
    expect(compensated.compensatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('rejects illegal transitions (executed twice, compensated while pending, unknown step)', async () => {
    const runId = newId<RunId>('srun')
    const step = await registry.registerMutation(runId, 't', {}, comp('undo'))
    await registry.markExecuted(runId, sid(step))
    await expectSiError('INVALID_INPUT', () => registry.markExecuted(runId, sid(step)), /is executed, expected pending/)
    const pending = await registry.register(runId, 'p', {}, null)
    await expectSiError(
      'INVALID_INPUT',
      () => registry.markCompensated(runId, sid(pending)),
      /is pending, expected executed/
    )
    await expectSiError('NOT_FOUND', () =>
      registry.markExecuted(runId, 'sag_0000000000zzzzz' as SagaStepId)
    )
  })
})

// ---------------------------------------------------------------------------
// sagaView — reversibility
// ---------------------------------------------------------------------------

describe('sagaView', () => {
  it('an executed mutation with an unconsumed compensation is reversible', async () => {
    const { runId } = await prepareExecutedSaga(registry)
    const view = await registry.sagaView(runId)
    expect(view.runId).toBe(runId)
    expect(view.reversible).toBe(true)
    expect(view.blockers).toEqual([])
    expect(view.steps.map((s) => s.ord)).toEqual([1, 2, 3, 4])
  })

  it('a consumed non-reentrant compensation blocks reversibility with the reason', async () => {
    const { runId, mutations } = await prepareExecutedSaga(registry)
    await registry.markCompensated(runId, sid(mutations[1]))
    const view = await registry.sagaView(runId)
    expect(view.reversible).toBe(false)
    expect(view.blockers).toEqual([
      { stepId: mutations[1].stepId, reason: 'non-reentrant compensation already applied' }
    ])
  })

  it('a consumed reentrant compensation never blocks (Ctrl+Z again is safe)', async () => {
    const runId = newId<RunId>('srun')
    const reentrantStep = await registry.registerMutation(runId, 'kv.set', { k: 1 }, comp('kv.unset', true))
    await registry.markExecuted(runId, sid(reentrantStep))
    await registry.markCompensated(runId, sid(reentrantStep))
    const view = await registry.sagaView(runId)
    expect(view.reversible).toBe(true)
    expect(view.blockers).toEqual([])
  })

  it('executed reads never block, even after rollback', async () => {
    const { runId, read } = await prepareExecutedSaga(registry)
    const calls: Array<{ ord: number; tool: string }> = []
    await registry.compensate(runId, recordingExecutor(calls))
    const view = await registry.sagaView(runId)
    // Mutations consumed their non-reentrant compensations → blocked.
    expect(view.reversible).toBe(false)
    expect(view.blockers).toHaveLength(2)
    // The read stayed executed and is not among the blockers.
    const stored = (await registry.steps(runId)).find((s) => s.stepId === read.stepId)
    expect(stored?.status).toBe('executed')
    expect(view.blockers.some((b) => b.stepId === read.stepId)).toBe(false)
  })

  it('pending, failed and skipped steps have nothing to reverse', async () => {
    const runId = newId<RunId>('srun')
    const pending = await registry.registerMutation(runId, 'p', {}, comp('u'))
    const failed = await registry.registerMutation(runId, 'f', {}, comp('u'))
    await registry.markFailed(runId, sid(failed))
    const view = await registry.sagaView(runId)
    expect(view.reversible).toBe(true)
    expect(pending.status).toBe('pending')
  })
})

// ---------------------------------------------------------------------------
// compensate
// ---------------------------------------------------------------------------

describe('SagaRegistry.compensate', () => {
  it('executes compensations in REVERSE ord and skips reads', async () => {
    const { runId } = await prepareExecutedSaga(registry)
    const calls: Array<{ ord: number; tool: string }> = []
    const report = await registry.compensate(runId, recordingExecutor(calls))

    // ord sequence: mutations are ord 1 and 3; reverse order is 3 then 1.
    expect(calls.map((c) => c.ord)).toEqual([3, 1])
    expect(report.compensated.map((s) => s.ord)).toEqual([3, 1])
    expect(report.skippedReads.map((s) => s.ord)).toEqual([2])
    expect(report.skippedPending.map((s) => s.ord)).toEqual([4])
    expect(report.haltedRemaining).toEqual([])
    expect(report.haltedOn).toBeNull()
    expect(report.error).toBeNull()
    expect(report.complete).toBe(true)

    const steps = await registry.steps(runId)
    const byOrd = new Map(steps.map((s) => [s.ord, s]))
    expect(byOrd.get(1)?.status).toBe('compensated')
    expect(byOrd.get(2)?.status).toBe('executed') // reads are skipped, not compensated
    expect(byOrd.get(3)?.status).toBe('compensated')
    expect(byOrd.get(4)?.status).toBe('skipped') // pending steps retire
  })

  it('halts on the first executor failure and reports where the rollback stopped', async () => {
    const runId = newId<RunId>('srun')
    const m1 = await registry.registerMutation(runId, 'm1', {}, comp('undo-1'))
    const m2 = await registry.registerMutation(runId, 'm2', {}, comp('undo-2'))
    const m3 = await registry.registerMutation(runId, 'm3', {}, comp('undo-3'))
    for (const s of [m1, m2, m3]) await registry.markExecuted(runId, sid(s))

    const calls: Array<{ ord: number; tool: string }> = []
    const report = await registry.compensate(runId, recordingExecutor(calls, 2))

    expect(calls.map((c) => c.ord)).toEqual([3, 2]) // m3 reversed; m2 threw
    expect(report.compensated.map((s) => s.ord)).toEqual([3])
    expect(report.haltedOn).toBe(m2.stepId)
    expect(report.haltedRemaining.map((s) => s.ord)).toEqual([2, 1])
    expect(report.complete).toBe(false)
    expect(report.error?.message).toMatch(/compensation for ord 2 exploded/)

    const steps = await registry.steps(runId)
    const byOrd = new Map(steps.map((s) => [s.ord, s]))
    expect(byOrd.get(3)?.status).toBe('compensated')
    expect(byOrd.get(2)?.status).toBe('executed')
    expect(byOrd.get(1)?.status).toBe('executed')
  })

  it('resuming a halted rollback finishes exactly where it stopped (compensated steps are never revisited)', async () => {
    const runId = newId<RunId>('srun')
    const steps: SagaStep[] = []
    for (let i = 1; i <= 3; i++) {
      steps.push(await registry.registerMutation(runId, `m${i}`, {}, comp(`undo-${i}`)))
    }
    for (const s of steps) await registry.markExecuted(runId, sid(s))

    const firstCalls: Array<{ ord: number; tool: string }> = []
    const halted = await registry.compensate(runId, recordingExecutor(firstCalls, 2))
    expect(halted.complete).toBe(false)
    expect(halted.compensated.map((s) => s.ord)).toEqual([3])

    // Second call: ord 3 is already compensated; the walk continues with 2, 1.
    const resumeCalls: Array<{ ord: number; tool: string }> = []
    const resumed = await registry.compensate(runId, recordingExecutor(resumeCalls))
    expect(resumeCalls.map((c) => c.ord)).toEqual([2, 1])
    expect(resumed.complete).toBe(true)
    expect(resumed.compensated.map((s) => s.ord)).toEqual([2, 1])
    expect((await registry.steps(runId)).every((s) => s.status === 'compensated')).toBe(true)
  })

  it('compensating an unknown run is a successful no-op', async () => {
    const calls: Array<{ ord: number; tool: string }> = []
    const report: SagaCompensationReport = await registry.compensate(
      newId<RunId>('srun'),
      recordingExecutor(calls)
    )
    expect(calls).toEqual([])
    expect(report.complete).toBe(true)
    expect(report.compensated).toEqual([])
    expect(report.skippedReads).toEqual([])
  })

  it('requires a function executor and a valid runId', async () => {
    await expectSiError('INVALID_INPUT', () => registry.compensate(newId<RunId>('srun'), 'nope' as unknown as () => Promise<void>))
    await expectSiError('INVALID_INPUT', () => registry.compensate('nope' as RunId, recordingExecutor([])))
  })
})

// ---------------------------------------------------------------------------
// undo — Ctrl+Z is itself audited
// ---------------------------------------------------------------------------

describe('SagaRegistry.undo', () => {
  it('compensates and appends a human_decision frame to the run journal', async () => {
    const { runId, mutations, read, pending } = await prepareExecutedSaga(registry)
    const journal = await JournalWriter.open(journalFileFor(join(dir, 'journal'), runId))
    const calls: Array<{ ord: number; tool: string }> = []
    let frame: JournalFrame | undefined
    try {
      const undone = await registry.undo(runId, recordingExecutor(calls), journal)
      frame = undone.frame
      expect(undone.report.complete).toBe(true)
      expect(calls.map((c) => c.ord)).toEqual([3, 1])
    } finally {
      await journal.close()
    }

    expect(frame).toBeDefined()
    expect(frame?.runId).toBe(runId)
    expect(frame?.kind).toBe('human_decision')
    expect(frame?.coworkerId).toBeNull()
    expect(frame?.body).toMatchObject({
      decision: 'undo',
      runId,
      compensated: mutations.length,
      skippedReads: 1,
      skippedPending: 1,
      haltedOn: null,
      complete: true
    })

    const frames = await readRun(journalFileFor(join(dir, 'journal'), runId), runId)
    expect(frames).toHaveLength(1)
    expect(frames[0].kind).toBe('human_decision')
    expect(frames[0].body).toEqual(frame?.body)
    // The report members the frame summarizes really happened on disk.
    const byId = new Map((await registry.steps(runId)).map((s) => [s.stepId, s]))
    expect(byId.get(read.stepId)?.status).toBe('executed')
    expect(byId.get(pending.stepId)?.status).toBe('skipped')
    for (const m of mutations) expect(byId.get(m.stepId)?.status).toBe('compensated')
  })

  it('audits a partial (halted) undo too', async () => {
    const runId = newId<RunId>('srun')
    const m1 = await registry.registerMutation(runId, 'm1', {}, comp('u1'))
    const m2 = await registry.registerMutation(runId, 'm2', {}, comp('u2'))
    await registry.markExecuted(runId, sid(m1))
    await registry.markExecuted(runId, sid(m2))
    const journal = await JournalWriter.open(journalFileFor(join(dir, 'journal'), runId))
    try {
      const calls: Array<{ ord: number; tool: string }> = []
      const { report, frame } = await registry.undo(runId, recordingExecutor(calls, 1), journal)
      expect(report.complete).toBe(false)
      expect(frame.body).toMatchObject({ complete: false, haltedOn: m1.stepId, compensated: 1 })
    } finally {
      await journal.close()
    }
  })

  it('requires a real journal writer', async () => {
    const runId = newId<RunId>('srun')
    await registry.registerMutation(runId, 'm', {}, comp('u'))
    await expectSiError(
      'INVALID_INPUT',
      () => registry.undo(runId, recordingExecutor([]), null as unknown as JournalWriter),
      /JournalWriter for the run is required/
    )
  })
})

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

describe('persistence across registry instances', () => {
  it('a new SagaRegistry over the same directory sees every step and transition', async () => {
    const { runId, mutations } = await prepareExecutedSaga(registry)
    await registry.markCompensated(runId, sid(mutations[0]))

    const reborn = new SagaRegistry(dir)
    const steps = await reborn.steps(runId)
    expect(steps.map((s) => s.ord)).toEqual([1, 2, 3, 4])
    expect(steps[0].status).toBe('compensated')
    expect(steps[1].status).toBe('executed')
    expect(steps[3].status).toBe('pending')

    // The view, including the blocker from the consumed compensation, survives.
    const view = await reborn.sagaView(runId)
    expect(view.reversible).toBe(false)
    expect(view.blockers[0]?.stepId).toBe(mutations[0].stepId)

    // The reborn registry continues the run's saga where it left off.
    const continued = await reborn.register(runId, 'fs.read', {}, null)
    expect(continued.ord).toBe(5)
    expect(continued.status).toBe('pending')
  })

  it('stepById finds a step across runs in the store', async () => {
    const { runId, mutations } = await prepareExecutedSaga(registry)
    const other = newId<RunId>('srun')
    await registry.register(other, 'other-run-step', {}, null)

    const found = await registry.stepById(mutations[1].stepId)
    expect(found?.runId).toBe(runId)
    expect(found?.ord).toBe(mutations[1].ord)
    expect(await registry.stepById('sag_0000000000zzzzz')).toBeNull()
    await expectSiError('INVALID_INPUT', () => registry.stepById('not-a-step'))
  })
})

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

describe('validateSagaStep and validateCompensation', () => {
  it('validateSagaStep accepts a well-formed step and rejects drift', async () => {
    const runId = newId<RunId>('srun')
    const step = await registry.register(runId, 't', { a: 1 }, comp('u'))
    expect(validateSagaStep(step)).toBe(step)
    expect(() => validateSagaStep(null)).toThrow(/plain object/)
    expect(() => validateSagaStep({ ...step, stepId: 'nope' })).toThrow(/sag_ identifier/)
    expect(() => validateSagaStep({ ...step, ord: 0 })).toThrow(/positive integer/)
    expect(() => validateSagaStep({ ...step, status: 'banana' })).toThrow(/saga step status/)
    expect(() => validateSagaStep({ ...step, executedAt: 5 })).toThrow(/ISO string or null/)
  })

  it('validateCompensation enforces tool, args presence and the reentrant flag', () => {
    const good: Compensation = { tool: 'undo', args: {}, reentrant: true }
    expect(validateCompensation(good)).toBe(good)
    expect(() => validateCompensation(null)).toThrow(/plain object/)
    expect(() => validateCompensation({ tool: 'x', args: {}, reentrant: 'maybe' })).toThrow(/boolean/)
    expect(() => validateCompensation({ tool: '', args: {}, reentrant: true })).toThrow(/1\.\.128/)
    expect(() => validateCompensation({ tool: 'x', reentrant: true })).toThrow(/args is required/)
  })
})

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

describe('sagaFileFor', () => {
  it('places per-run saga documents in the saga subdirectory', () => {
    expect(sagaFileFor('/store', 'srun_abc123def456' as RunId)).toBe(join('/store', 'saga', 'srun_abc123def456.json'))
  })
})
