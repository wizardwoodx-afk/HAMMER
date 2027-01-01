/**
 * SelfImpulse — behavioral anomaly baselines.
 *
 * A per-metric EWMA baseline (mean and variance of a scalar stream) plus a
 * multi-metric detector for agent-run subjects. Two independent signals are
 * combined per observation:
 *
 * - the z-score against the EWMA baseline, which reacts to level shifts;
 * - the rank of the value inside the metric's own rolling history, which
 *   catches bursts even before the baseline has adapted.
 *
 * Subjects expire after an idle TTL so tracking a flood of unique ids cannot
 * grow memory without bound. Everything is deterministic given the injected
 * clock and the observation order.
 */

import { SelfImpulseError } from '@shared/contracts'
import { resolveClock, type Clock } from './clock'

export interface EwmaOptions {
  /** Smoothing factor in (0,1] — higher reacts faster (default 0.3). */
  readonly alpha?: number
  /** Observations needed before z-scores are meaningful (default 10). */
  readonly warmup?: number
  /** Floor on the estimated variance to keep z finite (default 1e-9). */
  readonly varianceFloor?: number
}

/**
 * Exponentially weighted mean/variance of a scalar stream.
 *
 * Update (weighted incremental form):
 * `μ' = α·x + (1-α)·μ`, `s²' = (1-α)·(s² + α·(x-μ)²)`.
 * The variance uses the previous mean, then the mean advances.
 */
export class EwmaBaseline {
  #mean = 0
  #variance = 0
  #observations = 0
  readonly #alpha: number
  readonly #warmup: number
  readonly #varianceFloor: number

  constructor(options: EwmaOptions = {}) {
    const alpha = options.alpha ?? 0.3
    if (!(alpha > 0 && alpha <= 1)) {
      throw new SelfImpulseError('INVALID_INPUT', 'EwmaBaseline: alpha must be in (0, 1]', {
        details: { alpha }
      })
    }
    const warmup = options.warmup ?? 10
    if (!Number.isSafeInteger(warmup) || warmup < 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'EwmaBaseline: warmup must be a positive integer', {
        details: { warmup }
      })
    }
    const floor = options.varianceFloor ?? 1e-9
    if (!Number.isFinite(floor) || floor <= 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'EwmaBaseline: varianceFloor must be positive')
    }
    this.#alpha = alpha
    this.#warmup = warmup
    this.#varianceFloor = floor
  }

  get count(): number {
    return this.#observations
  }

  get mean(): number {
    return this.#mean
  }

  get variance(): number {
    return this.#variance
  }

  get stdDev(): number {
    return Math.sqrt(Math.max(this.#variance, this.#varianceFloor))
  }

  /** Feed one observation; returns its z-score against the prior state. */
  observe(value: number): number {
    if (!Number.isFinite(value)) {
      throw new SelfImpulseError('INVALID_INPUT', 'EwmaBaseline.observe: value must be finite', {
        details: { value }
      })
    }
    // Score BEFORE folding the value in: a baseline that includes the
    // candidate can never call it an outlier. The update below follows.
    const priorZ = this.zScore(value)
    const priorMean = this.#mean
    this.#observations++
    if (this.#observations === 1) {
      this.#mean = value
      this.#variance = 0
      return priorZ
    }
    this.#mean = this.#alpha * value + (1 - this.#alpha) * priorMean
    this.#variance = (1 - this.#alpha) * (this.#variance + this.#alpha * (value - priorMean) ** 2)
    return priorZ
  }

  /** z-score of a candidate value against the current state (no mutation). */
  zScore(value: number): number {
    if (!Number.isFinite(value)) {
      throw new SelfImpulseError('INVALID_INPUT', 'EwmaBaseline.zScore: value must be finite', {
        details: { value }
      })
    }
    if (this.#observations < this.#warmup) return 0
    return (value - this.#mean) / this.stdDev
  }

  reset(): void {
    this.#mean = 0
    this.#variance = 0
    this.#observations = 0
  }
}

/** Metric families tracked per subject. */
export type MetricKind = 'request-rate' | 'error-rate' | 'token-consumption' | 'tool-call-frequency'

export const METRIC_KINDS: readonly MetricKind[] = [
  'request-rate',
  'error-rate',
  'token-consumption',
  'tool-call-frequency'
]

export type AnomalyLevel = 'normal' | 'elevated' | 'warning' | 'critical'

export interface AnomalyPolicy {
  /** z at which a value is "elevated" (default 2.5). */
  readonly elevatedZ?: number
  /** z at which a value is a "warning" (default 3.5). */
  readonly warningZ?: number
  /** z at which a value is "critical" (default 5). */
  readonly criticalZ?: number
  /** Rolling history length for the percentile signal (default 128). */
  readonly windowSize?: number
  /** Percentile in (0,1] above which a value is "elevated" (default 0.97). */
  readonly percentileThreshold?: number
  /** Observations before z-scoring starts (default 8). */
  readonly warmup?: number
  /** Idle TTL before a subject is forgotten (default one hour). */
  readonly subjectTtlMs?: number
  readonly ewmaAlpha?: number
  readonly clock?: Clock
}

export interface AnomalyScore {
  readonly level: AnomalyLevel
  readonly zScore: number
  /** Fraction of the rolling history strictly below the observed value. */
  readonly percentile: number
  readonly value: number
  readonly mean: number
  readonly stdDev: number
  readonly observations: number
}

interface MetricState {
  readonly baseline: EwmaBaseline
  readonly history: number[]
  lastSeen: number
}

interface SubjectState {
  readonly metrics: Map<MetricKind, MetricState>
  lastSeen: number
}

const DEFAULT_SUBJECT_TTL_MS = 3_600_000

/**
 * Multi-metric anomaly detector. Feed observations with
 * {@link AnomalyDetector.observe}; each returns the combined score. Level
 * escalation is one-directional within a single observation:
 * `critical > warning > elevated > normal`.
 */
export class AnomalyDetector {
  readonly #subjects = new Map<string, SubjectState>()
  readonly #policy: Required<
    Pick<AnomalyPolicy, 'elevatedZ' | 'warningZ' | 'criticalZ' | 'windowSize' | 'percentileThreshold' | 'subjectTtlMs' | 'warmup' | 'ewmaAlpha'>
  >
  readonly #clock: Clock

  constructor(policy: AnomalyPolicy = {}) {
    const elevatedZ = policy.elevatedZ ?? 2.5
    const warningZ = policy.warningZ ?? 3.5
    const criticalZ = policy.criticalZ ?? 5
    if (!(elevatedZ > 0 && elevatedZ <= warningZ && warningZ <= criticalZ)) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        'AnomalyDetector: thresholds must satisfy 0 < elevatedZ <= warningZ <= criticalZ',
        { details: { elevatedZ, warningZ, criticalZ } }
      )
    }
    const percentileThreshold = policy.percentileThreshold ?? 0.97
    if (!(percentileThreshold > 0 && percentileThreshold <= 1)) {
      throw new SelfImpulseError('INVALID_INPUT', 'AnomalyDetector: percentileThreshold must be in (0, 1]')
    }
    this.#policy = {
      elevatedZ,
      warningZ,
      criticalZ,
      windowSize: Math.max(1, Math.floor(policy.windowSize ?? 128)),
      percentileThreshold,
      subjectTtlMs: policy.subjectTtlMs ?? DEFAULT_SUBJECT_TTL_MS,
      warmup: Math.max(1, Math.floor(policy.warmup ?? 8)),
      ewmaAlpha: policy.ewmaAlpha ?? 0.3
    }
    this.#clock = resolveClock(policy.clock)
  }

  /** Feed one observation and score it. */
  observe(subject: string, metric: MetricKind, value: number, now?: number): AnomalyScore {
    if (typeof subject !== 'string' || subject.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'AnomalyDetector.observe: subject must be a non-empty string')
    }
    if (!Number.isFinite(value)) {
      throw new SelfImpulseError('INVALID_INPUT', 'AnomalyDetector.observe: value must be finite', {
        details: { value }
      })
    }
    const at = now ?? this.#clock.now()
    const state = this.#metricFor(subject, metric, at)
    const zScore = state.baseline.observe(value)
    state.history.push(value)
    if (state.history.length > this.#policy.windowSize) state.history.shift()
    state.lastSeen = at
    this.#subjects.get(subject)!.lastSeen = at

    let below = 0
    for (const prior of state.history) if (prior < value) below++
    const percentile = state.history.length > 0 ? below / state.history.length : 0

    let level: AnomalyLevel = 'normal'
    if (state.baseline.count >= this.#policy.warmup) {
      if (zScore >= this.#policy.criticalZ) level = 'critical'
      else if (zScore >= this.#policy.warningZ) level = 'warning'
      else if (zScore >= this.#policy.elevatedZ || percentile > this.#policy.percentileThreshold) level = 'elevated'
    }

    return {
      level,
      zScore,
      percentile,
      value,
      mean: state.baseline.mean,
      stdDev: state.baseline.stdDev,
      observations: state.baseline.count
    }
  }

  /** Latest known score for a subject/metric without observing anything new. */
  status(subject: string, metric: MetricKind, now?: number): AnomalyScore | null {
    const at = now ?? this.#clock.now()
    const subjectState = this.#subjects.get(subject)
    if (subjectState === undefined || at - subjectState.lastSeen > this.#policy.subjectTtlMs) return null
    const metricState = subjectState.metrics.get(metric)
    if (metricState === undefined) return null
    const value = metricState.history[metricState.history.length - 1] ?? 0
    const zScore = metricState.baseline.zScore(value)
    const level: AnomalyLevel =
      zScore >= this.#policy.criticalZ
        ? 'critical'
        : zScore >= this.#policy.warningZ
          ? 'warning'
          : zScore >= this.#policy.elevatedZ
            ? 'elevated'
            : 'normal'
    return {
      level,
      zScore,
      percentile: 0,
      value,
      mean: metricState.baseline.mean,
      stdDev: metricState.baseline.stdDev,
      observations: metricState.baseline.count
    }
  }

  /** Forget subjects idle past the TTL; returns how many were dropped. */
  sweep(now?: number): number {
    const at = now ?? this.#clock.now()
    let removed = 0
    for (const [subject, state] of this.#subjects) {
      if (at - state.lastSeen > this.#policy.subjectTtlMs) {
        this.#subjects.delete(subject)
        removed++
      }
    }
    return removed
  }

  trackedSubjects(): number {
    return this.#subjects.size
  }

  #metricFor(subject: string, metric: MetricKind, now: number): MetricState {
    if (!METRIC_KINDS.includes(metric)) {
      throw new SelfImpulseError('INVALID_INPUT', 'AnomalyDetector: unknown metric kind', {
        details: { metric }
      })
    }
    let subjectState = this.#subjects.get(subject)
    if (subjectState === undefined || now - subjectState.lastSeen > this.#policy.subjectTtlMs) {
      subjectState = { metrics: new Map(), lastSeen: now }
      this.#subjects.set(subject, subjectState)
    }
    let metricState = subjectState.metrics.get(metric)
    if (metricState === undefined) {
      metricState = {
        baseline: new EwmaBaseline({
          alpha: this.#policy.ewmaAlpha,
          warmup: this.#policy.warmup
        }),
        history: [],
        lastSeen: now
      }
      subjectState.metrics.set(metric, metricState)
    }
    return metricState
  }
}
