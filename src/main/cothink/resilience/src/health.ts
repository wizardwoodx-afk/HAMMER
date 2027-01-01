/**
 * Health probes: a registry of named checks with rolling history, honest
 * status, and a rollup the runtime can read at a glance.
 *
 * A probe reports one of three statuses, matching the reliability notes:
 * healthy (recent pass rate >= 0.8), flaky (>= 0.5), failing (below that).
 * The registry owns no clock: the caller stamps every run.
 */

import { assertTimestamp } from './clock.js'
import { ResilienceArgumentError, UnknownIdError } from './errors.js'

/** Probe status, from the reliability vocabulary. */
export const ProbeStatus = {
  Healthy: 'healthy',
  Flaky: 'flaky',
  Failing: 'failing'
} as const

export type ProbeStatusValue = (typeof ProbeStatus)[keyof typeof ProbeStatus]

/** What a probe watches and how often it should run. */
export interface ProbeSpec {
  readonly id: string
  readonly name: string
  readonly target: string
  readonly cadenceMs: number
  readonly timeoutMs: number
}

/** One probe run's result. */
export interface ProbeReport {
  readonly probeId: string
  readonly target: string
  readonly status: ProbeStatusValue
  readonly latencyMs: number
  readonly at: number
}

/** A probe check may return a bare verdict or a latency-tagged one. */
export type ProbeCheckResult = boolean | { readonly ok: boolean; readonly latencyMs?: number }

/** The check a probe runs; a throw counts as a failed probe and is kept as its error. */
export type ProbeCheck = () => ProbeCheckResult

/** Pass rate at or above which a probe is healthy. */
export const HEALTHY_PASS_RATE = 0.8
/** Pass rate at or above which a probe is flaky rather than failing. */
export const FLAKY_PASS_RATE = 0.5
/** How many runs the rolling history keeps. */
export const PROBE_HISTORY_LIMIT = 10
/** How many of the most recent runs the status judges. */
export const PROBE_RECENT_WINDOW = 5

/** Map a recent pass rate onto the three-value status vocabulary. */
export function probeStatusFor(passRate: number): ProbeStatusValue {
  if (passRate >= HEALTHY_PASS_RATE) return 'healthy'
  if (passRate >= FLAKY_PASS_RATE) return 'flaky'
  return 'failing'
}

/** Count statuses across reports and name the worst one. */
export function healthRollup(reports: readonly ProbeReport[]): {
  healthy: number
  flaky: number
  failing: number
  worst: ProbeStatusValue
} {
  let healthy = 0
  let flaky = 0
  let failing = 0
  for (const report of reports) {
    if (report.status === 'healthy') healthy++
    else if (report.status === 'flaky') flaky++
    else failing++
  }
  const worst: ProbeStatusValue = failing > 0 ? 'failing' : flaky > 0 ? 'flaky' : 'healthy'
  return { healthy, flaky, failing, worst }
}

interface ProbeEntry {
  readonly spec: ProbeSpec
  history: boolean[]
  lastRanAt: number | null
  lastReport: ProbeReport | null
  lastError: string | null
}

/** A registry of probes: register once, run with a stamped time, read the rollup. */
export class HealthRegistry {
  private readonly probes = new Map<string, ProbeEntry>()

  /** Register a probe; ids are unique and cadence/timeout must be positive. */
  register(spec: ProbeSpec): void {
    if (!spec.id.trim()) throw new ResilienceArgumentError('probe id must be a non-empty string')
    if (!Number.isFinite(spec.cadenceMs) || spec.cadenceMs <= 0) {
      throw new ResilienceArgumentError(`probe "${spec.id}" needs a positive cadenceMs`, { cadenceMs: spec.cadenceMs })
    }
    if (!Number.isFinite(spec.timeoutMs) || spec.timeoutMs <= 0) {
      throw new ResilienceArgumentError(`probe "${spec.id}" needs a positive timeoutMs`, { timeoutMs: spec.timeoutMs })
    }
    if (this.probes.has(spec.id)) {
      throw new ResilienceArgumentError(`probe "${spec.id}" is already registered`, { probeId: spec.id })
    }
    this.probes.set(spec.id, { spec, history: [], lastRanAt: null, lastReport: null, lastError: null })
  }

  /** Registered probe ids, in registration order. */
  ids(): readonly string[] {
    return [...this.probes.keys()]
  }

  has(id: string): boolean {
    return this.probes.has(id)
  }

  /** The registered spec for a probe. */
  spec(id: string): ProbeSpec {
    return this.require(id).spec
  }

  /** Run one probe round at `at`; a throwing check records a failure with its error kept. */
  run(id: string, at: number, check: ProbeCheck): ProbeReport {
    assertTimestamp(at)
    const entry = this.require(id)
    let ok = false
    let latencyMs = 0
    entry.lastError = null
    try {
      const result = check()
      if (typeof result === 'boolean') {
        ok = result
      } else {
        ok = result.ok
        if (typeof result.latencyMs === 'number' && Number.isFinite(result.latencyMs) && result.latencyMs >= 0) {
          latencyMs = result.latencyMs
        }
      }
    } catch (error) {
      ok = false
      entry.lastError = error instanceof Error ? error.message : String(error)
    }
    entry.history.push(ok)
    if (entry.history.length > PROBE_HISTORY_LIMIT) entry.history.shift()
    entry.lastRanAt = at
    const report: ProbeReport = {
      probeId: id,
      target: entry.spec.target,
      status: this.statusOf(entry),
      latencyMs,
      at
    }
    entry.lastReport = report
    return report
  }

  /** Whether the probe's cadence has elapsed since its last run. */
  due(id: string, at: number): boolean {
    assertTimestamp(at)
    const entry = this.require(id)
    return entry.lastRanAt === null || at - entry.lastRanAt >= entry.spec.cadenceMs
  }

  /** Rolling pass/fail history, oldest first. */
  history(id: string): readonly boolean[] {
    return [...this.require(id).history]
  }

  /** The most recent report, if the probe has run. */
  lastReport(id: string): ProbeReport | null {
    return this.require(id).lastReport
  }

  /** The error from the most recent run, if its check threw. */
  lastError(id: string): string | null {
    return this.require(id).lastError
  }

  /** Runs, lifetime pass rate, and the last latency for one probe. */
  stats(id: string): { runs: number; passRate: number; lastLatencyMs: number } {
    const entry = this.require(id)
    const runs = entry.history.length
    const passed = entry.history.filter((ok) => ok).length
    return { runs, passRate: runs === 0 ? 0 : passed / runs, lastLatencyMs: entry.lastReport?.latencyMs ?? 0 }
  }

  /** The last report of every probe that has run, in registration order. */
  reports(): readonly ProbeReport[] {
    const reports: ProbeReport[] = []
    for (const entry of this.probes.values()) {
      if (entry.lastReport) reports.push(entry.lastReport)
    }
    return reports
  }

  /** Count statuses across the latest reports. */
  rollup(): { healthy: number; flaky: number; failing: number; worst: ProbeStatusValue } {
    return healthRollup(this.reports())
  }

  /** The worst status currently reported. */
  worst(): ProbeStatusValue {
    return this.rollup().worst
  }

  private statusOf(entry: ProbeEntry): ProbeStatusValue {
    const recent = entry.history.slice(-PROBE_RECENT_WINDOW)
    const passRate = recent.length === 0 ? 0 : recent.filter((ok) => ok).length / recent.length
    return probeStatusFor(passRate)
  }

  private require(id: string): ProbeEntry {
    const entry = this.probes.get(id)
    if (!entry) throw new UnknownIdError('probe', id, this.ids())
    return entry
  }
}
