/**
 * Backpressure — cooperative load shedding and queue admission control.
 *
 * An admitted unit of work consumes a token from the queue's bucket; callers
 * check admission before enqueueing and release the token when the work
 * settles. Two layers protect the queue: a depth gate against caller-observed
 * backlog and a token bucket against admission bursts. State is process-local
 * so a restart starts with full capacity.
 */

import { domainError, err, ok } from './types'
import type { DomainError, Result } from './types'

export type BackpressureQueue = 'llm' | 'tools' | 'triggers' | 'api'

export const BACKPRESSURE_QUEUES: readonly BackpressureQueue[] = ['llm', 'tools', 'triggers', 'api']

export interface QueueConfig {
  readonly maxDepth: number
  readonly refillPerSec: number
}

export const DEFAULT_QUEUE_CONFIG: Record<BackpressureQueue, QueueConfig> = {
  llm: { maxDepth: 8, refillPerSec: 2 },
  tools: { maxDepth: 16, refillPerSec: 8 },
  triggers: { maxDepth: 64, refillPerSec: 20 },
  api: { maxDepth: 256, refillPerSec: 100 },
}

const CONFIG_MIN_MAXDEPTH = 1
const CONFIG_MIN_REFILL = 0.1

interface Bucket {
  tokens: number
  lastRefillAt: number
}

interface BackpressureGlobals {
  config?: Map<BackpressureQueue, QueueConfig>
  buckets?: Map<BackpressureQueue, Bucket>
}

const backpressureGlobals = globalThis as unknown as { __coworkBackpressure?: BackpressureGlobals }

function bpState(): BackpressureGlobals {
  backpressureGlobals.__coworkBackpressure ??= {}
  return backpressureGlobals.__coworkBackpressure
}

function configs(): Map<BackpressureQueue, QueueConfig> {
  const state = bpState()
  if (state.config === undefined) {
    state.config = new Map(
      BACKPRESSURE_QUEUES.map((queue) => [queue, DEFAULT_QUEUE_CONFIG[queue]] as const),
    )
  }
  return state.config
}

function buckets(): Map<BackpressureQueue, Bucket> {
  const state = bpState()
  if (state.buckets === undefined) {
    const now = Date.now()
    state.buckets = new Map(
      BACKPRESSURE_QUEUES.map((queue) => {
        const config = DEFAULT_QUEUE_CONFIG[queue]
        return [queue, { tokens: config.maxDepth, lastRefillAt: now }] as const
      }),
    )
  }
  return state.buckets
}

/** Type guard for queue names. */
export function isBackpressureQueue(value: unknown): value is BackpressureQueue {
  return typeof value === 'string' && (BACKPRESSURE_QUEUES as readonly string[]).includes(value)
}

/** Credit elapsed time at the queue's sustained rate. */
function refreshBucket(queue: BackpressureQueue, now: number): Bucket {
  const bucket = buckets().get(queue) ?? { tokens: configs().get(queue)?.maxDepth ?? 1, lastRefillAt: now }
  const config = configs().get(queue) ?? DEFAULT_QUEUE_CONFIG[queue]
  const elapsedSec = Math.max(0, (now - bucket.lastRefillAt) / 1_000)
  if (elapsedSec > 0) {
    bucket.tokens = Math.min(config.maxDepth, bucket.tokens + elapsedSec * config.refillPerSec)
    bucket.lastRefillAt = now
  }
  buckets().set(queue, bucket)
  return bucket
}

/** Milliseconds until the bucket can fund one more admission. */
function msUntilOneToken(queue: BackpressureQueue, tokens: number): number {
  const config = configs().get(queue) ?? DEFAULT_QUEUE_CONFIG[queue]
  const deficit = Math.max(0, 1 - tokens)
  if (deficit === 0) return 0
  return Math.ceil((deficit / config.refillPerSec) * 1_000)
}

export interface AdmissionDecision {
  readonly admitted: boolean
  readonly reason: 'ok' | 'queue_full' | 'rate_limited' | 'unknown_queue'
  readonly suggestedRetryMs: number
}

export interface QueueDepthSnapshot {
  readonly depth: number
  readonly maxDepth: number
  readonly utilization: number
}

export const backpressure = {
  /** Decide whether one unit of work may enter `queue` right now. */
  admit(queue: BackpressureQueue, currentDepth: number): AdmissionDecision {
    if (!isBackpressureQueue(queue)) {
      return { admitted: false, reason: 'unknown_queue', suggestedRetryMs: 0 }
    }
    const config = configs().get(queue) ?? DEFAULT_QUEUE_CONFIG[queue]
    const now = Date.now()

    const depth = Number.isFinite(currentDepth) ? Math.max(0, Math.floor(currentDepth)) : 0
    if (depth >= config.maxDepth) {
      return { admitted: false, reason: 'queue_full', suggestedRetryMs: Math.ceil(1_000 / config.refillPerSec) }
    }

    const bucket = refreshBucket(queue, now)
    if (bucket.tokens < 1) {
      return {
        admitted: false,
        reason: 'rate_limited',
        suggestedRetryMs: msUntilOneToken(queue, bucket.tokens),
      }
    }

    bucket.tokens -= 1
    return { admitted: true, reason: 'ok', suggestedRetryMs: 0 }
  },

  /** Return one token to `queue`'s bucket after admitted work settles. */
  release(queue: BackpressureQueue): void {
    if (!isBackpressureQueue(queue)) return
    const bucket = refreshBucket(queue, Date.now())
    const config = configs().get(queue) ?? DEFAULT_QUEUE_CONFIG[queue]
    bucket.tokens = Math.min(config.maxDepth, bucket.tokens + 1)
  },

  /** In-process depth snapshot per queue (admitted-but-not-released units). */
  depthSnapshot(): Record<BackpressureQueue, QueueDepthSnapshot> {
    const now = Date.now()
    const snapshot = {} as Record<BackpressureQueue, QueueDepthSnapshot>
    for (const queue of BACKPRESSURE_QUEUES) {
      const config = configs().get(queue) ?? DEFAULT_QUEUE_CONFIG[queue]
      const bucket = refreshBucket(queue, now)
      const depth = Math.max(0, config.maxDepth - bucket.tokens)
      snapshot[queue] = {
        depth,
        maxDepth: config.maxDepth,
        utilization: config.maxDepth > 0 ? depth / config.maxDepth : 0,
      }
    }
    return snapshot
  },

  /** Reconfigure a queue at runtime; tokens are clamped to the new capacity. */
  configure(queue: BackpressureQueue, overrides: { maxDepth?: number; refillPerSec?: number }): Result<void> {
    if (!isBackpressureQueue(queue)) {
      return err(
        domainError('INVALID_INPUT', `Unknown backpressure queue '${String(queue)}'.`, {
          details: { queue: String(queue) },
        }),
      )
    }
    if (
      overrides.maxDepth !== undefined &&
      (!Number.isFinite(overrides.maxDepth) || overrides.maxDepth < CONFIG_MIN_MAXDEPTH)
    ) {
      return err(
        domainError('INVALID_INPUT', `maxDepth must be >= ${CONFIG_MIN_MAXDEPTH}.`, {
          details: { queue, maxDepth: overrides.maxDepth },
        }),
      )
    }
    if (
      overrides.refillPerSec !== undefined &&
      (!Number.isFinite(overrides.refillPerSec) || overrides.refillPerSec < CONFIG_MIN_REFILL)
    ) {
      return err(
        domainError('INVALID_INPUT', `refillPerSec must be >= ${CONFIG_MIN_REFILL}.`, {
          details: { queue, refillPerSec: overrides.refillPerSec },
        }),
      )
    }
    const current = configs().get(queue) ?? DEFAULT_QUEUE_CONFIG[queue]
    const next: QueueConfig = {
      maxDepth: overrides.maxDepth !== undefined ? Math.floor(overrides.maxDepth) : current.maxDepth,
      refillPerSec: overrides.refillPerSec !== undefined ? overrides.refillPerSec : current.refillPerSec,
    }
    configs().set(queue, next)

    const bucket = refreshBucket(queue, Date.now())
    bucket.tokens = Math.min(bucket.tokens, next.maxDepth)
    return ok(undefined)
  },
} as const

/** Convert a shed decision into a canonical retryable rate-limit error. */
export function shedError(queue: BackpressureQueue): DomainError {
  if (!isBackpressureQueue(queue)) {
    return domainError('INVALID_INPUT', `Unknown backpressure queue '${String(queue)}'.`, {
      details: { queue: String(queue) },
    })
  }
  const config = configs().get(queue) ?? DEFAULT_QUEUE_CONFIG[queue]
  const bucket = refreshBucket(queue, Date.now())
  const suggestedRetryMs = Math.max(
    msUntilOneToken(queue, bucket.tokens),
    Math.ceil(1_000 / config.refillPerSec),
  )
  return domainError(
    'RATE_LIMITED',
    `Queue '${queue}' is shedding load (depth gate ${config.maxDepth}, refill ${config.refillPerSec}/s); retry shortly.`,
    { details: { queue, reason: 'load_shed', suggestedRetryMs }, retryable: true },
  )
}
