/**
 * SelfImpulse — the batch action inspector.
 *
 * Every multi-step GUI batch is inspected *upfront, as a whole*: the
 * inspector classifies each step's consequence, decides where the engine
 * must pause mid-batch (before any irreversible step, or when a batch
 * accumulates too many reversible mutations), and records the verdict
 * with the reasoning so the audit trail explains the pause points.
 *
 * At execution time each step is additionally gated by the injected
 * policy port — the kernel's `allow / ask / block` — so a batch that was
 * cleared upfront can still be stopped by a policy that changed.
 */
import { SelfImpulseError, newId } from '../sovereign-support/contracts'
import type { A11yBatch, A11yStep } from '@shared/sovereign'
import { AtomicJsonFile } from '../sovereign-support/atomic-json'
import { nowIso } from '../sovereign-support/fs-utils'
import type { A11yElement } from '@shared/sovereign'
import { elementByRef } from './tree'

// ---------------------------------------------------------------------------
// The policy seam
// ---------------------------------------------------------------------------

/** The per-step gate the kernel provides (allow / ask / block). */
export interface BatchPolicyPort {
  /** Gate one step; `ask` pauses before it, `block` refuses the batch. */
  gate(step: A11yStep): Promise<'allow' | 'ask' | 'block'>
}

/** A no-op policy that allows everything — for tests and local mode. */
export class AllowAllPolicy implements BatchPolicyPort {
  async gate(_step: A11yStep): Promise<'allow'> {
    void _step
    return 'allow'
  }
}

/** Inspection options. */
export interface BatchInspectOptions {
  /** Reversible mutations tolerated in one batch before a pause. */
  reversibleMutationBudget?: number
}

// ---------------------------------------------------------------------------
// Upfront inspection
// ---------------------------------------------------------------------------

/** The inspection outcome for a batch, before anything executes. */
export interface BatchInspection {
  verdict: 'allow' | 'ask' | 'block'
  /** Step indices the engine must pause before executing. */
  pauseBefore: number[]
  /** Human-readable reasoning, one line per decision input. */
  detail: string
}

/**
 * Inspect a whole batch upfront: classify consequences, find the pause
 * points, decide the verdict.
 *
 * - any `block` from the policy port → verdict `block`;
 * - a pause before any step → verdict `ask`;
 * - pause points are: before every irreversible step, and after the
 *   reversible-mutation budget is exhausted;
 * - an empty batch is refused (`INVALID_INPUT`).
 */
export async function inspectBatch(
  steps: readonly A11yStep[],
  policy: BatchPolicyPort,
  options: BatchInspectOptions = {}
): Promise<BatchInspection> {
  if (steps.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'batch inspector: a batch needs at least one step')
  }
  const mutationBudget = options.reversibleMutationBudget ?? 3

  const pauseBefore: number[] = []
  const reasons: string[] = []
  let mutations = 0
  let blocked = false

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]
    const gate = await policy.gate(step)
    if (gate === 'block') {
      blocked = true
      reasons.push(`step ${i} (${step.action} on ${step.elementRef}) blocked by policy`)
      continue
    }
    if (step.consequence === 'irreversible') {
      pauseBefore.push(i)
      reasons.push(`step ${i} is irreversible (${step.action} on ${step.elementRef}); pausing before it`)
      mutations = 0 // a pause resets the accumulation window.
      continue
    }
    if (gate === 'ask') {
      pauseBefore.push(i)
      reasons.push(`step ${i} requires an ask; pausing before it`)
      continue
    }
    if (step.consequence === 'reversible') {
      mutations += 1
      if (mutations > mutationBudget) {
        pauseBefore.push(i)
        reasons.push(`batch exceeded ${mutationBudget} reversible mutations; pausing before step ${i}`)
        mutations = 0
      }
    }
  }

  const verdict: BatchInspection['verdict'] = blocked ? 'block' : pauseBefore.length > 0 ? 'ask' : 'allow'
  const detail =
    verdict === 'block'
      ? `batch refused: ${reasons.join('; ')}`
      : pauseBefore.length > 0
        ? `batch needs confirmation: ${reasons.join('; ')}`
        : `all ${steps.length} steps are read-only or within the reversible budget (≤ ${mutationBudget})`
  return { verdict, pauseBefore, detail }
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

/** The persisted batch record file. */
interface BatchStateFile {
  batches: A11yBatch[]
}

const EMPTY_BATCH_STATE: BatchStateFile = { batches: [] }

/**
 * The batch ledger: records every inspected batch with its verdict and
 * pause points, so the review queue can show *why* a batch paused.
 */
export class BatchLedger {
  private readonly file: AtomicJsonFile<BatchStateFile>

  constructor(storeDir: string) {
    this.file = new AtomicJsonFile<BatchStateFile>(
      `${storeDir}/a11y-batches.json`,
      (raw: unknown): BatchStateFile => {
        if (typeof raw !== 'object' || raw === null || !Array.isArray((raw as BatchStateFile).batches)) {
          throw new SelfImpulseError('INVALID_INPUT', 'batch ledger state is malformed')
        }
        return raw as BatchStateFile
      },
      (): BatchStateFile => ({ ...EMPTY_BATCH_STATE, batches: [] })
    )
  }

  /** Record an inspected batch. */
  async record(
    steps: readonly A11yStep[],
    inspection: BatchInspection,
    runId: string | null
  ): Promise<A11yBatch> {
    const batch: A11yBatch = {
      id: newId('bat'),
      runId,
      steps: steps.map((s) => ({ ...s })),
      inspection: {
        verdict: inspection.verdict,
        pauseBefore: [...inspection.pauseBefore],
        detail: inspection.detail
      },
      createdAt: nowIso()
    }
    await this.file.mutate((current: BatchStateFile): BatchStateFile => ({
      batches: [...current.batches, batch].slice(-500)
    }))
    return batch
  }

  /** Recent batches, newest first. */
  async list(limit = 50): Promise<A11yBatch[]> {
    const state = await this.file.read()
    return [...state.batches].reverse().slice(0, Math.max(1, limit))
  }
}

// ---------------------------------------------------------------------------
// Mid-batch execution cursor
// ---------------------------------------------------------------------------

/** Where a batch execution stopped and what remains. */
export interface BatchCursor {
  batchId: string
  /** Index of the next step to run (equals steps.length when done). */
  nextIndex: number
  /** Pause points already cleared by approvals. */
  clearedPauses: number[]
  done: boolean
}

/** Compute the cursor for a batch that just paused at `pausedAt`. */
export function cursorAfterPause(
  batch: A11yBatch,
  pausedAt: number,
  clearedPauses: readonly number[] = []
): BatchCursor {
  if (pausedAt < 0 || pausedAt >= batch.steps.length) {
    throw new SelfImpulseError('INVALID_INPUT', `cursor: pause index ${pausedAt} outside batch`)
  }
  return {
    batchId: batch.id,
    nextIndex: pausedAt,
    clearedPauses: [...clearedPauses],
    done: false
  }
}

/** Whether a step at `index` may run given the pause points and approvals. */
export function mayExecuteAt(batch: A11yBatch, cursor: BatchCursor, index: number): boolean {
  if (index < 0 || index >= batch.steps.length) return false
  if (index < cursor.nextIndex) return false
  if (batch.inspection.pauseBefore.includes(index)) {
    return cursor.clearedPauses.includes(index)
  }
  return true
}

/** Advance the cursor after a successful step. */
export function advanceCursor(batch: A11yBatch, cursor: BatchCursor): BatchCursor {
  const next = cursor.nextIndex + 1
  return {
    batchId: cursor.batchId,
    nextIndex: next,
    clearedPauses: cursor.clearedPauses.filter((p) => p >= next),
    done: next >= batch.steps.length
  }
}

/** Validate a step list against the tree it was planned on. */
export function assertStepsResolvable(steps: readonly A11yStep[], elements: readonly A11yElement[]): void {
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]
    const el = elementByRef(elements, step.elementRef)
    if (!el.actions.includes(step.action)) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `batch step ${i}: element ${step.elementRef} does not expose action '${step.action}'`
      )
    }
  }
}
