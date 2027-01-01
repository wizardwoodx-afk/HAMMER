/**
 * Execution model for the self-test harness.
 *
 * `runDiagnosticCheck` is the one path every check takes: it bounds the body
 * with a timeout, measures its duration, and converts a thrown error into a
 * failed check. `DiagnosticRegistry` runs suites sequentially so a diagnostics
 * run does not load the parts of the app it is measuring, then folds the
 * checks into a report.
 */

import type {
  DiagnosticCategory,
  DiagnosticCheck,
  DiagnosticOverall,
  DiagnosticReport,
  DiagnosticStatus,
  DiagnosticSummary,
  DiagnosticSuite
} from './types'

/** Default wall-clock budget for one check body. */
export const DEFAULT_DIAGNOSTIC_TIMEOUT_MS = 10_000

/** Status a check body may return. Throwing is the way to signal `fail`. */
export interface DiagnosticOutcome {
  readonly status?: DiagnosticStatus
  readonly detail: string
  readonly metrics?: Readonly<Record<string, number>>
}

/** Identity and body of one check. */
export interface DiagnosticCheckSpec {
  readonly id: string
  readonly name: string
  readonly category: DiagnosticCategory
  /** Overrides the default budget for this check. */
  readonly timeoutMs?: number
  readonly run: () => string | DiagnosticOutcome | void | Promise<string | DiagnosticOutcome | void>
}

/** Reject with `message` if `promise` has not settled within `timeoutMs`. */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), Math.max(0, timeoutMs))
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/** Error message without relying on the error being an Error instance. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Build the final check record, rounding duration for stable reports. */
function makeCheck(
  spec: DiagnosticCheckSpec,
  status: DiagnosticStatus,
  durationMs: number,
  detail: string,
  metrics?: Readonly<Record<string, number>>
): DiagnosticCheck {
  return {
    id: spec.id,
    name: spec.name,
    category: spec.category,
    status,
    durationMs: Math.max(0, Math.round(durationMs * 1_000) / 1_000),
    detail,
    ...(metrics !== undefined ? { metrics } : {})
  }
}

/**
 * Run one check body with a bounded budget. A returned string is a bare pass;
 * a returned object supplies status, detail, and metrics; `void` is a bare
 * pass with detail `ok`; anything thrown (including a timeout) is a fail.
 */
export async function runDiagnosticCheck(
  spec: DiagnosticCheckSpec,
  defaultTimeoutMs: number = DEFAULT_DIAGNOSTIC_TIMEOUT_MS
): Promise<DiagnosticCheck> {
  const startedAt = performance.now()
  const elapsed = (): number => performance.now() - startedAt
  const timeoutMs = spec.timeoutMs ?? defaultTimeoutMs
  try {
    const outcome = await withTimeout(
      Promise.resolve(spec.run()),
      timeoutMs,
      `check "${spec.id}" exceeded its ${timeoutMs}ms budget`
    )
    if (typeof outcome === 'string') {
      return makeCheck(spec, 'pass', elapsed(), outcome)
    }
    if (outcome !== null && typeof outcome === 'object') {
      const status: DiagnosticStatus = outcome.status ?? 'pass'
      return makeCheck(spec, status, elapsed(), outcome.detail, outcome.metrics)
    }
    return makeCheck(spec, 'pass', elapsed(), 'ok')
  } catch (error) {
    return makeCheck(spec, 'fail', elapsed(), messageOf(error))
  }
}

/** Options for `DiagnosticRegistry.runAll`. */
export interface DiagnosticRunOptions {
  /** Restrict the run to these categories, at suite and check level. */
  readonly categories?: readonly DiagnosticCategory[]
  /** Per-check budget. The suite batch guard is derived from this value. */
  readonly timeoutMs?: number
}

/** A suite batch may consume at most this many per-check budgets. */
const SUITE_BATCH_MULTIPLIER = 10

/** Suite batch budget floor, so a small per-check value cannot wedge a run. */
const SUITE_BATCH_FLOOR_MS = 30_000

/** Registry of suites. Each run gets its own instance; none are global. */
export class DiagnosticRegistry {
  private readonly suites = new Map<string, DiagnosticSuite>()

  /** Register a suite; using an existing id replaces it in place. */
  register(suite: DiagnosticSuite): this {
    this.suites.set(suite.id, suite)
    return this
  }

  /** Registered suites in registration order. */
  list(): readonly DiagnosticSuite[] {
    return [...this.suites.values()]
  }

  /**
   * Run the selected suites in registration order and tally their checks.
   * A suite that throws or overruns its batch budget becomes a synthetic
   * failed check instead of stopping the run.
   */
  async runAll(options: DiagnosticRunOptions = {}): Promise<DiagnosticReport> {
    const selected =
      options.categories !== undefined ? new Set<DiagnosticCategory>(options.categories) : null
    const perCheckMs = options.timeoutMs ?? DEFAULT_DIAGNOSTIC_TIMEOUT_MS
    const batchMs = Math.max(perCheckMs * SUITE_BATCH_MULTIPLIER, SUITE_BATCH_FLOOR_MS)

    const startedAt = Date.now()
    const checks: DiagnosticCheck[] = []

    for (const suite of this.suites.values()) {
      if (selected !== null && !selected.has(suite.category)) continue
      let suiteChecks: readonly DiagnosticCheck[]
      try {
        suiteChecks = await withTimeout(
          suite.checks(),
          batchMs,
          `diagnostics suite "${suite.id}" exceeded its ${batchMs}ms batch budget`
        )
      } catch (error) {
        checks.push({
          id: `suite.${suite.id}`,
          name: `${suite.name} could not run`,
          category: suite.category,
          status: 'fail',
          durationMs: 0,
          detail: messageOf(error)
        })
        continue
      }
      for (const check of suiteChecks) {
        if (selected !== null && !selected.has(check.category)) continue
        checks.push(check)
      }
    }

    const summary = summarize(checks)
    return {
      startedAt,
      endedAt: Date.now(),
      checks,
      summary,
      overall: overallOf(summary)
    }
  }
}

/** Tally check statuses. */
function summarize(checks: readonly DiagnosticCheck[]): DiagnosticSummary {
  let pass = 0
  let warn = 0
  let fail = 0
  let skip = 0
  for (const check of checks) {
    if (check.status === 'pass') pass++
    else if (check.status === 'warn') warn++
    else if (check.status === 'fail') fail++
    else skip++
  }
  return { pass, warn, fail, skip }
}

/** Fold a summary into the overall verdict. */
function overallOf(summary: DiagnosticSummary): DiagnosticOverall {
  if (summary.fail > 0) return 'unhealthy'
  if (summary.warn > 0) return 'degraded'
  return 'healthy'
}

const STATUS_LABELS: Readonly<Record<DiagnosticStatus, string>> = Object.freeze({
  pass: 'PASS',
  warn: 'WARN',
  fail: 'FAIL',
  skip: 'SKIP'
})

/** Render a report as aligned multi-line text for logs and diagnostics output. */
export function formatDiagnosticReport(report: DiagnosticReport): string {
  const durationMs = report.endedAt - report.startedAt
  const lines: string[] = [
    'Diagnostics',
    `Started:  ${new Date(report.startedAt).toISOString()}`,
    `Duration: ${durationMs}ms (${report.checks.length} checks)`,
    `Overall:  ${report.overall.toUpperCase()} — ` +
      `${report.summary.pass} pass, ${report.summary.warn} warn, ` +
      `${report.summary.fail} fail, ${report.summary.skip} skip`,
    ''
  ]
  for (const check of report.checks) {
    const metrics =
      check.metrics === undefined
        ? ''
        : ` ${Object.entries(check.metrics)
            .map(([key, value]) => `${key}=${value}`)
            .join(' ')}`
    lines.push(
      `[${STATUS_LABELS[check.status]}] ${check.id} (${check.durationMs}ms)${metrics}\n` +
        `        ${check.name} — ${check.detail}`
    )
  }
  return lines.join('\n')
}
