/**
 * Dead-letter queue — terminal parking lot for exhausted work, with replay.
 *
 * When a step exhausts its retry budget (or fails permanently but is still
 * worth keeping), it lands here instead of being dropped. Each entry keeps the
 * original payload, error and taxonomy class plus a replay schedule. Entries
 * that reach their attempt cap stay pending but quarantined so operations can
 * inspect and deliberately re-enable them.
 */

import {
  DEAD_LETTER_SOURCES,
  DEAD_LETTER_STATUSES,
  FAILURE_CLASSES,
} from '../shared/domainConstants'
import type { DeadLetterSource, DeadLetterStatus, FailureClass } from '../shared/domainConstants'
import { classifyFailure, isFailureClass, retryPolicyFor } from './failure-taxonomy'
import { backoffDelayMs } from './retry'
import { currentTime, reliabilityRepositories } from './types'
import type { DeadLetterEntryRow } from './types'
import { domainError, err, ok } from './types'
import type { DomainError, Result } from './types'

/** Default replay budget when the caller does not specify one. */
export const DEAD_LETTER_DEFAULT_MAX_ATTEMPTS = 5
/** Default page size for list(). */
export const DEAD_LETTER_DEFAULT_LIMIT = 50
/** A replaying row stuck longer than this may be taken over. */
export const DEAD_LETTER_REPLAY_STALE_MS = 5 * 60_000

const ERROR_TEXT_MAX = 4_000

export interface DeadLetterView {
  readonly id: string
  readonly source: DeadLetterSource
  readonly subjectRef: string
  readonly payload: Record<string, unknown>
  readonly errorText: string
  readonly errorClass: FailureClass
  readonly attempts: number
  readonly maxAttempts: number
  readonly status: DeadLetterStatus
  readonly nextRetryAt: number | null
  readonly lastAttemptAt: number | null
  readonly resolvedAt: number | null
  readonly createdAt: number
}

export interface DeadLetterStats {
  readonly pending: number
  readonly resolved: number
  readonly discarded: number
  readonly bySource: Record<string, number>
  readonly oldestPendingAgeMs: number
}

export interface DeadLetterListFilter {
  readonly status?: DeadLetterStatus
  readonly source?: DeadLetterSource
  readonly limit?: number
}

function isDeadLetterStatus(value: string): value is DeadLetterStatus {
  return (DEAD_LETTER_STATUSES as readonly string[]).includes(value)
}

function isDeadLetterSource(value: unknown): value is DeadLetterSource {
  return typeof value === 'string' && (DEAD_LETTER_SOURCES as readonly string[]).includes(value)
}

function toView(row: DeadLetterEntryRow): DeadLetterView {
  let payload: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(row.payloadJson)
    if (typeof parsed === 'object' && parsed !== null) payload = parsed as Record<string, unknown>
  } catch {
    // Unreadable payload degrades to empty so the entry stays replayable.
  }
  return {
    id: row.id,
    source: isDeadLetterSource(row.source) ? row.source : 'run_step',
    subjectRef: row.subjectRef,
    payload,
    errorText: row.errorText,
    errorClass: isFailureClass(row.errorClass) ? row.errorClass : 'unknown',
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    status: isDeadLetterStatus(row.status) ? row.status : 'pending',
    nextRetryAt: row.nextRetryAt,
    lastAttemptAt: row.lastAttemptAt,
    resolvedAt: row.resolvedAt,
    createdAt: row.createdAt,
  }
}

function truncate(text: string): string {
  return text.length <= ERROR_TEXT_MAX ? text : `${text.slice(0, ERROR_TEXT_MAX - 1)}…`
}

interface EnqueueInput {
  source: DeadLetterSource
  subjectRef: string
  payload: Record<string, unknown>
  errorText: string
  errorClass?: FailureClass
  maxAttempts?: number
}

/**
 * Validate the externally reachable enqueue input; returns a readable issue
 * string or null when the input is acceptable.
 */
function validateEnqueue(input: EnqueueInput): string | null {
  if (input === null || typeof input !== 'object') return 'input: expected an object'
  if (!isDeadLetterSource(input.source)) return `source: expected one of ${DEAD_LETTER_SOURCES.join(', ')}`
  if (typeof input.subjectRef !== 'string' || input.subjectRef.length < 1 || input.subjectRef.length > 256) {
    return 'subjectRef: must be 1-256 characters'
  }
  if (input.payload === null || typeof input.payload !== 'object' || Array.isArray(input.payload)) {
    return 'payload: expected an object'
  }
  if (typeof input.errorText !== 'string' || input.errorText.length < 1 || input.errorText.length > ERROR_TEXT_MAX) {
    return 'errorText: must be 1-4000 characters'
  }
  if (input.errorClass !== undefined && !(FAILURE_CLASSES as readonly string[]).includes(input.errorClass)) {
    return 'errorClass: unknown failure class'
  }
  if (
    input.maxAttempts !== undefined &&
    (!Number.isInteger(input.maxAttempts) || input.maxAttempts < 1 || input.maxAttempts > 50)
  ) {
    return 'maxAttempts: must be an integer between 1 and 50'
  }
  return null
}

/**
 * Mark a row replaying, run the executor against its payload, then settle the
 * row as resolved, failed (retry scheduled) or exhausted (attempt cap reached;
 * the row stays pending with a quarantine marker).
 */
async function runReplayAttempt(
  row: DeadLetterEntryRow,
  executor: (payload: Record<string, unknown>) => Promise<Result<unknown, DomainError>>,
): Promise<'resolved' | 'failed' | 'exhausted'> {
  const repo = reliabilityRepositories().deadLetters
  await repo.update(row.id, { status: 'replaying', lastAttemptAt: currentTime() })

  let outcome: Result<unknown, DomainError>
  try {
    outcome = await executor(toView(row).payload)
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown)
    outcome = err(domainError('INTERNAL', message, { retryable: true }))
  }

  if (outcome.ok) {
    await repo.update(row.id, {
      status: 'resolved',
      resolvedAt: currentTime(),
      attempts: row.attempts + 1,
    })
    return 'resolved'
  }

  const failureClass = classifyFailure(outcome.error)
  const policy = retryPolicyFor(failureClass)
  const attempts = row.attempts + 1
  const exhausted = attempts >= row.maxAttempts
  await repo.update(row.id, {
    status: 'pending',
    attempts,
    errorClass: failureClass,
    errorText: truncate(
      exhausted ? `DEAD_LETTER_EXHAUSTED: ${outcome.error.message}` : outcome.error.message,
    ),
    nextRetryAt: exhausted
      ? row.nextRetryAt
      : currentTime() + backoffDelayMs(attempts, policy.baseDelayMs, policy.maxDelayMs),
  })
  return exhausted ? 'exhausted' : 'failed'
}

export const deadLetter = {
  /** Park a failed unit of work and schedule its first replay with backoff. */
  async enqueue(input: EnqueueInput): Promise<Result<DeadLetterView>> {
    const issue = validateEnqueue(input)
    if (issue !== null) return err(domainError('INVALID_INPUT', `Dead-letter enqueue rejected: ${issue}`))

    const failureClass: FailureClass = input.errorClass ?? classifyFailure(input.errorText)
    const policy = retryPolicyFor(failureClass)
    try {
      const created = await reliabilityRepositories().deadLetters.create({
        source: input.source,
        subjectRef: input.subjectRef,
        payloadJson: JSON.stringify(input.payload),
        errorText: truncate(input.errorText),
        errorClass: failureClass,
        attempts: 0,
        maxAttempts: input.maxAttempts ?? DEAD_LETTER_DEFAULT_MAX_ATTEMPTS,
        status: 'pending',
        nextRetryAt: currentTime() + backoffDelayMs(1, policy.baseDelayMs, policy.maxDelayMs),
        lastAttemptAt: null,
        resolvedAt: null,
      })
      return ok(toView(created))
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      return err(domainError('INTERNAL', `Dead-letter enqueue failed: ${message}`, { retryable: true }))
    }
  },

  /** List entries matching a filter, newest first. */
  async list(filter?: DeadLetterListFilter): Promise<Result<DeadLetterView[]>> {
    const limit =
      typeof filter?.limit === 'number' && Number.isFinite(filter.limit)
        ? Math.min(500, Math.max(1, Math.floor(filter.limit)))
        : DEAD_LETTER_DEFAULT_LIMIT
    if (filter?.status !== undefined && !isDeadLetterStatus(filter.status)) {
      return err(domainError('INVALID_INPUT', `Unknown dead-letter status '${filter.status}'.`, {
        details: { status: filter.status },
      }))
    }
    if (filter?.source !== undefined && !isDeadLetterSource(filter.source)) {
      return err(domainError('INVALID_INPUT', `Unknown dead-letter source '${filter.source}'.`, {
        details: { source: filter.source },
      }))
    }
    try {
      const rows = await reliabilityRepositories().deadLetters.list({
        status: filter?.status,
        source: filter?.source,
        limit,
      })
      return ok(rows.map(toView))
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      return err(domainError('INTERNAL', `Dead-letter list failed: ${message}`, { retryable: true }))
    }
  },

  /**
   * Replay one entry through `executor`. A fresh replaying row is refused; a
   * stale one may be taken over after a crash.
   */
  async replay(
    id: string,
    executor: (payload: Record<string, unknown>) => Promise<Result<unknown, DomainError>>,
  ): Promise<Result<{ replayed: boolean; outcome: string }>> {
    if (typeof id !== 'string' || id.length === 0) {
      return err(domainError('INVALID_INPUT', 'Dead-letter id must be a non-empty string.', { details: { field: 'id' } }))
    }
    try {
      const row = await reliabilityRepositories().deadLetters.findById(id)
      if (row === null) {
        return err(domainError('NOT_FOUND', `Dead-letter entry '${id}' was not found.`, { details: { id } }))
      }
      if (row.status === 'resolved') return ok({ replayed: false, outcome: 'already_resolved' })
      if (row.status === 'discarded') {
        return err(
          domainError('INVALID_INPUT', `Dead-letter entry '${id}' was discarded; re-enqueue it to replay.`, {
            details: { id },
          }),
        )
      }
      if (row.status === 'replaying') {
        const staleMs = row.lastAttemptAt !== null ? currentTime() - row.lastAttemptAt : Infinity
        if (staleMs < DEAD_LETTER_REPLAY_STALE_MS) {
          return err(domainError('INVALID_INPUT', `Dead-letter entry '${id}' is already replaying.`, { details: { id } }))
        }
      }

      const result = await runReplayAttempt(row, executor)
      return ok({ replayed: true, outcome: result })
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      return err(domainError('INTERNAL', `Dead-letter replay failed: ${message}`, { retryable: true }))
    }
  },

  /** Terminal discard with a reason; the row is kept with status discarded. */
  async discard(id: string, reason: string): Promise<Result<DeadLetterView>> {
    if (typeof id !== 'string' || id.length === 0) {
      return err(domainError('INVALID_INPUT', 'Dead-letter id must be a non-empty string.', { details: { field: 'id' } }))
    }
    if (typeof reason !== 'string' || reason.length === 0) {
      return err(domainError('INVALID_INPUT', 'Discard reason must be a non-empty string.', { details: { field: 'reason' } }))
    }
    try {
      const repo = reliabilityRepositories().deadLetters
      const row = await repo.findById(id)
      if (row === null) {
        return err(domainError('NOT_FOUND', `Dead-letter entry '${id}' was not found.`, { details: { id } }))
      }
      if (row.status === 'resolved') {
        return err(domainError('INVALID_INPUT', `Dead-letter entry '${id}' already resolved; nothing to discard.`, {
          details: { id },
        }))
      }
      const updated = await repo.update(id, {
        status: 'discarded',
        errorText: truncate(`${row.errorText} | discarded: ${reason}`),
      })
      return ok(toView(updated))
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      return err(domainError('INTERNAL', `Dead-letter discard failed: ${message}`, { retryable: true }))
    }
  },

  /** Queue depth by status and source for dashboards. */
  async stats(): Promise<Result<DeadLetterStats>> {
    try {
      const repo = reliabilityRepositories().deadLetters
      const grouped = await repo.countByStatus()
      const oldest = await repo.oldestPending()
      return ok({
        pending: grouped.pending ?? 0,
        resolved: grouped.resolved ?? 0,
        discarded: grouped.discarded ?? 0,
        bySource: await repo.countPendingBySource(),
        oldestPendingAgeMs: oldest !== null ? currentTime() - oldest.createdAt : 0,
      })
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      return err(domainError('INTERNAL', `Dead-letter stats failed: ${message}`, { retryable: true }))
    }
  },

  /**
   * Batch path for the scheduler: every pending, due, not-yet-exhausted entry
   * goes through the executor. Exhausted rows are skipped and stay quarantined.
   */
  async processDue(
    limit: number,
    executor: (entry: DeadLetterView) => Promise<Result<unknown, DomainError>>,
  ): Promise<Result<{ processed: number; resolved: number; deferred: number }>> {
    const safeLimit = Number.isFinite(limit) ? Math.min(200, Math.max(1, Math.floor(limit))) : 10
    try {
      const due = await reliabilityRepositories().deadLetters.findDue(currentTime(), safeLimit)
      let processed = 0
      let resolved = 0
      let deferred = 0
      for (const row of due) {
        if (row.attempts >= row.maxAttempts) continue
        const view = toView(row)
        const outcome = await runReplayAttempt(row, (payload) => executor({ ...view, payload }))
        processed += 1
        if (outcome === 'resolved') resolved += 1
        else deferred += 1
      }
      return ok({ processed, resolved, deferred })
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      return err(domainError('INTERNAL', `Dead-letter processDue failed: ${message}`, { retryable: true }))
    }
  },
} as const
