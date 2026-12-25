/**
 * Idempotency ledger — dedupe keys for tool calls and side-effecting work.
 *
 * One row per key holds the committed result so a retried call replays the
 * stored value instead of re-executing. A succeeded record replays verbatim;
 * a failed record is never auto-replayed; an in-flight record is either waited
 * on (fresh lease) or taken over with a compare-and-set (expired lease). A
 * request-hash mismatch on an existing key is always a conflict.
 */

import { currentTime, reliabilityRepositories } from './types'
import type { IdempotencyRecordRow } from './types'
import { domainError, err, ok } from './types'
import type { DomainError, Result } from './types'
import type { IdempotencyStatus } from '../shared/domainConstants'

/** Default record lifetime (24h). */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1_000
/** How long an in-flight lease is honored before takeover is allowed. */
export const IDEMPOTENCY_LOCK_TTL_MS = 30_000
/** Attempt cap after which a poison key is marked failed instead of taken over. */
export const IDEMPOTENCY_MAX_ATTEMPTS = 8

const HASH_REDACT_LENGTH = 12

/** Read-only inspection view; never carries the stored value. */
export interface IdempotencyView {
  readonly key: string
  readonly scope: string
  readonly status: IdempotencyStatus
  readonly attempts: number
  readonly lockedAt: number
  readonly expiresAt: number
  readonly hasResult: boolean
}

export interface IdempotencyOptions {
  /** Record lifetime override in milliseconds. */
  readonly ttlMs?: number
}

function invalidInput(message: string, field: string): DomainError {
  return domainError('INVALID_INPUT', message, { details: { field } })
}

function redactHash(hash: string): string {
  if (hash.length <= HASH_REDACT_LENGTH) return hash
  return `${hash.slice(0, HASH_REDACT_LENGTH)}…`
}

function isUniqueViolation(thrown: unknown): boolean {
  return typeof thrown === 'object' && thrown !== null && (thrown as { code?: unknown }).code === 'P2002'
}

function toView(row: IdempotencyRecordRow): IdempotencyView {
  const status: IdempotencyStatus =
    row.status === 'succeeded' || row.status === 'failed' ? row.status : 'in_flight'
  return {
    key: row.key,
    scope: row.scope,
    status,
    attempts: row.attempts,
    lockedAt: row.lockedAt,
    expiresAt: row.expiresAt,
    hasResult: row.resultJson !== '{}' && row.resultJson !== '',
  }
}

/** Decode a stored replay envelope, treating corruption as a conflict. */
function parseStoredResult(raw: string): Result<unknown> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && 'value' in parsed) {
      return ok((parsed as { value: unknown }).value)
    }
    return err(domainError('IDEMPOTENCY_CONFLICT', 'Stored idempotency result has an unreadable envelope.', {
      retryable: false,
    }))
  } catch {
    return err(domainError('IDEMPOTENCY_CONFLICT', 'Stored idempotency result is not valid JSON.', {
      retryable: false,
    }))
  }
}

type AcquireVerdict =
  | { readonly kind: 'owned'; readonly recordId: string }
  | { readonly kind: 'replay'; readonly value: unknown }

async function acquireOrInspect(
  key: string,
  scope: string,
  requestHash: string,
  ttlMs: number,
  now: number,
): Promise<Result<AcquireVerdict>> {
  const repo = reliabilityRepositories().idempotency
  try {
    let row = await repo.findByKey(key)

    if (row !== null && row.expiresAt <= now) {
      await repo.deleteById(row.id)
      row = null
    }

    if (row === null) {
      const created = await repo.create({
        key,
        scope,
        requestHash,
        status: 'in_flight',
        resultJson: '{}',
        attempts: 1,
        lockedAt: now,
        expiresAt: now + ttlMs,
      })
      return ok({ kind: 'owned' as const, recordId: created.id })
    }

    if (row.requestHash !== requestHash) {
      return err(
        domainError(
          'IDEMPOTENCY_CONFLICT',
          `Idempotency key '${key}' was already used with a different request payload.`,
          {
            details: { expected: redactHash(row.requestHash), actual: redactHash(requestHash) },
            retryable: false,
          },
        ),
      )
    }

    if (row.status === 'succeeded') {
      const replayed = parseStoredResult(row.resultJson)
      if (!replayed.ok) return err(replayed.error)
      return ok({ kind: 'replay' as const, value: replayed.value })
    }

    if (row.status === 'failed') {
      return err(
        domainError(
          'IDEMPOTENCY_CONFLICT',
          `Idempotency key '${key}' has a committed failure; fix the request and use a new key.`,
          { details: { previousStatus: 'failed', attempts: row.attempts }, retryable: false },
        ),
      )
    }

    const lockAgeMs = now - row.lockedAt
    if (lockAgeMs < IDEMPOTENCY_LOCK_TTL_MS) {
      return err(
        domainError('IDEMPOTENCY_IN_FLIGHT', `Another execution holds idempotency key '${key}'; retry shortly.`, {
          details: { retryAfterMs: IDEMPOTENCY_LOCK_TTL_MS - lockAgeMs, attempts: row.attempts },
          retryable: true,
        }),
      )
    }

    if (row.attempts >= IDEMPOTENCY_MAX_ATTEMPTS) {
      await repo.updateStatus(row.id, 'in_flight', {
        status: 'failed',
        resultJson: JSON.stringify({
          error: { code: 'DEAD_LETTER_EXHAUSTED', message: 'idempotency attempt cap reached' },
        }),
      })
      return err(
        domainError(
          'IDEMPOTENCY_CONFLICT',
          `Idempotency key '${key}' exceeded its execution attempt cap and was marked failed.`,
          { details: { attempts: row.attempts, cap: IDEMPOTENCY_MAX_ATTEMPTS }, retryable: false },
        ),
      )
    }

    const takeover = await repo.takeOver(row.id, 'in_flight', row.lockedAt, {
      lockedAt: now,
      attempts: row.attempts + 1,
    })
    if (takeover !== 1) {
      return err(
        domainError('IDEMPOTENCY_IN_FLIGHT', `Idempotency key '${key}' was taken over concurrently; retry shortly.`, {
          details: { retryAfterMs: IDEMPOTENCY_LOCK_TTL_MS, attempts: row.attempts + 1 },
          retryable: true,
        }),
      )
    }
    return ok({ kind: 'owned' as const, recordId: row.id })
  } catch (thrown) {
    if (isUniqueViolation(thrown)) {
      return err(
        domainError('IDEMPOTENCY_IN_FLIGHT', `Another execution just claimed idempotency key '${key}'.`, {
          details: { retryAfterMs: IDEMPOTENCY_LOCK_TTL_MS },
          retryable: true,
        }),
      )
    }
    const message = thrown instanceof Error ? thrown.message : String(thrown)
    return err(domainError('INTERNAL', `Idempotency ledger failure: ${message}`, { retryable: true }))
  }
}

export const idempotency = {
  /**
   * Execute `fn` exactly once per (key, requestHash). `T` must be
   * JSON-serializable because the value travels through the stored envelope.
   */
  async execute<T>(
    key: string,
    scope: string,
    requestHash: string,
    fn: () => Promise<Result<T, DomainError>>,
    opts?: IdempotencyOptions,
  ): Promise<Result<T, DomainError>> {
    if (typeof key !== 'string' || key.length === 0) return err(invalidInput('Idempotency key must be a non-empty string.', 'key'))
    if (typeof scope !== 'string' || scope.length === 0) return err(invalidInput('Idempotency scope must be a non-empty string.', 'scope'))
    if (typeof requestHash !== 'string' || requestHash.length === 0) return err(invalidInput('Idempotency requestHash must be a non-empty string.', 'requestHash'))
    const ttlMs = opts?.ttlMs ?? IDEMPOTENCY_TTL_MS
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) return err(invalidInput('Idempotency ttlMs must be a positive finite number.', 'ttlMs'))

    const acquire = await acquireOrInspect(key, scope, requestHash, ttlMs, currentTime())
    if (!acquire.ok) return err(acquire.error)
    if (acquire.value.kind === 'replay') return ok(acquire.value.value as T)
    const recordId = acquire.value.recordId

    let result: Result<T, DomainError>
    try {
      result = await fn()
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      result = err(domainError('INTERNAL', message, { retryable: true }))
    }

    const repo = reliabilityRepositories().idempotency
    if (result.ok) {
      // A failed finalize means the row was taken over after our lease expired;
      // the side effect already happened, so the caller still gets its result.
      await repo.updateStatus(recordId, 'in_flight', {
        status: 'succeeded',
        resultJson: JSON.stringify({ value: result.value }),
      })
      return ok(result.value)
    }

    await repo.updateStatus(recordId, 'in_flight', {
      status: 'failed',
      resultJson: JSON.stringify({
        error: { code: result.error.code, message: result.error.message },
      }),
    })
    return err(result.error)
  },

  /** Inspect a key without executing anything; null when absent or expired. */
  async peek(key: string): Promise<Result<IdempotencyView | null>> {
    if (typeof key !== 'string' || key.length === 0) {
      return err(invalidInput('Idempotency key must be a non-empty string.', 'key'))
    }
    try {
      const row = await reliabilityRepositories().idempotency.findByKey(key)
      if (row === null || row.expiresAt <= currentTime()) return ok(null)
      return ok(toView(row))
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      return err(domainError('INTERNAL', `Idempotency peek failed: ${message}`, { retryable: true }))
    }
  },

  /** Delete every record past its expiry; safe to re-run. */
  async purgeExpired(): Promise<Result<number>> {
    try {
      const purged = await reliabilityRepositories().idempotency.deleteExpired(currentTime())
      return ok(purged)
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      return err(domainError('RETENTION_SWEEP_FAILED', `Idempotency purge failed: ${message}`, { retryable: true }))
    }
  },
} as const
