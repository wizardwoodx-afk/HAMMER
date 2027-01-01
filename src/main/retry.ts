/**
 * C008 — one bounded retry policy for the main process.
 *
 * Before this module the main process hand-rolled retries in several places,
 * each with its own attempt limit, delay curve and idea of which failures are
 * worth repeating. Two properties were missing everywhere:
 *
 *  1. A hard ceiling. Every loop is bounded by `attempts`, and the delay is
 *     capped by `maxDelayMs`. There is no unbounded retry anywhere in this
 *     module, and the policy normaliser clamps caller-supplied values so a
 *     configuration mistake cannot remove the ceiling.
 *  2. A safe default classification. `isTransientError` retries only failures
 *     that are known to be transient (network resets, timeouts, 408/425/429/
 *     5xx, explicit `retryable: true`). Anything unrecognised — including a
 *     plain `Error` from application code — is terminal. A caller that wants
 *     to retry a non-idempotent operation must say so explicitly through
 *     `retryOn`; the default never assumes an operation is safe to repeat.
 *
 * The delay is exponential with optional symmetric jitter. Jitter defaults to
 * 20% so several processes that fail together do not retry in lockstep; pass
 * `jitter: 0` where a deterministic delay matters (tests, journal replay).
 */

export interface RetryPolicy {
  /** Total attempts, including the first. Clamped to 1..10. */
  attempts: number
  /** Delay after the first failure. Clamped to 0..60_000 ms. */
  initialDelayMs: number
  /** Upper bound for any single delay. Clamped to 0..300_000 ms. */
  maxDelayMs: number
  /** Growth factor per failed attempt. Clamped to 1..10. */
  multiplier: number
  /** Symmetric jitter as a fraction of the computed delay, 0..1. */
  jitter: number
}

export const DEFAULT_RETRY_POLICY: Readonly<RetryPolicy> = Object.freeze({
  attempts: 3,
  initialDelayMs: 100,
  maxDelayMs: 2_000,
  multiplier: 2,
  jitter: 0.2
})

export interface RetryInfo {
  /** The attempt that just failed, 1-based. */
  attempt: number
  /** The delay that will be waited before the next attempt. */
  delayMs: number
  error: unknown
}

export interface RetryOptions extends Partial<RetryPolicy> {
  /** Cancels an in-flight backoff and prevents further attempts. */
  signal?: AbortSignal
  /** Defaults to {@link isTransientError}. */
  retryOn?: (error: unknown, failedAttempt: number) => boolean
  /** Observer for logs/metrics. Never awaited. */
  onRetry?: (info: RetryInfo) => void
  /** Injectable for tests. */
  sleep?: (delayMs: number, signal?: AbortSignal) => Promise<void>
}

interface ErrorLike {
  code?: unknown
  errno?: unknown
  status?: unknown
  statusCode?: unknown
  response?: { status?: unknown }
  retryable?: unknown
  cause?: unknown
  name?: unknown
  message?: unknown
}

const TRANSIENT_ERROR_CODES = new Set([
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ENETRESET',
  'ENETUNREACH',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EPIPE',
  'ENOTFOUND',
  'ETIMEDOUT',
  // Windows rename-over-target races: another writer or the virus scanner has
  // the file open for a moment. Retrying the rename is safe and succeeds.
  'EPERM',
  'EACCES',
  'EBUSY'
])

const TRANSIENT_HTTP_STATUS = new Set([408, 425, 429, 500, 502, 503, 504])

/**
 * The message shapes providers use for "ask me again". This is intentionally
 * separate from {@link isTransientError}: provider SDKs often throw a plain
 * Error whose only evidence is the message.
 */
export function isTransientMessage(message: string): boolean {
  return (
    /\b(402|408|425|429|500|502|503|504)\b/.test(message) ||
    /rate limit|too many requests|temporarily|overloaded|quota|out of credits|no available budget/i.test(
      message
    ) ||
    /connection (?:reset|closed|refused|error)|socket hang ?up|network|fetch failed|timed? ?out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|ERR_NETWORK/i.test(
      message
    )
  )
}

/**
 * A client-side read ceiling fired. The request was already given a generous
 * deadline; repeating it inside the same turn only multiplies the wait with
 * nothing to show. Faults that fail fast - a 5xx, a reset connection - are
 * still transient.
 *
 * The error shape is the one `AbortSignal.timeout()` produces through fetch:
 * a `TimeoutError` DOMException whose message is "The operation was aborted
 * due to timeout". The message matches `isTransientMessage` ("timeout"), so
 * every retry site must exclude it explicitly.
 */
export function isClientTimeout(error: unknown): boolean {
  const candidate = error as { name?: unknown; message?: unknown } | null
  const name = typeof candidate?.name === 'string' ? candidate.name : ''
  const message = typeof candidate?.message === 'string' ? candidate.message : ''
  return name === 'TimeoutError' || /aborted due to timeout/i.test(message)
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function statusOf(value: ErrorLike): number | undefined {
  for (const candidate of [value.status, value.statusCode, value.response?.status]) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate
    if (typeof candidate === 'string' && /^\d{3}$/.test(candidate)) return Number(candidate)
  }
  return undefined
}

/**
 * True only for failures that are known to be transient.
 *
 * The search follows `cause` (up to four levels) so a wrapped network error is
 * still classified by the underlying code. An explicit `retryable: false` on
 * any level is terminal and wins over a code match.
 */
export function isTransientError(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth += 1) {
    if (isAbortError(current)) return false
    if (typeof current !== 'object') return false
    const candidate = current as ErrorLike
    if (candidate.name === 'TerminalError') return false
    if (candidate.retryable === false) return false
    if (candidate.retryable === true) return true

    const status = statusOf(candidate)
    if (status !== undefined) return TRANSIENT_HTTP_STATUS.has(status)

    const code = typeof candidate.code === 'string' ? candidate.code : undefined
    if (code && TRANSIENT_ERROR_CODES.has(code)) return true

    current = candidate.cause
  }
  return false
}

/**
 * A retry is safe when the failure is transient *and* the message does not
 * contradict that. Used by call sites that only have a message to go on.
 */
export function isTransientFailure(error: unknown): boolean {
  if (isTransientError(error)) return true
  const message = error instanceof Error ? error.message : String(error)
  return isTransientMessage(message)
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

/** Normalises and bounds a partial policy. Never throws. */
export function normalizeRetryPolicy(options: Partial<RetryPolicy> = {}): RetryPolicy {
  const attempts = Math.floor(clamp(options.attempts ?? DEFAULT_RETRY_POLICY.attempts, 1, 10))
  const initialDelayMs = clamp(
    options.initialDelayMs ?? DEFAULT_RETRY_POLICY.initialDelayMs,
    0,
    60_000
  )
  const maxDelayMs = clamp(options.maxDelayMs ?? DEFAULT_RETRY_POLICY.maxDelayMs, 0, 300_000)
  const multiplier = clamp(options.multiplier ?? DEFAULT_RETRY_POLICY.multiplier, 1, 10)
  const jitter = clamp(options.jitter ?? DEFAULT_RETRY_POLICY.jitter, 0, 1)
  return {
    attempts,
    initialDelayMs,
    // A max below the initial delay would make the first wait longer than the
    // ceiling; raise the ceiling to the initial delay so the cap is meaningful.
    maxDelayMs: Math.max(maxDelayMs, initialDelayMs),
    multiplier,
    jitter
  }
}

/**
 * The delay before the next attempt after `failedAttempt` (1-based) failures.
 * Deterministic when `jitter` is 0; otherwise symmetric around the exponential
 * delay and never above `maxDelayMs`.
 */
export function retryDelayMs(failedAttempt: number, options: Partial<RetryPolicy> = {}): number {
  const policy = normalizeRetryPolicy(options)
  const exponent = Math.max(0, Math.floor(failedAttempt) - 1)
  const base = Math.min(policy.maxDelayMs, policy.initialDelayMs * policy.multiplier ** exponent)
  if (policy.jitter <= 0 || base <= 0) return Math.round(base)
  const factor = 1 + (Math.random() * 2 - 1) * policy.jitter
  return Math.round(clamp(base * factor, 0, policy.maxDelayMs))
}

/** Sleep unless aborted. Rejects with the abort reason rather than resolving. */
export function abortableSleep(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
  }
  if (delayMs <= 0) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, delayMs)
    const onAbort = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Run `operation`, retrying only the failures `retryOn` accepts, at most
 * `attempts` times in total. The operation receives the 1-based attempt number
 * so it can vary its work or pass an idempotency key.
 *
 * An abort wins over every other outcome: if the signal is already aborted the
 * operation is not started, and an abort during backoff rejects immediately.
 */
export async function retry<T>(
  operation: (attempt: number) => Promise<T> | T,
  options: RetryOptions = {}
): Promise<T> {
  const policy = normalizeRetryPolicy(options)
  const retryOn = options.retryOn ?? isTransientError
  const sleep = options.sleep ?? abortableSleep
  let lastError: unknown

  for (let attempt = 1; attempt <= policy.attempts; attempt += 1) {
    if (options.signal?.aborted) {
      throw options.signal.reason ?? new DOMException('Aborted', 'AbortError')
    }
    try {
      return await operation(attempt)
    } catch (error) {
      lastError = error
      if (isAbortError(error)) throw error
      if (options.signal?.aborted) {
        throw options.signal.reason ?? error
      }
      if (attempt >= policy.attempts) break
      if (!retryOn(error, attempt)) break
      const delayMs = retryDelayMs(attempt, policy)
      options.onRetry?.({ attempt, delayMs, error })
      await sleep(delayMs, options.signal)
    }
  }

  throw lastError
}