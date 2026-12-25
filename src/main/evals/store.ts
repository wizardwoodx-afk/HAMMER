/**
 * SelfImpulse — evals: the event-sourced run store.
 *
 * Every recorded eval run is an event on the `eval-runs` log of the
 * event-sourced file store (the source of truth), mirrored into a JSON
 * document (`{ runs: Record<runId, run> }`) that the read paths serve from.
 * The mirror is a *healable cache*: on construction the whole log is
 * replayed and the mirror rewritten whenever it drifted.
 *
 * The store is deliberately narrow: it records, indexes and lists run
 * records. Scoring, receipts and reporting live in the runner and the
 * reporter — this file owns durability only.
 */

import {
  isId,
  SelfImpulseError,
  stableStringify
} from '@shared/contracts'
import { EventSourcedStore, storeFilesFor, type WalEvent } from '../eventSourced/eventSourced'
import { assertEvalRunId, assertScenarioId, validateEvalRunRecord } from './validation'
import { emptyEvalsFileState, validateEvalsFileState } from './validation'
import type { EvalRunId, EvalRunRecord, EvalsFileState } from './types'

// ---------------------------------------------------------------------------
// Stream & event kinds
// ---------------------------------------------------------------------------

/** The store name (and log stream) holding every recorded eval run. */
export const EVAL_RUNS_STREAM = 'eval-runs'

/** The record event kind on the stream: a full run record body. */
export const EVAL_RUN_RECORDED_KIND = 'eval-run-recorded'

/** Follow-up event kind: the run's receipt was appended. */
export const EVAL_RUN_RECEIPTED_KIND = 'eval-run-receipted'

/** Default listing limit. */
export const EVAL_LIST_DEFAULT_LIMIT = 200

/** Maximum listing limit. */
export const EVAL_LIST_MAX_LIMIT = 1000

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

/** Filters every run-listing method accepts. */
export interface EvalRunFilter {
  scenarioId?: string
  /** `cwk_…` coworker id; validated with the shared shape check. */
  coworkerId?: string
  /** Restrict to passed/failed runs (`passed` false includes error runs). */
  passed?: boolean
  /** Restrict to a run status. */
  status?: EvalRunRecord['status']
  /**
   * Maximum records returned. The listing is chronological; a limit keeps
   * the *newest* records (the most recent history), never the oldest.
   */
  limit?: number
}

/** Clone a record for egress (callers never alias store state). */
function cloneRecord(record: EvalRunRecord): EvalRunRecord {
  return {
    ...record,
    toolCalls: record.toolCalls.map((call) => ({ ...call })),
    verdicts: record.verdicts.map((verdict) => ({ ...verdict })),
    usage: { ...record.usage },
    error: record.error === null ? null : { ...record.error }
  }
}

/** Validate filter inputs; throws `INVALID_INPUT` on malformed values. */
function assertFilter(filter: EvalRunFilter): void {
  if (filter.scenarioId !== undefined) assertScenarioId(filter.scenarioId)
  if (filter.coworkerId !== undefined && !isId(filter.coworkerId, 'cwk')) {
    throw new SelfImpulseError('INVALID_INPUT', 'coworkerId filter must be a cwk_ id', {
      details: { coworkerId: filter.coworkerId }
    })
  }
  if (
    filter.limit !== undefined &&
    (!Number.isInteger(filter.limit) || filter.limit < 1 || filter.limit > EVAL_LIST_MAX_LIMIT)
  ) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `limit must be an integer between 1 and ${EVAL_LIST_MAX_LIMIT}`
    )
  }
  if (filter.status !== undefined && filter.status !== 'completed' && filter.status !== 'error') {
    throw new SelfImpulseError('INVALID_INPUT', "status filter must be 'completed' or 'error'")
  }
}

// ---------------------------------------------------------------------------
// EvalStore
// ---------------------------------------------------------------------------

/**
 * The durable eval run store: event log first, atomic mirror second, both
 * healed from the log on boot. Construct with the directory runs persist
 * under; await `ready()` (or any method — they all await the boot replay)
 * before reading after construction.
 */
export class EvalStore extends EventSourcedStore<EvalsFileState> {
  constructor(opts: { dir: string; now?: () => number }) {
    if (!opts || typeof opts.dir !== 'string' || opts.dir.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'EvalStore requires a directory')
    }
    const files = storeFilesFor(opts.dir, EVAL_RUNS_STREAM)
    super({
      logPath: files.logPath,
      snapshotPath: files.snapshotPath,
      fallback: emptyEvalsFileState,
      validateSnapshot: validateEvalsFileState,
      now: opts.now ?? Date.now
    })
  }

  protected get storeName(): string {
    return 'eval-runs'
  }

  /**
   * Apply one durable event. Replay and live commits share this reducer, so
   * a replayed run map is identical to the live one. A receipt event is
   * idempotent: a second receipt for the same run keeps the first, so a
   * crash between the log append and the mirror write can never wedge the
   * boot replay.
   */
  protected applyEvent(state: EvalsFileState, event: WalEvent): EvalsFileState {
    const body = event.body
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new SelfImpulseError(
        'STORAGE_CORRUPT',
        `eval-runs event body is not an object (kind '${event.kind}')`
      )
    }
    const record = body as Record<string, unknown>
    switch (event.kind) {
      case EVAL_RUN_RECORDED_KIND: {
        const run = validateEvalRunRecord(record.run)
        return { runs: { ...state.runs, [run.id]: run } }
      }
      case EVAL_RUN_RECEIPTED_KIND: {
        const runId = record.runId
        const receiptId = record.receiptId
        if (typeof runId !== 'string' || typeof receiptId !== 'string') {
          throw new SelfImpulseError(
            'STORAGE_CORRUPT',
            'eval-run-receipted event must carry string runId and receiptId'
          )
        }
        const existing = state.runs[runId]
        if (!existing) {
          throw new SelfImpulseError(
            'STORAGE_CORRUPT',
            `eval-run-receipted event for unknown run ${runId}`
          )
        }
        if (existing.receiptId !== null) return state
        return { runs: { ...state.runs, [runId]: { ...existing, receiptId } } }
      }
      default:
        throw new SelfImpulseError(
          'STORAGE_CORRUPT',
          `unknown eval-runs event kind '${event.kind}'`
        )
    }
  }

  /**
   * Durably record one run: append the full record to the event log (the
   * source of truth), then mirror it. Returns an egress clone.
   */
  async record(run: EvalRunRecord): Promise<EvalRunRecord> {
    const validated = validateEvalRunRecord(run)
    assertEvalRunId(validated.id)
    await this.commit(EVAL_RUN_RECORDED_KIND, { run: validated })
    return cloneRecord(validated)
  }

  /**
   * Attach the receipt id to a recorded run (the runner appends the receipt
   * after the record itself is durable). Throws `NOT_FOUND` for an unknown
   * run and `CONFLICT` when a receipt is already attached.
   */
  async attachReceipt(runId: EvalRunId, receiptId: string): Promise<EvalRunRecord> {
    assertEvalRunId(runId)
    if (typeof receiptId !== 'string' || !/^rct_[0-9a-z]{10,32}$/.test(receiptId)) {
      throw new SelfImpulseError('INVALID_INPUT', 'receiptId must be an rct_ id', {
        details: { receiptId }
      })
    }
    const existing = await this.view((state) => state.runs[runId] ?? null)
    if (!existing) {
      throw new SelfImpulseError('NOT_FOUND', `run ${runId} was never recorded`)
    }
    if (existing.receiptId !== null) {
      throw new SelfImpulseError(
        'CONFLICT',
        `run ${runId} already carries receipt ${existing.receiptId}`
      )
    }
    await this.commit(EVAL_RUN_RECEIPTED_KIND, { runId, receiptId })
    const updated = await this.view((state) => state.runs[runId] ?? null)
    if (!updated) {
      throw new SelfImpulseError('NOT_FOUND', `run ${runId} disappeared mid-attach`)
    }
    return cloneRecord(updated)
  }

  /** One run by id, or null for an unknown (well-formed) id. */
  async get(runId: EvalRunId): Promise<EvalRunRecord | null> {
    assertEvalRunId(runId)
    const record = await this.view((state) => state.runs[runId] ?? null)
    return record === null ? null : cloneRecord(record)
  }

  /**
   * Runs matching the filter, in chronological order (by `startedAt`, then
   * by id — both minted time-sortable). A `limit` keeps the newest records:
   * the most recent history, which is what report dashboards and flakiness
   * windows want.
   */
  async list(filter: EvalRunFilter = {}): Promise<EvalRunRecord[]> {
    assertFilter(filter)
    const all = await this.view((state) =>
      Object.values(state.runs)
        .filter((record) => matches(record, filter))
        .sort(compareChronological)
    )
    const limit = filter.limit ?? EVAL_LIST_DEFAULT_LIMIT
    const kept = all.length > limit ? all.slice(all.length - limit) : all
    return kept.map(cloneRecord)
  }

  /** Every run of one scenario, in chronological order. */
  async runsForScenario(scenarioId: string): Promise<EvalRunRecord[]> {
    assertScenarioId(scenarioId)
    const runs = await this.view((state) =>
      Object.values(state.runs)
        .filter((record) => record.scenarioId === scenarioId)
        .sort(compareChronological)
    )
    return runs.map(cloneRecord)
  }

  /** Distinct scenario ids that have at least one run, sorted. */
  async scenarioIds(): Promise<string[]> {
    return this.view((state) => {
      const ids = new Set<string>()
      for (const record of Object.values(state.runs)) ids.add(record.scenarioId)
      return [...ids].sort()
    })
  }

  /** Number of recorded runs (the mirror size; cheap). */
  async count(): Promise<number> {
    return this.view((state) => Object.keys(state.runs).length)
  }

  /**
   * The stable text of the mirror document (diagnostics and tests: proves
   * replay reproduces the live projection exactly).
   */
  async mirrorText(): Promise<string> {
    return this.view((state) => stableStringify(state))
  }
}

/** Chronological order: by start time, then by the time-sortable id. */
function compareChronological(a: EvalRunRecord, b: EvalRunRecord): number {
  if (a.startedAt !== b.startedAt) return a.startedAt < b.startedAt ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** Does one record satisfy the filter's predicate fields? */
function matches(record: EvalRunRecord, filter: EvalRunFilter): boolean {
  if (filter.scenarioId !== undefined && record.scenarioId !== filter.scenarioId) return false
  if (filter.coworkerId !== undefined && record.coworkerId !== filter.coworkerId) return false
  if (filter.status !== undefined && record.status !== filter.status) return false
  if (filter.passed !== undefined && record.passed !== filter.passed) return false
  return true
}
