/**
 * SLO tracking: explicit objectives, rolling windows, error budgets, and
 * burn rates.
 *
 * An objective states what it measures and the share of good events it
 * promises (for example 99% of inbound screening verdicts inside the
 * deadline). The tracker counts good and bad events inside a rolling time
 * window, derives how much of the error budget is left and how fast it is
 * burning, and can fail closed when the budget is gone.
 *
 * No clock is read here: the caller stamps every event and every read.
 */

import { assertTimestamp } from './clock.js'
import { ResilienceArgumentError, SloBudgetExhaustedError, UnknownIdError } from './errors.js'

/** One service objective. */
export interface SloObjective {
  readonly id: string
  /** What is measured, e.g. 'sentinel.inbound'. */
  readonly objective: string
  /** Share of good events promised, 0 < targetPct <= 100. */
  readonly targetPct: number
  /** Rolling window length in milliseconds. */
  readonly windowMs: number
}

/** One recorded event in a window. */
export interface SloSample {
  readonly at: number
  readonly good: boolean
}

/** The window's standing at one moment. */
export interface SloWindow {
  readonly sloId: string
  readonly objective: string
  readonly targetPct: number
  readonly samples: number
  readonly good: number
  readonly bad: number
  /** good / samples as a percentage; 100 when nothing was sampled. */
  readonly attainmentPct: number
  /** Share of the allowed failures still unspent, 0..100. */
  readonly errorBudgetPct: number
  /** Failures per allowed failure; 1 spends the budget exactly on pace. */
  readonly burnRate: number
  /** True when the budget is being spent faster than the objective allows. */
  readonly burning: boolean
  readonly windowMs: number
  readonly windowStartAt: number | null
  readonly windowEndAt: number | null
}

/** One week, the default window from the reliability notes. */
export const DEFAULT_SLO_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

function round(value: number, places: number): number {
  const scale = 10 ** places
  return Math.round(value * scale) / scale
}

/** The tracker: register objectives, record events, read windows. */
export class SloTracker {
  private readonly objectives = new Map<string, SloObjective>()
  private readonly samples = new Map<string, SloSample[]>()
  private readonly maxSamplesPerObjective: number

  constructor(options: { maxSamplesPerObjective?: number } = {}) {
    const cap = options.maxSamplesPerObjective ?? 10_000
    if (!Number.isInteger(cap) || cap < 1) {
      throw new ResilienceArgumentError('maxSamplesPerObjective must be an integer >= 1', { cap })
    }
    this.maxSamplesPerObjective = cap
  }

  /** Register an objective; ids are unique. */
  register(objective: SloObjective): void {
    if (!objective.id.trim()) throw new ResilienceArgumentError('SLO id must be a non-empty string')
    if (!objective.objective.trim()) {
      throw new ResilienceArgumentError(`SLO "${objective.id}" must name what it measures`)
    }
    if (!Number.isFinite(objective.targetPct) || objective.targetPct <= 0 || objective.targetPct > 100) {
      throw new ResilienceArgumentError(`SLO "${objective.id}" needs 0 < targetPct <= 100`, {
        targetPct: objective.targetPct
      })
    }
    if (!Number.isFinite(objective.windowMs) || objective.windowMs <= 0) {
      throw new ResilienceArgumentError(`SLO "${objective.id}" needs a positive windowMs`, {
        windowMs: objective.windowMs
      })
    }
    if (this.objectives.has(objective.id)) {
      throw new ResilienceArgumentError(`SLO "${objective.id}" is already registered`, { sloId: objective.id })
    }
    this.objectives.set(objective.id, objective)
    this.samples.set(objective.id, [])
  }

  /** Registered objective ids, in registration order. */
  ids(): readonly string[] {
    return [...this.objectives.keys()]
  }

  /** The registered objective. */
  objective(id: string): SloObjective {
    return this.require(id)
  }

  /** Record one event; old samples beyond the window are dropped as it goes. */
  record(id: string, good: boolean, at: number): void {
    const objective = this.require(id)
    assertTimestamp(at)
    const list = this.samples.get(id)
    if (!list) return
    list.push({ at, good })
    while (list.length > 0 && list[0].at < at - objective.windowMs) list.shift()
    if (list.length > this.maxSamplesPerObjective) list.splice(0, list.length - this.maxSamplesPerObjective)
  }

  /** The objective's standing at `at`. */
  window(id: string, at: number): SloWindow {
    const objective = this.require(id)
    assertTimestamp(at)
    const list = (this.samples.get(id) ?? []).filter(
      (sample) => sample.at >= at - objective.windowMs && sample.at <= at
    )
    const samples = list.length
    const good = list.filter((sample) => sample.good).length
    const bad = samples - good
    const attainmentPct = samples === 0 ? 100 : round((good / samples) * 100, 2)
    const budgetShare = (100 - objective.targetPct) / 100
    const badShare = samples === 0 ? 0 : bad / samples
    const burnRate =
      budgetShare === 0 ? (bad > 0 ? Number.POSITIVE_INFINITY : 0) : round(badShare / budgetShare, 3)
    const errorBudgetPct =
      budgetShare === 0
        ? bad > 0
          ? 0
          : 100
        : samples === 0
          ? 100
          : round(Math.max(0, 1 - badShare / budgetShare) * 100, 2)
    return {
      sloId: objective.id,
      objective: objective.objective,
      targetPct: objective.targetPct,
      samples,
      good,
      bad,
      attainmentPct,
      errorBudgetPct,
      burnRate,
      burning: burnRate > 1,
      windowMs: objective.windowMs,
      windowStartAt: samples === 0 ? null : list[0].at,
      windowEndAt: samples === 0 ? null : list[samples - 1].at
    }
  }

  /** Throw when the objective's error budget is spent; use as a gate. */
  assertWithinBudget(id: string, at: number): SloWindow {
    const window = this.window(id, at)
    if (window.errorBudgetPct <= 0) throw new SloBudgetExhaustedError(id, window.errorBudgetPct)
    return window
  }

  /** Every objective's window at `at`. */
  rollup(at: number): readonly SloWindow[] {
    return this.ids().map((id) => this.window(id, at))
  }

  /** Ids of every objective currently burning faster than allowed. */
  burning(at: number): readonly string[] {
    return this.rollup(at).filter((window) => window.burning).map((window) => window.sloId)
  }

  /** Start a new period for one objective. */
  reset(id: string): void {
    this.require(id)
    this.samples.set(id, [])
  }

  /** Counts across the ledger. */
  stats(): { objectives: number; samples: number } {
    let samples = 0
    for (const list of this.samples.values()) samples += list.length
    return { objectives: this.objectives.size, samples }
  }

  private require(id: string): SloObjective {
    const objective = this.objectives.get(id)
    if (!objective) throw new UnknownIdError('SLO', id, this.ids())
    return objective
  }
}
