/**
 * Circuit breaker — per-dependency failure isolation with half-open probing.
 *
 * Each external dependency has its own breaker so one unhealthy dependency
 * cannot pin every run that uses it. Closed breakers accumulate consecutive
 * failures and open at the configured threshold. An open breaker rejects calls
 * immediately until its cooldown elapses, then admits a single probe. Two probe
 * successes close the breaker; any probe failure re-opens it with a fresh
 * cooldown. State is read from and written through the injected repository.
 */

import type { CircuitStateKind, FailureClass } from '../shared/domainConstants'
import { classifyFailure, isFailureClass } from './failure-taxonomy'
import { currentTime, reliabilityRepositories } from './types'
import type { CircuitStateRow } from './types'
import { domainError, err, ok } from './types'
import type { DomainError, Result } from './types'

/** Consecutive failures while closed before the breaker opens. */
export const CIRCUIT_FAILURE_THRESHOLD = 5
/** How long an open breaker stays open before allowing a probe. */
export const CIRCUIT_COOLDOWN_MS = 30_000
/** Probe successes while half-open required to close the breaker. */
export const CIRCUIT_HALF_OPEN_SUCCESSES = 2
/** Suggested wait when a half-open probe is already in flight. */
export const CIRCUIT_PROBE_RETRY_MS = 1_000

export interface CircuitBreakerConfig {
  readonly failureThreshold: number
  readonly cooldownMs: number
  readonly halfOpenSuccesses: number
}

export const DEFAULT_CIRCUIT_CONFIG: CircuitBreakerConfig = {
  failureThreshold: CIRCUIT_FAILURE_THRESHOLD,
  cooldownMs: CIRCUIT_COOLDOWN_MS,
  halfOpenSuccesses: CIRCUIT_HALF_OPEN_SUCCESSES,
}

/** Read-only view of one breaker; timestamps are epoch milliseconds. */
export interface CircuitSnapshot {
  readonly dependency: string
  readonly state: CircuitStateKind
  readonly failureCount: number
  readonly successCount: number
  readonly openedAt: number | null
  readonly cooldownMs: number
  readonly lastFailureAt: number | null
  readonly lastFailureClass: FailureClass | null
}

interface CachedCircuit {
  readonly dependency: string
  state: CircuitStateKind
  failureCount: number
  successCount: number
  consecutiveSuccesses: number
  openedAt: number | null
  cooldownMs: number
  failureThreshold: number
  halfOpenSuccesses: number
  lastFailureAt: number | null
  lastFailureClass: FailureClass | null
  lastSuccessAt: number | null
  lastTripReason: string | null
}

/** At most one probe per dependency is tracked in this process. */
const probes = new Set<string>()

function parseConfigJson(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null) return parsed as Record<string, unknown>
  } catch {
    // Malformed configuration falls back to defaults.
  }
  return {}
}

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}

function circuitFromRow(row: CircuitStateRow): CachedCircuit {
  const cfg = parseConfigJson(row.configJson)
  const lastFailureClass = isFailureClass(row.lastFailureClass) ? row.lastFailureClass : null
  return {
    dependency: row.dependency,
    state: row.state === 'open' || row.state === 'half_open' ? row.state : 'closed',
    failureCount: row.failureCount,
    successCount: row.successCount,
    consecutiveSuccesses: row.consecutiveSuccesses,
    openedAt: row.openedAt,
    cooldownMs: positiveInt(row.cooldownMs, DEFAULT_CIRCUIT_CONFIG.cooldownMs),
    failureThreshold: positiveInt(cfg.failureThreshold, DEFAULT_CIRCUIT_CONFIG.failureThreshold),
    halfOpenSuccesses: positiveInt(cfg.halfOpenSuccesses, DEFAULT_CIRCUIT_CONFIG.halfOpenSuccesses),
    lastFailureAt: row.lastFailureAt,
    lastFailureClass,
    lastSuccessAt: row.lastSuccessAt,
    lastTripReason: typeof cfg.lastTripReason === 'string' ? cfg.lastTripReason : null,
  }
}

function freshCircuit(dependency: string): CachedCircuit {
  return {
    dependency,
    state: 'closed',
    failureCount: 0,
    successCount: 0,
    consecutiveSuccesses: 0,
    openedAt: null,
    cooldownMs: DEFAULT_CIRCUIT_CONFIG.cooldownMs,
    failureThreshold: DEFAULT_CIRCUIT_CONFIG.failureThreshold,
    halfOpenSuccesses: DEFAULT_CIRCUIT_CONFIG.halfOpenSuccesses,
    lastFailureAt: null,
    lastFailureClass: null,
    lastSuccessAt: null,
    lastTripReason: null,
  }
}

function circuitToRow(circuit: CachedCircuit): CircuitStateRow {
  return {
    dependency: circuit.dependency,
    state: circuit.state,
    failureCount: circuit.failureCount,
    successCount: circuit.successCount,
    consecutiveSuccesses: circuit.consecutiveSuccesses,
    lastFailureAt: circuit.lastFailureAt,
    lastFailureClass: circuit.lastFailureClass ?? '',
    lastSuccessAt: circuit.lastSuccessAt,
    openedAt: circuit.openedAt,
    cooldownMs: circuit.cooldownMs,
    configJson: JSON.stringify({
      failureThreshold: circuit.failureThreshold,
      halfOpenSuccesses: circuit.halfOpenSuccesses,
      ...(circuit.lastTripReason !== null ? { lastTripReason: circuit.lastTripReason } : {}),
    }),
  }
}

function snapshotOf(circuit: CachedCircuit): CircuitSnapshot {
  return {
    dependency: circuit.dependency,
    state: circuit.state,
    failureCount: circuit.failureCount,
    successCount: circuit.successCount,
    openedAt: circuit.openedAt,
    cooldownMs: circuit.cooldownMs,
    lastFailureAt: circuit.lastFailureAt,
    lastFailureClass: circuit.lastFailureClass,
  }
}

async function persist(circuit: CachedCircuit): Promise<void> {
  await reliabilityRepositories().circuitStates.upsert(circuitToRow(circuit))
}

async function loadCircuit(dependency: string): Promise<Result<CachedCircuit>> {
  try {
    const row = await reliabilityRepositories().circuitStates.find(dependency)
    if (row !== null) return ok(circuitFromRow(row))
    const created = await reliabilityRepositories().circuitStates.upsert(circuitToRow(freshCircuit(dependency)))
    return ok(circuitFromRow(created))
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown)
    return err(domainError('INTERNAL', `Failed to load circuit state for '${dependency}': ${message}`, { retryable: true }))
  }
}

function invalidDependency(dependency: string): Result<never> {
  return err(
    domainError('INVALID_INPUT', 'Circuit breaker dependency must be a non-empty string.', {
      details: { dependency },
    }),
  )
}

function openCircuit(circuit: CachedCircuit, now: number): void {
  circuit.state = 'open'
  circuit.openedAt = now
  circuit.consecutiveSuccesses = 0
}

function recordSuccess(circuit: CachedCircuit, now: number): void {
  circuit.successCount += 1
  circuit.lastSuccessAt = now
  if (circuit.state === 'closed') {
    circuit.failureCount = 0
  } else if (circuit.state === 'half_open') {
    circuit.consecutiveSuccesses += 1
    if (circuit.consecutiveSuccesses >= circuit.halfOpenSuccesses) {
      circuit.state = 'closed'
      circuit.failureCount = 0
      circuit.consecutiveSuccesses = 0
      circuit.openedAt = null
    }
  }
}

function recordFailure(circuit: CachedCircuit, now: number, failureClass: FailureClass): void {
  circuit.failureCount += 1
  circuit.lastFailureAt = now
  circuit.lastFailureClass = failureClass
  if (circuit.state === 'closed') {
    if (circuit.failureCount >= circuit.failureThreshold) openCircuit(circuit, now)
  } else if (circuit.state === 'half_open') {
    openCircuit(circuit, now)
  }
}

function circuitOpenError(dependency: string, retryAfterMs: number, situation: string): DomainError {
  return domainError(
    'CIRCUIT_OPEN',
    `Circuit breaker for '${dependency}' is ${situation}; the call was rejected without touching the dependency.`,
    { details: { dependency, retryAfterMs }, retryable: true },
  )
}

/**
 * Flush pending breaker writes. State is written through immediately, so this
 * is a compatibility hook for callers that flush before a deliberate shutdown.
 */
export async function flushPendingWrites(): Promise<void> {
  return undefined
}

export const circuitBreaker = {
  /**
   * Execute `fn` under the breaker for `dependency`.
   *
   * Rejections happen before `fn` runs (open or probe busy); every executed
   * outcome is recorded whether it succeeds or fails. `fn`'s Result passes
   * through untouched, and unexpected throws become retryable INTERNAL errors.
   */
  async guard<T>(
    dependency: string,
    fn: () => Promise<Result<T, DomainError>>,
  ): Promise<Result<T, DomainError>> {
    if (typeof dependency !== 'string' || dependency.length === 0) return invalidDependency(dependency)
    const loaded = await loadCircuit(dependency)
    if (!loaded.ok) return err(loaded.error)
    const circuit = loaded.value
    const now = currentTime()

    if (circuit.state === 'open') {
      const openedAt = circuit.openedAt ?? now
      const elapsed = now - openedAt
      if (elapsed < circuit.cooldownMs) {
        return err(circuitOpenError(dependency, circuit.cooldownMs - elapsed, 'open (cooling down)'))
      }
      circuit.state = 'half_open'
      circuit.consecutiveSuccesses = 0
      await persist(circuit)
    }
    if (circuit.state === 'half_open' && probes.has(dependency)) {
      return err(circuitOpenError(dependency, CIRCUIT_PROBE_RETRY_MS, 'half_open (probe in flight)'))
    }
    const isProbe = circuit.state === 'half_open'
    if (isProbe) probes.add(dependency)

    try {
      let result: Result<T, DomainError>
      try {
        result = await fn()
      } catch (thrown) {
        const message = thrown instanceof Error ? thrown.message : String(thrown)
        result = err(domainError('INTERNAL', message, { retryable: true }))
      }
      const at = currentTime()
      if (result.ok) {
        recordSuccess(circuit, at)
      } else {
        recordFailure(circuit, at, classifyFailure(result.error))
      }
      await persist(circuit)
      return result
    } finally {
      if (isProbe) probes.delete(dependency)
    }
  },

  /** Read the current snapshot without creating a breaker for unknown names. */
  async state(dependency: string): Promise<Result<CircuitSnapshot>> {
    if (typeof dependency !== 'string' || dependency.length === 0) return invalidDependency(dependency)
    const loaded = await loadCircuit(dependency)
    if (!loaded.ok) return err(loaded.error)
    return ok(snapshotOf(loaded.value))
  },

  /** Force a breaker back to closed with zeroed counters. */
  async reset(dependency: string): Promise<Result<CircuitSnapshot>> {
    if (typeof dependency !== 'string' || dependency.length === 0) return invalidDependency(dependency)
    const loaded = await loadCircuit(dependency)
    if (!loaded.ok) return err(loaded.error)
    const circuit = loaded.value
    circuit.state = 'closed'
    circuit.failureCount = 0
    circuit.consecutiveSuccesses = 0
    circuit.openedAt = null
    circuit.lastTripReason = null
    await persist(circuit)
    return ok(snapshotOf(circuit))
  },

  /** Manually open a breaker, keeping the reason for display. */
  async trip(dependency: string, reason: string): Promise<Result<CircuitSnapshot>> {
    if (typeof dependency !== 'string' || dependency.length === 0) return invalidDependency(dependency)
    const loaded = await loadCircuit(dependency)
    if (!loaded.ok) return err(loaded.error)
    const circuit = loaded.value
    const now = currentTime()
    openCircuit(circuit, now)
    circuit.lastFailureAt = now
    circuit.lastTripReason = reason
    await persist(circuit)
    return ok(snapshotOf(circuit))
  },

  /** Force a breaker to half-open so the next guard call becomes the probe. */
  async halfOpen(dependency: string): Promise<Result<CircuitSnapshot>> {
    if (typeof dependency !== 'string' || dependency.length === 0) return invalidDependency(dependency)
    const loaded = await loadCircuit(dependency)
    if (!loaded.ok) return err(loaded.error)
    const circuit = loaded.value
    circuit.state = 'half_open'
    circuit.consecutiveSuccesses = 0
    await persist(circuit)
    return ok(snapshotOf(circuit))
  },
} as const
