/**
 * Saga — compensatable multi-step transactions.
 *
 * Multi-step side effects cannot rely on database rollback across external
 * dependencies, so each step declares how to undo itself. Steps run in order
 * and their status transitions are persisted before the next step starts. On
 * failure the saga runs compensations in reverse order over completed steps;
 * a clean rollback returns the original error with a compensated verdict,
 * while a failed compensation raises a dedicated error for the steps that
 * could not be undone. Failed or interrupted sagas can be resumed.
 */

import { SAGA_STATUSES, SAGA_STEP_STATUSES } from '../shared/domainConstants'
import type { SagaStatus, SagaStepStatus } from '../shared/domainConstants'
import { currentTime, reliabilityRepositories } from './types'
import type { SagaRunRow, SagaStepRow } from './types'
import { domainError, err, ok } from './types'
import type { DomainError, Result } from './types'

/**
 * Compensation twin rows live at seq = OFFSET + actionSeq so they never
 * collide with forward rows and always sort after the forward pass.
 */
export const SAGA_COMPENSATION_SEQ_OFFSET = 1_000
/** Per-step attempt budget across resumes (poison-step guard). */
export const SAGA_MAX_STEP_ATTEMPTS = 3
/** Sagas longer than this are almost certainly a caller bug. */
export const SAGA_MAX_STEPS = 64

export interface SagaStepDef<T = unknown> {
  readonly name: string
  /** Forward action; must be idempotent or paired with compensate(). */
  readonly execute: () => Promise<Result<T, DomainError>>
  /** Undo for this step's effects; run in reverse order on failure. */
  readonly compensate?: () => Promise<Result<unknown, DomainError>>
}

export interface SagaDefinition<T = unknown> {
  readonly name: string
  readonly description?: string
  readonly workspaceId?: string
  readonly steps: ReadonlyArray<SagaStepDef<T>>
}

export interface SagaStepView {
  readonly id: string
  readonly seq: number
  readonly name: string
  readonly kind: 'action' | 'compensation'
  readonly status: SagaStepStatus
  readonly attemptCount: number
  readonly errorText: string
  readonly startedAt: number | null
  readonly finishedAt: number | null
}

export interface SagaRunView {
  readonly id: string
  readonly name: string
  readonly status: SagaStatus
  readonly stepCount: number
  readonly completedSteps: number
  readonly steps: readonly SagaStepView[]
  readonly startedAt: number
  readonly finishedAt: number | null
}

interface RegistryEntry {
  def: SagaDefinition<unknown>
  live: boolean
}

/** Step closures are not serializable, so this process remembers definitions. */
const registry = new Map<string, RegistryEntry>()

function isSagaStatus(value: string): value is SagaStatus {
  return (SAGA_STATUSES as readonly string[]).includes(value)
}

function isSagaStepStatus(value: string): value is SagaStepStatus {
  return (SAGA_STEP_STATUSES as readonly string[]).includes(value)
}

function invalidInput(message: string, field: string): DomainError {
  return domainError('INVALID_INPUT', message, { details: { field } })
}

/** Validate a caller-supplied definition before any row is written. */
function validateDefinition(def: SagaDefinition<unknown>): Result<{ readonly stepNames: readonly string[] }> {
  if (typeof def.name !== 'string' || def.name.length === 0) {
    return err(invalidInput('Saga name must be a non-empty string.', 'name'))
  }
  if (!Array.isArray(def.steps) || def.steps.length === 0) {
    return err(invalidInput('A saga needs at least one step.', 'steps'))
  }
  if (def.steps.length > SAGA_MAX_STEPS) {
    return err(invalidInput(`A saga may not exceed ${SAGA_MAX_STEPS} steps.`, 'steps'))
  }
  const names = new Set<string>()
  for (const [index, step] of def.steps.entries()) {
    if (typeof step?.name !== 'string' || step.name.length === 0) {
      return err(invalidInput(`Step ${index} must have a non-empty name.`, `steps[${index}].name`))
    }
    if (typeof step.execute !== 'function') {
      return err(invalidInput(`Step '${step.name}' must provide an execute() function.`, `steps[${index}].execute`))
    }
    if (step.compensate !== undefined && typeof step.compensate !== 'function') {
      return err(invalidInput(`Step '${step.name}' compensate must be a function when present.`, `steps[${index}].compensate`))
    }
    if (names.has(step.name)) {
      return err(invalidInput(`Saga step names must be unique; '${step.name}' repeats.`, 'steps'))
    }
    names.add(step.name)
  }
  return ok({ stepNames: [...names] })
}

function stepView(row: SagaStepRow): SagaStepView {
  return {
    id: row.id,
    seq: row.seq,
    name: row.name,
    status: isSagaStepStatus(row.status) ? row.status : 'pending',
    kind: row.kind === 'compensation' ? 'compensation' : 'action',
    attemptCount: row.attemptCount,
    errorText: row.errorText,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  }
}

function runView(row: SagaRunRow, steps: readonly SagaStepRow[]): SagaRunView {
  return {
    id: row.id,
    name: row.name,
    status: isSagaStatus(row.status) ? row.status : 'running',
    stepCount: row.stepCount,
    completedSteps: row.completedSteps,
    steps: steps.map(stepView),
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  }
}

function parseResultJson(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null) return parsed as Record<string, unknown>
  } catch {
    // Corrupt envelopes degrade to empty context rather than crashing the saga.
  }
  return {}
}

function withSagaContext(
  error: DomainError,
  sagaId: string,
  extra: Record<string, string | number | boolean | null>,
): DomainError {
  return domainError(error.code, error.message, {
    details: { ...error.details, sagaId, ...extra },
    retryable: error.retryable,
  })
}

async function loadRunWithSteps(sagaId: string): Promise<SagaRunView> {
  const loaded = await reliabilityRepositories().sagas.findRunWithSteps(sagaId)
  if (loaded === null) {
    return {
      id: sagaId,
      name: 'unknown',
      status: 'failed',
      stepCount: 0,
      completedSteps: 0,
      steps: [],
      startedAt: 0,
      finishedAt: null,
    }
  }
  return runView(loaded.run, loaded.steps)
}

/**
 * Execute forward steps from the first non-succeeded action. Returns the final
 * view and the failure error when the saga rolled back. Completed steps are
 * never re-executed, and the saga status is checked between steps so a
 * concurrent abort stops the pass cooperatively.
 */
async function executeForward(
  sagaId: string,
  def: SagaDefinition<unknown>,
): Promise<{ readonly view: SagaRunView; readonly failure: DomainError | null }> {
  const repo = reliabilityRepositories().sagas
  const runRow = await repo.findRun(sagaId)
  if (runRow === null) {
    return {
      view: {
        id: sagaId,
        name: def.name,
        status: 'failed',
        stepCount: def.steps.length,
        completedSteps: 0,
        steps: [],
        startedAt: currentTime(),
        finishedAt: currentTime(),
      },
      failure: domainError('NOT_FOUND', `Saga '${sagaId}' disappeared mid-execution.`, { retryable: false }),
    }
  }

  const stepRows = await repo.listActionSteps(sagaId)
  const storedResults = parseResultJson(runRow.resultJson).results
  const results: Record<string, unknown> =
    typeof storedResults === 'object' && storedResults !== null
      ? (storedResults as Record<string, unknown>)
      : {}

  for (const [index, stepRow] of stepRows.entries()) {
    const stepDef = def.steps[index]

    if (stepRow.status === 'succeeded') {
      const stored = parseResultJson(stepRow.resultJson)
      if ('value' in stored) results[stepRow.name] = stored.value
      continue
    }
    if (stepRow.status === 'skipped' || stepDef === undefined) continue

    if (stepRow.attemptCount >= SAGA_MAX_STEP_ATTEMPTS) {
      return finishWithFailure(
        sagaId,
        stepRow,
        def,
        domainError(
          'RUN_NOT_RESUMABLE',
          `Saga step '${stepRow.name}' exhausted its attempt budget (${SAGA_MAX_STEP_ATTEMPTS}).`,
          { details: { sagaId, step: stepRow.name, attempts: stepRow.attemptCount }, retryable: false },
        ),
        results,
      )
    }

    const statusNow = await repo.findRun(sagaId)
    if (statusNow === null || statusNow.status !== 'running') {
      return { view: await loadRunWithSteps(sagaId), failure: null }
    }

    await repo.updateStep(stepRow.id, {
      status: 'running',
      startedAt: currentTime(),
      attemptCount: stepRow.attemptCount + 1,
      errorText: '',
    })

    let result: Result<unknown, DomainError>
    try {
      result = await stepDef.execute()
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      result = err(domainError('INTERNAL', message, { retryable: true }))
    }

    if (result.ok) {
      results[stepRow.name] = result.value
      await repo.updateStep(stepRow.id, {
        status: 'succeeded',
        resultJson: JSON.stringify({ value: result.value }),
        finishedAt: currentTime(),
      })
      await repo.updateRun(sagaId, {
        completedSteps: index + 1,
        resultJson: JSON.stringify({ results }),
      })
      continue
    }

    return finishWithFailure(sagaId, stepRow, def, result.error, results)
  }

  const finalValue = results[stepRows.length > 0 ? (stepRows[stepRows.length - 1]?.name ?? '') : '']
  const finished = await repo.updateRun(sagaId, {
    status: 'succeeded',
    finishedAt: currentTime(),
    resultJson: JSON.stringify({ results, value: finalValue ?? null }),
    errorText: '',
  })
  return { view: runView(finished, await repo.listSteps(sagaId)), failure: null }
}

/**
 * Persist a failed step, skip the remaining forward steps, run compensations in
 * reverse, and settle the saga status.
 */
async function finishWithFailure(
  sagaId: string,
  failedStep: SagaStepRow,
  def: SagaDefinition<unknown>,
  failure: DomainError,
  results: Record<string, unknown>,
): Promise<{ readonly view: SagaRunView; readonly failure: DomainError }> {
  const repo = reliabilityRepositories().sagas
  await repo.updateStep(failedStep.id, {
    status: 'failed',
    errorText: failure.message,
    finishedAt: currentTime(),
  })
  await repo.skipPendingActionsAfter(sagaId, failedStep.seq)
  await repo.updateRun(sagaId, {
    status: 'compensating',
    errorText: failure.message,
    resultJson: JSON.stringify({ results }),
  })

  const failedCompensations = await compensateReverse(sagaId, def, failedStep.seq)

  if (failedCompensations.length === 0) {
    const settled = await repo.updateRun(sagaId, { status: 'compensated', finishedAt: currentTime() })
    return {
      view: runView(settled, await repo.listSteps(sagaId)),
      failure: withSagaContext(failure, sagaId, { compensated: true, failedStep: failedStep.name }),
    }
  }

  const settled = await repo.updateRun(sagaId, {
    status: 'failed',
    finishedAt: currentTime(),
    errorText: `compensation failed for: ${failedCompensations.join(', ')}`,
  })
  return {
    view: runView(settled, await repo.listSteps(sagaId)),
    failure: domainError(
      'SAGA_COMPENSATION_FAILED',
      `Saga '${def.name}' could not roll back; compensations failed for: ${failedCompensations.join(', ')}.`,
      {
        details: { sagaId, failedCompensations: failedCompensations.join(','), originalCode: failure.code },
        retryable: false,
      },
    ),
  }
}

/**
 * Run compensations for every succeeded action before `failedSeq`, in reverse
 * order, recording each as a twin step row. Terminal twins are never re-run.
 */
async function compensateReverse(sagaId: string, def: SagaDefinition<unknown>, failedSeq: number): Promise<string[]> {
  const repo = reliabilityRepositories().sagas
  const actionRows = (await repo.listActionSteps(sagaId))
    .filter((row) => row.seq < failedSeq && row.status === 'succeeded')
    .reverse()
  const failed: string[] = []

  for (const row of actionRows) {
    const stepDef = def.steps[row.seq]
    if (stepDef === undefined || stepDef.compensate === undefined) continue

    const twinSeq = SAGA_COMPENSATION_SEQ_OFFSET + row.seq
    const existing = await repo.findStep(sagaId, twinSeq)

    if (existing !== null) {
      if (existing.status === 'compensated') continue
      if (existing.status === 'compensation_failed') {
        failed.push(row.name)
        continue
      }
      await repo.updateStep(existing.id, {
        status: 'running',
        startedAt: currentTime(),
        attemptCount: existing.attemptCount + 1,
        errorText: '',
      })
    } else {
      await repo.createStep({
        sagaId,
        seq: twinSeq,
        name: `${row.name} (compensate)`,
        kind: 'compensation',
        status: 'running',
        attemptCount: 1,
        payloadJson: '',
        resultJson: '',
        errorText: '',
        startedAt: currentTime(),
        finishedAt: null,
      })
    }

    let outcome: Result<unknown, DomainError>
    try {
      outcome = await stepDef.compensate()
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      outcome = err(domainError('INTERNAL', message, { retryable: true }))
    }

    if (outcome.ok) {
      await repo.setTwinStatus(sagaId, twinSeq, 'running', {
        status: 'compensated',
        resultJson: JSON.stringify({ value: outcome.value }),
        finishedAt: currentTime(),
      })
    } else {
      await repo.setTwinStatus(sagaId, twinSeq, 'running', {
        status: 'compensation_failed',
        errorText: outcome.error.message,
        finishedAt: currentTime(),
      })
      failed.push(row.name)
    }
  }

  return failed
}

function sagaAlreadyFinished(sagaId: string, status: string): DomainError {
  return domainError('SAGA_ALREADY_FINISHED', `Saga '${sagaId}' already finished with status '${status}'.`, {
    details: { sagaId, status },
    retryable: false,
  })
}

/** Highest forward seq (or the compensation offset) used on rollback resume. */
function firstFailedOrMaxSeq(actionRows: readonly { status: string; seq: number }[]): number {
  for (const row of actionRows) {
    if (row.status === 'failed') return row.seq
  }
  return SAGA_COMPENSATION_SEQ_OFFSET
}

export const saga = {
  /** Execute a saga definition to completion or full rollback. */
  async run<T>(def: SagaDefinition<T>): Promise<Result<SagaRunView>> {
    const validated = validateDefinition(def as SagaDefinition<unknown>)
    if (!validated.ok) return err(validated.error)

    const created = await reliabilityRepositories().sagas.createRunWithSteps(
      {
        name: def.name,
        description: def.description ?? '',
        workspaceId: def.workspaceId ?? null,
        status: 'running',
        stepCount: def.steps.length,
        completedSteps: 0,
        resultJson: '',
        errorText: '',
        startedAt: currentTime(),
        finishedAt: null,
      },
      def.steps.map((step, index) => ({
        sagaId: '',
        seq: index,
        name: step.name,
        kind: 'action',
        status: 'pending',
        attemptCount: 0,
        payloadJson: '',
        resultJson: '',
        errorText: '',
        startedAt: null,
        finishedAt: null,
      })),
    )

    registry.set(created.id, { def: def as SagaDefinition<unknown>, live: true })
    try {
      const { view, failure } = await executeForward(created.id, def as SagaDefinition<unknown>)
      return failure !== null ? err(failure) : ok(view)
    } finally {
      const entry = registry.get(created.id)
      if (entry !== undefined) entry.live = false
    }
  },

  /** Load a saga with all its steps. */
  async get(sagaId: string): Promise<Result<SagaRunView>> {
    if (typeof sagaId !== 'string' || sagaId.length === 0) {
      return err(invalidInput('sagaId must be a non-empty string.', 'sagaId'))
    }
    const loaded = await reliabilityRepositories().sagas.findRunWithSteps(sagaId)
    if (loaded === null) {
      return err(domainError('NOT_FOUND', `Saga '${sagaId}' was not found.`, { details: { sagaId } }))
    }
    return ok(runView(loaded.run, loaded.steps))
  },

  /** Resume a non-terminal saga from the first incomplete action or compensation. */
  async resume<T>(sagaId: string, def?: SagaDefinition<T>): Promise<Result<SagaRunView>> {
    if (typeof sagaId !== 'string' || sagaId.length === 0) {
      return err(invalidInput('sagaId must be a non-empty string.', 'sagaId'))
    }
    const loaded = await reliabilityRepositories().sagas.findRunWithSteps(sagaId)
    if (loaded === null) {
      return err(domainError('NOT_FOUND', `Saga '${sagaId}' was not found.`, { details: { sagaId } }))
    }

    const supplied: SagaDefinition<unknown> | undefined =
      def !== undefined ? (def as SagaDefinition<unknown>) : undefined
    const registered = registry.get(sagaId)
    if (registered !== undefined && registered.live) {
      return err(
        domainError('INVALID_INPUT', `Saga '${sagaId}' is currently executing in this process.`, {
          details: { sagaId, status: loaded.run.status },
        }),
      )
    }
    const effective: SagaDefinition<unknown> | undefined = supplied ?? registered?.def
    if (effective === undefined) {
      return err(
        domainError(
          'INVALID_INPUT',
          `Saga '${sagaId}' has no in-process definition; re-supply the original definition to resume.`,
          { details: { sagaId } },
        ),
      )
    }

    const actionRows = loaded.steps.filter((step) => step.kind === 'action').sort((a, b) => a.seq - b.seq)
    if (actionRows.length !== effective.steps.length) {
      return err(invalidInput('Supplied definition does not match the saga step count.', 'def'))
    }
    for (const [index, action] of actionRows.entries()) {
      if (effective.steps[index]?.name !== action.name) {
        return err(invalidInput(`Supplied definition diverges at step ${index} ('${action.name}').`, 'def'))
      }
    }

    const status = isSagaStatus(loaded.run.status) ? loaded.run.status : 'running'
    registry.set(sagaId, { def: effective, live: true })
    try {
      if (status === 'compensating' || status === 'failed') {
        const failedCompensations = await compensateReverse(sagaId, effective, firstFailedOrMaxSeq(actionRows))
        if (failedCompensations.length === 0) {
          const settled = await reliabilityRepositories().sagas.updateRun(sagaId, {
            status: 'compensated',
            finishedAt: currentTime(),
            errorText: loaded.run.errorText,
          })
          return ok(runView(settled, await reliabilityRepositories().sagas.listSteps(sagaId)))
        }
        await reliabilityRepositories().sagas.updateRun(sagaId, {
          status: 'failed',
          finishedAt: currentTime(),
          errorText: `compensation failed for: ${failedCompensations.join(', ')}`,
        })
        return err(
          domainError(
            'SAGA_COMPENSATION_FAILED',
            `Saga '${loaded.run.name}' still cannot roll back: ${failedCompensations.join(', ')}.`,
            { details: { sagaId, failedCompensations: failedCompensations.join(',') }, retryable: false },
          ),
        )
      }

      if (status === 'aborted' || status === 'succeeded' || status === 'compensated') {
        return err(sagaAlreadyFinished(sagaId, status))
      }

      const { view, failure } = await executeForward(sagaId, effective)
      return failure !== null ? err(failure) : ok(view)
    } finally {
      const entry = registry.get(sagaId)
      if (entry !== undefined) entry.live = false
    }
  },

  /** Compensate every completed step and settle as aborted. */
  async abort<T>(sagaId: string, def?: SagaDefinition<T>): Promise<Result<SagaRunView>> {
    if (typeof sagaId !== 'string' || sagaId.length === 0) {
      return err(invalidInput('sagaId must be a non-empty string.', 'sagaId'))
    }
    const loaded = await reliabilityRepositories().sagas.findRunWithSteps(sagaId)
    if (loaded === null) {
      return err(domainError('NOT_FOUND', `Saga '${sagaId}' was not found.`, { details: { sagaId } }))
    }
    const status = isSagaStatus(loaded.run.status) ? loaded.run.status : 'running'
    if (status === 'succeeded' || status === 'compensated' || status === 'aborted' || status === 'failed') {
      return err(sagaAlreadyFinished(sagaId, status))
    }

    await reliabilityRepositories().sagas.skipPendingActionsAfter(sagaId, Number.MAX_SAFE_INTEGER)

    const registered = registry.get(sagaId)
    const effective: SagaDefinition<unknown> | undefined =
      def !== undefined ? (def as SagaDefinition<unknown>) : registered?.def

    let errorText = 'aborted by request'
    if (effective !== undefined) {
      const failedCompensations = await compensateReverse(sagaId, effective, SAGA_COMPENSATION_SEQ_OFFSET)
      if (failedCompensations.length > 0) {
        errorText = `aborted by request; compensation failed for: ${failedCompensations.join(', ')}`
      }
    } else {
      errorText = 'aborted by request (hard abort: no definition available for compensation)'
    }

    const settled = await reliabilityRepositories().sagas.updateRun(sagaId, {
      status: 'aborted',
      finishedAt: currentTime(),
      errorText,
    })
    return ok(runView(settled, await reliabilityRepositories().sagas.listSteps(sagaId)))
  },
} as const
