/**
 * Per-provider resilience: token-bucket rate limiting, a circuit breaker and
 * bounded retries with jitter and Retry-After honoring.
 *
 * These are local safety mechanisms around outbound connector calls: they
 * never invent a successful response, they only decide when a call may run
 * and how many times a transient failure may be retried. Every refusal is a
 * typed ConnectorError from the shared taxonomy.
 */

import {
  ConnectorCircuitOpenError,
  ConnectorError,
  ConnectorRateLimitError
} from './errors'

/* ── Rate limit policies ────────────────────────────────────────────────── */

export interface RateLimitPolicy {
  /** Sustained requests per second. */
  readonly requestsPerSecond: number
  /** Burst window: bucket capacity = requestsPerSecond * burstSeconds. */
  readonly burstSeconds: number
}

export const RATE_LIMIT_TIERS = {
  /** Roughly one request per minute (tightest provider tiers). */
  strict: { requestsPerSecond: 1 / 60, burstSeconds: 60 },
  /** One per second, small burst. */
  conservative: { requestsPerSecond: 1, burstSeconds: 10 },
  /** Typical SaaS API. */
  standard: { requestsPerSecond: 5, burstSeconds: 10 },
  /** High-burst APIs and local services. */
  generous: { requestsPerSecond: 20, burstSeconds: 30 }
} as const satisfies Record<string, RateLimitPolicy>

export type RateLimitTier = keyof typeof RATE_LIMIT_TIERS

/**
 * Default tier per connector id. This is mechanism configuration only (how
 * hard the local limiter may push), not a catalog: the connector marketplace
 * remains the source of truth for which connectors exist and how they
 * authenticate. Ids absent from this table fall back to `standard`.
 */
export const PROVIDER_RATE_LIMIT_TIERS: Readonly<Record<string, RateLimitTier>> = {
  slack: 'standard',
  github: 'conservative',
  gitlab: 'conservative',
  jira: 'standard',
  notion: 'standard',
  linear: 'standard',
  googleworkspace: 'standard',
  salesforce: 'standard',
  hubspot: 'standard',
  zendesk: 'standard',
  discord: 'generous',
  zoom: 'standard',
  stripe: 'generous',
  sentry: 'standard',
  vercel: 'standard',
  aws: 'conservative',
  supabase: 'standard'
}

export function rateLimitForProvider(provider: string): RateLimitPolicy {
  return RATE_LIMIT_TIERS[PROVIDER_RATE_LIMIT_TIERS[provider] ?? 'standard']
}

/* ── Token bucket ───────────────────────────────────────────────────────── */

export interface TokenBucketOptions {
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
}

/**
 * Classic token bucket. `take()` resolves when a request may run; the bucket
 * refills at `requestsPerSecond` up to `requestsPerSecond * burstSeconds`.
 * Concurrent waiters compete for tokens (best-effort fairness) but can never
 * overdraw the bucket: the token check and decrement happen synchronously.
 */
export class TokenBucket {
  private tokens: number
  private lastRefill: number
  private readonly capacity: number
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>

  constructor(private readonly policy: RateLimitPolicy, options: TokenBucketOptions = {}) {
    if (!(policy.requestsPerSecond > 0) || !Number.isFinite(policy.requestsPerSecond)) {
      throw new ConnectorError('config-invalid', 'rate limit requestsPerSecond must be a positive finite number')
    }
    if (!(policy.burstSeconds > 0) || !Number.isFinite(policy.burstSeconds)) {
      throw new ConnectorError('config-invalid', 'rate limit burstSeconds must be a positive finite number')
    }
    this.capacity = Math.max(1, policy.requestsPerSecond * policy.burstSeconds)
    this.tokens = this.capacity
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? defaultSleep
    this.lastRefill = this.now()
  }

  /** Requests the bucket can serve right now (after refill). */
  get available(): number {
    this.refill()
    return Math.floor(this.tokens)
  }

  private refill(): void {
    const now = this.now()
    const elapsedSeconds = Math.max(0, now - this.lastRefill) / 1000
    if (elapsedSeconds > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + elapsedSeconds * this.policy.requestsPerSecond)
      this.lastRefill = now
    }
  }

  /** Takes one token, waiting for a refill when the bucket is empty. */
  async take(): Promise<void> {
    for (;;) {
      this.refill()
      if (this.tokens >= 1) {
        this.tokens -= 1
        return
      }
      const deficit = 1 - this.tokens
      const waitMs = Math.max(1, Math.ceil((deficit / this.policy.requestsPerSecond) * 1000))
      await this.sleep(waitMs)
    }
  }

  /** Non-blocking variant: true when a token was taken. */
  tryTake(): boolean {
    this.refill()
    if (this.tokens < 1) return false
    this.tokens -= 1
    return true
  }
}

/* ── Circuit breaker ────────────────────────────────────────────────────── */

export type CircuitState = 'closed' | 'open' | 'half-open'

export interface CircuitBreakerOptions {
  /** Consecutive qualifying failures that open the circuit. */
  readonly failureThreshold?: number
  /** How long the circuit stays open before probing half-open. */
  readonly openMs?: number
  /** Concurrent probe limit while half-open. */
  readonly halfOpenMax?: number
  readonly now?: () => number
}

/**
 * Closed -> open after `failureThreshold` qualifying failures; open for
 * `openMs`; then half-open with at most `halfOpenMax` probes. One successful
 * probe closes the circuit, any failed probe re-opens it immediately.
 *
 * Failures that do not count: a ConnectorError explicitly marked
 * non-retryable (a dead credential or a bad payload is not a sign the
 * provider is down) and a refusal thrown by the breaker itself.
 */
export class CircuitBreaker {
  private state: CircuitState = 'closed'
  private failures = 0
  private halfOpenAttempts = 0
  private openedAt = 0
  private readonly failureThreshold: number
  private readonly openMs: number
  private readonly halfOpenMax: number
  private readonly now: () => number

  constructor(options: CircuitBreakerOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? 5
    this.openMs = options.openMs ?? 30_000
    this.halfOpenMax = options.halfOpenMax ?? 2
    this.now = options.now ?? Date.now
    if (this.failureThreshold < 1) throw new ConnectorError('config-invalid', 'circuit breaker failureThreshold must be at least 1')
    if (this.openMs < 1) throw new ConnectorError('config-invalid', 'circuit breaker openMs must be positive')
  }

  get currentState(): CircuitState {
    return this.state
  }

  /** True when a call would be admitted right now. */
  canRequest(): boolean {
    if (this.state === 'open' && this.now() - this.openedAt >= this.openMs) return true
    if (this.state === 'half-open') return this.halfOpenAttempts < this.halfOpenMax
    return this.state === 'closed'
  }

  private admit(): void {
    if (this.state === 'open') {
      const openForMs = this.now() - this.openedAt
      if (openForMs < this.openMs) {
        throw new ConnectorCircuitOpenError(`circuit is open (cooling down for another ${this.openMs - openForMs}ms)`, {
          details: { openForMs }
        })
      }
      this.state = 'half-open'
      this.halfOpenAttempts = 0
    }
    if (this.state === 'half-open') {
      if (this.halfOpenAttempts >= this.halfOpenMax) {
        throw new ConnectorCircuitOpenError('circuit is half-open and the probe limit is reached')
      }
      this.halfOpenAttempts += 1
    }
  }

  /** Runs `fn` under the breaker, recording its outcome. */
  async execute<T>(fn: () => Promise<T>): Promise<T> {
    this.admit()
    try {
      const result = await fn()
      this.onSuccess()
      return result
    } catch (error) {
      this.onFailure(error)
      throw error
    }
  }

  private onSuccess(): void {
    this.failures = 0
    this.halfOpenAttempts = 0
    this.state = 'closed'
  }

  private onFailure(error: unknown): void {
    if (error instanceof ConnectorCircuitOpenError) return
    if (error instanceof ConnectorError && !error.retryable) return
    this.failures += 1
    if (this.state === 'half-open' || this.failures >= this.failureThreshold) {
      this.state = 'open'
      this.openedAt = this.now()
    }
  }

  /** Manual reset (operator action, tests). */
  reset(): void {
    this.state = 'closed'
    this.failures = 0
    this.halfOpenAttempts = 0
    this.openedAt = 0
  }
}

/* ── Retry helpers ──────────────────────────────────────────────────────── */

export function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599)
}

const MAX_RETRY_AFTER_MS = 120_000

/**
 * Parses a Retry-After header (delta seconds or an HTTP date) into a bounded
 * millisecond delay. Returns null for absent/unparseable values.
 */
export function parseRetryAfterMs(value: string | null | undefined, now = Date.now()): number | null {
  if (value === null || value === undefined) return null
  const trimmed = String(value).trim()
  if (!trimmed) return null
  const seconds = Number(trimmed)
  if (Number.isFinite(seconds)) return Math.min(Math.max(seconds * 1000, 0), MAX_RETRY_AFTER_MS)
  const asDate = Date.parse(trimmed)
  if (Number.isFinite(asDate)) return Math.min(Math.max(asDate - now, 0), MAX_RETRY_AFTER_MS)
  return null
}

export interface BackoffOptions {
  readonly baseDelayMs?: number
  readonly maxDelayMs?: number
  readonly random?: () => number
}

/**
 * Full-jitter exponential backoff: uniform in [0, min(max, base * 2^attempt)].
 * Jitter keeps a fleet of retries from synchronizing on the same schedule.
 */
export function backoffDelayMs(attempt: number, options: BackoffOptions = {}): number {
  const base = options.baseDelayMs ?? 500
  const max = options.maxDelayMs ?? 15_000
  const random = options.random ?? Math.random
  const ceiling = Math.min(max, base * 2 ** Math.max(0, attempt))
  return Math.round(random() * ceiling)
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/* ── Provider resilience ────────────────────────────────────────────────── */

export interface ProviderResilienceOptions {
  readonly provider: string
  readonly rateLimit?: RateLimitPolicy
  readonly breaker?: CircuitBreakerOptions
  readonly maxRetries?: number
  readonly baseDelayMs?: number
  readonly maxDelayMs?: number
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
  readonly random?: () => number
}

/**
 * One provider's local safety envelope: rate limit before every attempt,
 * circuit breaker around the whole retry loop, and bounded retries for
 * transient failures.
 *
 * Retry rule: a ConnectorError retries only when `retryable`; any other
 * thrown error is treated as a transient transport failure and retried.
 * A ConnectorError's `retryAfterMs` (from a provider Retry-After header)
 * wins over the jittered backoff.
 */
export class ProviderResilience {
  readonly provider: string
  private readonly bucket: TokenBucket
  private readonly breaker: CircuitBreaker
  private readonly maxRetries: number
  private readonly baseDelayMs: number
  private readonly maxDelayMs: number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly random: () => number

  constructor(options: ProviderResilienceOptions) {
    if (!options.provider) throw new ConnectorError('config-invalid', 'provider resilience needs a provider id')
    this.provider = options.provider
    this.bucket = new TokenBucket(options.rateLimit ?? rateLimitForProvider(options.provider), {
      ...(options.now ? { now: options.now } : {}),
      ...(options.sleep ? { sleep: options.sleep } : {})
    })
    this.breaker = new CircuitBreaker(options.breaker ?? {})
    this.maxRetries = Math.max(0, options.maxRetries ?? 3)
    this.baseDelayMs = options.baseDelayMs ?? 500
    this.maxDelayMs = options.maxDelayMs ?? 15_000
    this.sleep = options.sleep ?? defaultSleep
    this.random = options.random ?? Math.random
  }

  get circuitState(): CircuitState {
    return this.breaker.currentState
  }

  /** Runs one operation under the limiter, breaker and retry policy. */
  async run<T>(operation: () => Promise<T>): Promise<T> {
    return this.breaker.execute(async () => {
      for (let attempt = 0; ; attempt += 1) {
        await this.bucket.take()
        try {
          return await operation()
        } catch (error) {
          const retryable = error instanceof ConnectorError ? error.retryable : true
          if (!retryable || attempt >= this.maxRetries) throw error
          const hinted = error instanceof ConnectorError ? error.retryAfterMs : undefined
          const delay = hinted ?? backoffDelayMs(attempt, {
            baseDelayMs: this.baseDelayMs,
            maxDelayMs: this.maxDelayMs,
            random: this.random
          })
          await this.sleep(delay)
        }
      }
    })
  }
}

/**
 * One resilience envelope per provider id, shared by every call site in the
 * process. The first configuration for a provider wins; later calls return
 * the same instance so bucket and breaker state cannot be silently reset by
 * a second consumer.
 */
export class ProviderResilienceRegistry {
  private readonly instances = new Map<string, ProviderResilience>()

  forProvider(provider: string, options: Omit<ProviderResilienceOptions, 'provider'> = {}): ProviderResilience {
    const existing = this.instances.get(provider)
    if (existing) return existing
    const { rateLimit, ...rest } = options
    const created = new ProviderResilience({ provider, rateLimit: rateLimit ?? rateLimitForProvider(provider), ...rest })
    this.instances.set(provider, created)
    return created
  }

  get(provider: string): ProviderResilience | undefined {
    return this.instances.get(provider)
  }

  /** Drops all envelopes (process shutdown, tests). */
  clear(): void {
    this.instances.clear()
  }
}
