/**
 * Result and reporting types for the built-in self-test harness.
 *
 * A suite is a named group of checks. Each check is an assertion about a
 * contract of the running application, together with the evidence needed to
 * understand a failure. The registry executes suites and folds their checks
 * into a report; nothing in this tree keeps state between runs.
 */

/** Families a check can belong to. Used to run a focused subset of checks. */
export type DiagnosticCategory = 'integrity' | 'tools' | 'runtime'

/** All categories, in canonical order. */
export const DIAGNOSTIC_CATEGORIES: readonly DiagnosticCategory[] = Object.freeze([
  'integrity',
  'tools',
  'runtime'
])

/**
 * Check outcome. `pass` is the only healthy state; `warn` marks a soft
 * deviation that does not break a contract; `fail` marks a broken contract;
 * `skip` marks a check that could not run in this environment.
 */
export type DiagnosticStatus = 'pass' | 'warn' | 'fail' | 'skip'

/** One executed check: its identity, verdict, timing, and evidence. */
export interface DiagnosticCheck {
  /** Stable dotted id, e.g. `tools.cowork.uniqueNames`. */
  readonly id: string
  /** Human sentence shown in logs and diagnostics output. */
  readonly name: string
  readonly category: DiagnosticCategory
  readonly status: DiagnosticStatus
  /** Wall-clock duration of the check body, in milliseconds. */
  readonly durationMs: number
  /** What was verified, or why it failed. Never contains secrets. */
  readonly detail: string
  /** Optional numeric evidence such as counts or ratios. */
  readonly metrics?: Readonly<Record<string, number>>
}

/** Status tallies for a report. */
export interface DiagnosticSummary {
  readonly pass: number
  readonly warn: number
  readonly fail: number
  readonly skip: number
}

/**
 * Overall verdict. Any `fail` is unhealthy; otherwise any `warn` is
 * degraded; otherwise healthy. `skip` does not lower the verdict.
 */
export type DiagnosticOverall = 'healthy' | 'degraded' | 'unhealthy'

/** The complete result of one run. */
export interface DiagnosticReport {
  /** Epoch milliseconds when the run began. */
  readonly startedAt: number
  /** Epoch milliseconds when the run finished. */
  readonly endedAt: number
  /** Checks in execution order. */
  readonly checks: readonly DiagnosticCheck[]
  readonly summary: DiagnosticSummary
  readonly overall: DiagnosticOverall
}

/**
 * A named group of related checks. `checks()` must not reject: a suite-level
 * failure is reported as a failed check instead of aborting the run.
 */
export interface DiagnosticSuite {
  /** Stable id, used as the namespace for emitted check ids. */
  readonly id: string
  readonly name: string
  readonly category: DiagnosticCategory
  checks(): Promise<readonly DiagnosticCheck[]>
}
