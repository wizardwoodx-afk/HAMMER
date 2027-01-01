/**
 * SelfImpulse — sagas with real-world Ctrl+Z rollback.
 *
 * A saga is a sequence of forward actions, each paired with the
 * compensating action that undoes it. The `SagaRegistry` owns that pairing
 * for every sovereign run:
 *
 * - `register` records a step (`ord` increments 1, 2, 3 …). A step
 *   registered with a `null` compensation is a declaration that the tool
 *   is a pure read — it is skipped during compensation and never blocks
 *   reversibility. Mutations must register a real compensation (see
 *   `registerMutation`, which refuses `null`, so the invariant "every
 *   executed step with side effects has a non-null compensation" holds by
 *   construction at the API boundary).
 * - `markExecuted` / `markFailed` / `markCompensated` / `markSkipped` walk
 *   the step state machine with strict transition validation.
 * - `sagaView` computes reversibility: the reverse chain is currently
 *   executable iff every executed mutation step has a compensation that is
 *   either `reentrant` (safe to run any number of times) or still
 *   single-run (its one allowed execution has not been consumed yet). A
 *   non-reentrant compensation that already ran is reported as a blocker
 *   with the reason — that is what the Ctrl+Z surface renders.
 * - `compensate` walks the steps in REVERSE `ord`, invoking the injected
 *   executor for executed non-read steps and skipping reads, with a
 *   halt-on-first-failure policy: the successfully reversed steps are
 *   marked compensated (durably, one write per step), remaining steps
 *   stay `executed`, and the partial-compensation report says exactly
 *   where the rollback stopped. Pending steps are marked `skipped` (they
 *   will never run once the saga is rolling back). Because compensated
 *   steps are never revisited, calling `compensate` again resumes the
 *   rollback exactly where it halted.
 * - `undo` is the Ctrl+Z semantic the user triggers: it runs
 *   `compensate` and then appends a `human_decision` frame to the run's
 *   journal, so the rollback itself is part of the immutable audit trail.
 *
 * State is persisted per run through `AtomicJsonFile` at
 * `<storeDir>/saga/<runId>.json` (atomic writes, validated reads,
 * corruption quarantine with self-healing — the house storage pattern).
 *
 * Public surface: `SagaRegistry`, `SagaExecutor`, `SagaCompensationReport`,
 * `SagaRunFile`, `validateSagaStep`, `sagaFileFor`.
 */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { SelfImpulseError } from '@shared/sovereign'
import { isId, newId, toSerializedError } from '../sovereign-support/contracts'
import type { Compensation, JournalFrame, RunId, SagaStep, SagaStepId, SagaView } from '@shared/sovereign'
import { assertNonEmptyString, isRecord, nowIso } from '../sovereign-support/fs-utils'

import { AtomicJsonFile } from '../sovereign-support/atomic-json'
import type { JournalWriter } from './journal'

// ---------------------------------------------------------------------------
// Persistence shape
// ---------------------------------------------------------------------------

/** The persisted per-run saga document. */
export interface SagaRunFile {
  runId: string
  steps: SagaStep[]
}

/** Every legal step status from the sovereign contracts. */
const STEP_STATUSES = ['pending', 'executed', 'failed', 'compensated', 'skipped'] as const

/** Path of the per-run saga state file inside a saga store directory. */
export function sagaFileFor(storeDir: string, runId: RunId): string {
  return join(storeDir, 'saga', `${runId}.json`)
}

/**
 * Validate one decoded `SagaStep` (from disk or caller). Throws
 * `INVALID_INPUT` naming the offending field. Returns the step unchanged.
 */
export function validateSagaStep(step: unknown, label = 'saga step'): SagaStep {
  if (!isRecord(step)) {
    throw new SelfImpulseError('INVALID_INPUT', `${label} must be a plain object`)
  }
  if (!isId(step.stepId, 'sag')) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.stepId must be a sag_ identifier`)
  }
  if (!isId(step.runId, 'srun')) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.runId must be an srun_ identifier`)
  }
  if (typeof step.ord !== 'number' || !Number.isInteger(step.ord) || step.ord <= 0) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.ord must be a positive integer`)
  }
  if (typeof step.tool !== 'string' || step.tool.length === 0 || step.tool.length > 128) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.tool must be a 1..128 character string`)
  }
  if (step.compensation !== null) {
    validateCompensation(step.compensation, `${label}.compensation`)
  }
  if (!STEP_STATUSES.includes(step.status as (typeof STEP_STATUSES)[number])) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.status "${String(step.status)}" is not a saga step status`)
  }
  if (step.executedAt !== null && typeof step.executedAt !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.executedAt must be an ISO string or null`)
  }
  if (step.compensatedAt !== null && typeof step.compensatedAt !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.compensatedAt must be an ISO string or null`)
  }
  return step as SagaStep
}

/**
 * Validate a compensating action: a non-empty tool name, JSON-safe args
 * (checked by the persistence layer) and an explicit `reentrant` flag.
 * Returns the compensation unchanged.
 */
export function validateCompensation(compensation: unknown, label = 'compensation'): Compensation {
  if (!isRecord(compensation)) {
    throw new SelfImpulseError('INVALID_INPUT', `${label} must be a plain object`)
  }
  if (typeof compensation.tool !== 'string' || compensation.tool.length === 0 || compensation.tool.length > 128) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.tool must be a 1..128 character string`)
  }
  if (typeof compensation.reentrant !== 'boolean') {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.reentrant must be a boolean`)
  }
  if (!('args' in compensation)) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.args is required`)
  }
  return compensation as Compensation
}

// ---------------------------------------------------------------------------
// Executor + reports
// ---------------------------------------------------------------------------

/**
 * The seam that performs a compensating action in the real world. The
 * registry owns durability and ordering; the executor owns mechanics
 * (invoke the tool under policy, confinement and budget). It signals
 * failure by throwing — `compensate` halts on the first throw.
 */
export type SagaExecutor = (compensation: Compensation, step: SagaStep) => Promise<void>

/** The outcome of a `compensate` (or `undo`) walk. */
export interface SagaCompensationReport {
  runId: string
  /** Steps whose compensations ran successfully, in execution (reverse) order. */
  compensated: SagaStep[]
  /** Executed reads that were skipped (no side effects to reverse). */
  skippedReads: SagaStep[]
  /** Steps that were still pending when the rollback started — marked skipped. */
  skippedPending: SagaStep[]
  /** Steps that remain executed because the walk halted, in reverse order. */
  haltedRemaining: SagaStep[]
  /** The step the executor failed on, or `null` when the walk completed. */
  haltedOn: SagaStepId | null
  /** Serialized executor failure, or `null` when the walk completed. */
  error: ReturnType<typeof toSerializedError> | null
  /** True when every executed mutation was reversed. */
  complete: boolean
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/**
 * The registry of saga steps for all runs in one store directory. All
 * mutations are persisted atomically per run; steps are addressed by
 * `(runId, stepId)` so the registry never needs a global index file.
 *
 * The registry is safe to construct multiple times over the same
 * directory, but per process a single shared instance (as built by
 * `createDurableServices`) should be used so in-memory file handles and
 * the serialized write chains are honored.
 */
export class SagaRegistry {
  private readonly storeDir: string
  private readonly files: Map<string, AtomicJsonFile<SagaRunFile>>

  /**
   * @param storeDir root durable-store directory; per-run saga documents
   * live at `<storeDir>/saga/<runId>.json`.
   */
  constructor(storeDir: string) {
    this.storeDir = assertNonEmptyString(storeDir, 'storeDir')
    this.files = new Map<string, AtomicJsonFile<SagaRunFile>>()
  }

  /** The per-run state file (one `AtomicJsonFile` per run, cached). */
  private fileFor(runId: RunId): AtomicJsonFile<SagaRunFile> {
    const existing = this.files.get(runId)
    if (existing !== undefined) return existing
    const filePath = sagaFileFor(this.storeDir, runId)
    const file = new AtomicJsonFile<SagaRunFile>(
      filePath,
      (raw): SagaRunFile => {
        if (!isRecord(raw) || !isId(raw.runId, 'srun') || raw.runId !== runId || !Array.isArray(raw.steps)) {
          throw new SelfImpulseError('INVALID_INPUT', `saga file for ${runId} is malformed`)
        }
        const steps = raw.steps.map((step, i) => validateSagaStep(step, `saga file ${runId} step[${i}]`))
        const ords = steps.map((s) => s.ord)
        for (let i = 1; i < ords.length; i++) {
          if (ords[i] <= ords[i - 1]) {
            throw new SelfImpulseError('INVALID_INPUT', `saga file for ${runId} has non-increasing ord at index ${i}`)
          }
        }
        return { runId, steps }
      },
      (): SagaRunFile => ({ runId, steps: [] })
    )
    this.files.set(runId, file)
    return file
  }

  /**
   * Register one saga step at the end of the run's saga.
   *
   * @param runId the sovereign run the step belongs to.
   * @param tool the forward tool name.
   * @param args JSON-safe arguments of the forward call.
   * @param compensation the reverse action, or `null` to declare the step
   *   a pure read. Reads are skipped by `compensate` and never block
   *   reversibility.
   * @returns the persisted step (`status: 'pending'`, `ord` increments).
   */
  async register(
    runId: RunId,
    tool: string,
    args: unknown,
    compensation: Compensation | null
  ): Promise<SagaStep> {
    if (!isId(runId, 'srun')) {
      throw new SelfImpulseError('INVALID_INPUT', 'register: runId must be an srun_ identifier')
    }
    const toolName = assertNonEmptyString(tool, 'tool', 128)
    const comp = compensation === null ? null : validateCompensation(compensation)
    const file = this.fileFor(runId)
    const created = await file.mutate((current): SagaRunFile => {
      const nextOrd = current.steps.reduce((max, s) => Math.max(max, s.ord), 0) + 1
      const step: SagaStep = {
        stepId: newId<SagaStepId>('sag'),
        runId,
        ord: nextOrd,
        tool: toolName,
        args,
        compensation: comp,
        status: 'pending',
        executedAt: null,
        compensatedAt: null
      }
      return { runId, steps: [...current.steps, step] }
    })
    const last = created.steps[created.steps.length - 1]
    if (last === undefined) {
      throw new SelfImpulseError('INTERNAL', 'saga register: mutation produced no step')
    }
    return last
  }

  /**
   * Register a mutation step — the strict form of `register` that refuses
   * a `null` compensation, so a side-effecting call can never silently
   * degrade the run's reversibility.
   */
  async registerMutation(
    runId: RunId,
    tool: string,
    args: unknown,
    compensation: Compensation
  ): Promise<SagaStep> {
    if (compensation === null || compensation === undefined) {
      throw new SelfImpulseError('INVALID_INPUT', 'registerMutation: a mutation requires a non-null compensation')
    }
    return this.register(runId, tool, args, validateCompensation(compensation))
  }

  /** All steps of a run in `ord` order. Unknown runs return `[]`. */
  async steps(runId: RunId): Promise<readonly SagaStep[]> {
    if (!isId(runId, 'srun')) {
      throw new SelfImpulseError('INVALID_INPUT', 'steps: runId must be an srun_ identifier')
    }
    const state = await this.fileFor(runId).read()
    return [...state.steps].sort((a, b) => a.ord - b.ord)
  }

  /**
   * Look a step up by id alone (used by the lossless-context pointer
   * resolver). Scans the saga store directory once, then serves from the
   * cached file handles. Returns `null` when the step does not exist.
   */
  async stepById(stepId: string): Promise<SagaStep | null> {
    if (!isId(stepId, 'sag')) {
      throw new SelfImpulseError('INVALID_INPUT', 'stepById: stepId must be a sag_ identifier')
    }
    const runIds = await this.knownRunIds()
    for (const runId of runIds) {
      const state = await this.fileFor(runId as RunId).read()
      const found = state.steps.find((s) => s.stepId === stepId)
      if (found !== undefined) return found
    }
    return null
  }

  /**
   * Every run that has a saga document on disk (step files present in the
   * saga directory). Reads are cached by the underlying `AtomicJsonFile`s.
   */
  private async knownRunIds(): Promise<string[]> {
    const dir = join(this.storeDir, 'saga')
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      return []
    }
    return names.filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -'.json'.length))
  }

  /** Load one step of a run; `null` when absent. */
  private async loadStep(runId: RunId, stepId: SagaStepId): Promise<SagaStep | null> {
    const state = await this.fileFor(runId).read()
    return state.steps.find((s) => s.stepId === stepId) ?? null
  }

  /**
   * Apply a validated transition to one step. `from` lists the statuses
   * the step must currently be in; anything else is an `INVALID_INPUT`
   * caller mistake. The mutation is persisted before the new step is
   * returned.
   */
  private async transition(
    runId: RunId,
    stepId: SagaStepId,
    from: readonly SagaStep['status'][],
    apply: (step: SagaStep) => SagaStep,
    action: string
  ): Promise<SagaStep> {
    if (!isId(runId, 'srun')) {
      throw new SelfImpulseError('INVALID_INPUT', `${action}: runId must be an srun_ identifier`)
    }
    if (!isId(stepId, 'sag')) {
      throw new SelfImpulseError('INVALID_INPUT', `${action}: stepId must be a sag_ identifier`)
    }
    const file = this.fileFor(runId)
    const next = await file.mutate((current): SagaRunFile => {
      const index = current.steps.findIndex((s) => s.stepId === stepId)
      if (index < 0) {
        throw new SelfImpulseError('NOT_FOUND', `${action}: step ${stepId} not found in run ${runId}`)
      }
      const step = current.steps[index]
      if (!from.includes(step.status)) {
        throw new SelfImpulseError('INVALID_INPUT', `${action}: step ${stepId} is ${step.status}, expected ${from.join(' or ')}`)
      }
      const steps = [...current.steps]
      steps[index] = apply(step)
      return { runId, steps }
    })
    const updated = next.steps.find((s) => s.stepId === stepId)
    if (updated === undefined) {
      throw new SelfImpulseError('INTERNAL', `${action}: mutated step disappeared`)
    }
    return updated
  }

  /** Mark the forward action as executed (`pending → executed`). */
  async markExecuted(runId: RunId, stepId: SagaStepId): Promise<SagaStep> {
    return this.transition(runId, stepId, ['pending'], (step) => ({ ...step, status: 'executed', executedAt: nowIso() }), 'markExecuted')
  }

  /** Mark the forward action as failed (`pending → failed`). */
  async markFailed(runId: RunId, stepId: SagaStepId): Promise<SagaStep> {
    return this.transition(runId, stepId, ['pending'], (step) => ({ ...step, status: 'failed' }), 'markFailed')
  }

  /** Mark the compensation as executed (`executed → compensated`). */
  async markCompensated(runId: RunId, stepId: SagaStepId): Promise<SagaStep> {
    return this.transition(
      runId,
      stepId,
      ['executed'],
      (step) => ({ ...step, status: 'compensated', compensatedAt: nowIso() }),
      'markCompensated'
    )
  }

  /** Skip a step that will never execute (`pending → skipped`). */
  async markSkipped(runId: RunId, stepId: SagaStepId): Promise<SagaStep> {
    return this.transition(runId, stepId, ['pending'], (step) => ({ ...step, status: 'skipped' }), 'markSkipped')
  }

  /**
   * The rollback timeline the Ctrl+Z surface renders: the run's steps in
   * `ord` order, whether the reverse chain is currently executable, and
   * the steps that block it with reasons.
   *
   * Reversibility rule: a mutation step (non-null compensation) blocks
   * reversibility only when its compensation is neither reentrant nor
   * still single-run — i.e. a non-reentrant compensation that has already
   * been consumed by an earlier rollback. Executed reads (null
   * compensation, declared pure at registration) never block. Failed,
   * pending and skipped steps have no forward effect to reverse.
   */
  async sagaView(runId: RunId): Promise<SagaView> {
    const steps = await this.steps(runId)
    const blockers: SagaView['blockers'] = []
    for (const step of steps) {
      if (step.compensation === null) continue
      if (step.status === 'compensated' && !step.compensation.reentrant) {
        blockers.push({
          stepId: step.stepId as SagaStepId,
          reason: 'non-reentrant compensation already applied'
        })
      }
    }
    return {
      runId,
      steps: [...steps],
      reversible: blockers.length === 0,
      blockers
    }
  }

  /**
   * Roll the run back: walk executed steps in REVERSE `ord`, invoking the
   * injected executor for each executed non-read step and marking it
   * compensated. Reads are skipped. Pending steps are marked skipped —
   * they will never execute once the saga is rolling back.
   *
   * Halt-on-failure policy: the first executor throw stops the walk. The
   * steps before the failure are compensated (each durably marked), the
   * steps after it remain `executed`, and the returned report names
   * exactly where the rollback halted. Calling `compensate` again resumes
   * where it stopped — already-compensated steps are never revisited.
   *
   * Compensating a run with no saga document is a successful no-op.
   */
  async compensate(runId: RunId, executor: SagaExecutor): Promise<SagaCompensationReport> {
    if (!isId(runId, 'srun')) {
      throw new SelfImpulseError('INVALID_INPUT', 'compensate: runId must be an srun_ identifier')
    }
    if (typeof executor !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'compensate: executor must be a function')
    }
    // Phase 0: retire still-pending steps — they will never run.
    const skippedPending: SagaStep[] = []
    const before = await this.fileFor(runId).mutate((current): SagaRunFile => {
      const steps = current.steps.map((step): SagaStep => {
        if (step.status === 'pending') {
          const skipped = { ...step, status: 'skipped' as const }
          skippedPending.push(skipped)
          return skipped
        }
        return step
      })
      return { runId, steps }
    })
    const executed = before.steps
      .filter((s): s is SagaStep => s.status === 'executed')
      .sort((a, b) => b.ord - a.ord)
    const compensated: SagaStep[] = []
    const skippedReads: SagaStep[] = []
    const haltedRemaining: SagaStep[] = []
    let haltedOn: SagaStepId | null = null
    let error: SagaCompensationReport['error'] = null
    let halted = false
    for (const step of executed) {
      if (halted) {
        // The walk stopped before reaching this step — it stays executed
        // and the report accounts for it as remaining work.
        haltedRemaining.push(step)
        continue
      }
      if (step.compensation === null) {
        skippedReads.push(step)
        continue
      }
      try {
        await executor(step.compensation, step)
      } catch (e) {
        halted = true
        haltedOn = step.stepId as SagaStepId
        error = toSerializedError(e)
        haltedRemaining.push(step)
        continue
      }
      compensated.push(await this.markCompensated(runId, step.stepId as SagaStepId))
    }
    return {
      runId,
      compensated,
      skippedReads,
      skippedPending,
      haltedRemaining,
      haltedOn,
      error,
      complete: haltedOn === null
    }
  }

  /**
   * Ctrl+Z semantics: run `compensate`, then append a `human_decision`
   * frame to the run's journal recording what the undo did (including
   * partial rollbacks — an aborted Ctrl+Z is itself an audited decision).
   * The frame is the durable proof that the rollback was human-initiated.
   */
  async undo(
    runId: RunId,
    executor: SagaExecutor,
    journal: JournalWriter
  ): Promise<{ report: SagaCompensationReport; frame: JournalFrame }> {
    if (typeof journal?.appendOne !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'undo: a JournalWriter for the run is required')
    }
    const report = await this.compensate(runId, executor)
    const frame = await journal.appendOne({
      runId,
      coworkerId: null,
      kind: 'human_decision',
      body: {
        decision: 'undo',
        runId,
        compensated: report.compensated.length,
        skippedReads: report.skippedReads.length,
        skippedPending: report.skippedPending.length,
        haltedOn: report.haltedOn,
        complete: report.complete,
        at: nowIso()
      }
    })
    return { report, frame }
  }
}
