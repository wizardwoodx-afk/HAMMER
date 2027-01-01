/**
 * SelfImpulse — evals: report aggregation, flakiness and CSV export.
 *
 * Pure functions over recorded runs, plus a thin `EvalReporter` service
 * over the run store:
 *
 * ## Per-scenario aggregates
 *
 * `aggregateScenarioRuns` folds every run of one scenario into pass rate,
 * mean weighted score, mean cost (tokens + micros) and the **flakiness**
 * measure: ordered chronologically, count the adjacent verdict flips
 * (`passed` changing between consecutive runs) and divide by `runs − 1`.
 * A deterministic scenario never flips (0.0); a coin-flip scenario flips
 * half the time (≈0.5); fewer than two runs define as 0. Error runs count
 * as failures — a run that cannot complete is not a pass.
 *
 * ## Suite totals
 *
 * `aggregateEvalRuns` groups by scenario id, then totals the suite and
 * orders the scenarios weakest-first (pass rate ascending, score
 * ascending, id as the stable tiebreak) — the repair queue a human wants
 * first.
 *
 * ## CSV
 *
 * Both a per-scenario summary document and a per-run detail document,
 * produced through the local RFC 4180 writer: every field quoted when it
 * needs to be, CRLF terminators, no BOM — openable by every spreadsheet
 * and round-trippable through a spec parser.
 */

import { SelfImpulseError } from '@shared/contracts'
import type { EvalStore } from './store'
import type {
  EvalReportSummary,
  EvalRunRecord,
  ScenarioAggregate,
  SuiteTotals,
  WeakestScenarioRow
} from './types'

// ---------------------------------------------------------------------------
// Rounding helpers
// ---------------------------------------------------------------------------

/** Rates and means carry four decimals in reports (enough for 10k runs). */
export const REPORT_DECIMALS = 4

/** Round to the report precision. */
function round(value: number): number {
  const factor = 10 ** REPORT_DECIMALS
  return Math.round(value * factor) / factor
}

// ---------------------------------------------------------------------------
// CSV (RFC 4180)
// ---------------------------------------------------------------------------

/**
 * Render one CSV field: strings are quoted only when they contain a
 * comma, quote or line break (RFC 4180 minimal quoting); embedded quotes
 * double; null/undefined become the empty field; numbers and booleans use
 * their canonical text.
 */
export function csvField(value: unknown): string {
  if (value === null || value === undefined) return ''
  const text =
    typeof value === 'string'
      ? value
      : typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : JSON.stringify(value) ?? ''
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/**
 * Build one RFC 4180 document: a header row plus data rows, every record
 * terminated by CRLF. Values are rendered by {@link csvField}.
 */
export function buildCsv(
  header: readonly unknown[],
  rows: ReadonlyArray<readonly unknown[]>
): string {
  if (!Array.isArray(header) || header.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'buildCsv requires a non-empty header')
  }
  if (!Array.isArray(rows)) {
    throw new SelfImpulseError('INVALID_INPUT', 'buildCsv rows must be an array')
  }
  const lines: string[] = [header.map(csvField).join(',')]
  for (const row of rows) {
    if (!Array.isArray(row)) {
      throw new SelfImpulseError('INVALID_INPUT', 'buildCsv row must be an array')
    }
    lines.push(row.map(csvField).join(','))
  }
  return lines.map((line) => line + '\r\n').join('')
}

// ---------------------------------------------------------------------------
// Chronology
// ---------------------------------------------------------------------------

/**
 * Chronological comparator over runs: by `startedAt`, then by run id —
 * both minted time-sortable, so the tiebreak cannot disagree with the
 * event log for more than a same-millisecond pair.
 */
function compareChronological(a: EvalRunRecord, b: EvalRunRecord): number {
  if (a.startedAt !== b.startedAt) return a.startedAt < b.startedAt ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

// ---------------------------------------------------------------------------
// Flakiness
// ---------------------------------------------------------------------------

/**
 * Adjacent verdict flips over a chronological run sequence: how many
 * consecutive pairs disagree on `passed`.
 */
export function countVerdictFlips(runs: readonly EvalRunRecord[]): number {
  let flips = 0
  for (let i = 1; i < runs.length; i++) {
    if (runs[i - 1].passed !== runs[i].passed) flips++
  }
  return flips
}

/**
 * Flakiness in [0, 1]: verdict flips divided by the number of adjacent
 * pairs. Fewer than two runs (nothing to flip between) define as 0.
 */
export function flakiness(runs: readonly EvalRunRecord[]): number {
  if (runs.length < 2) return 0
  return round(countVerdictFlips(runs) / (runs.length - 1))
}

// ---------------------------------------------------------------------------
// Per-scenario aggregation
// ---------------------------------------------------------------------------

/** Empty-but-typed aggregate for a scenario with no runs. */
export function emptyScenarioAggregate(
  scenarioId: string,
  scenarioName = ''
): ScenarioAggregate {
  return {
    scenarioId,
    scenarioName,
    runs: 0,
    completed: 0,
    errors: 0,
    passes: 0,
    passRate: 0,
    avgScore: 0,
    avgCostMicros: 0,
    avgInputTokens: 0,
    avgOutputTokens: 0,
    avgTurns: 0,
    verdictFlips: 0,
    flakiness: 0,
    firstRunAt: '',
    lastRunAt: ''
  }
}

/**
 * Fold one scenario's runs (any order — they are sorted here) into the
 * aggregate: pass rate, mean weighted score, mean cost, mean turns over
 * completed runs, and flakiness across the chronological verdict
 * sequence.
 */
export function aggregateScenarioRuns(
  scenarioId: string,
  runs: readonly EvalRunRecord[]
): ScenarioAggregate {
  if (typeof scenarioId !== 'string' || scenarioId.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'aggregateScenarioRuns requires a scenario id')
  }
  if (!Array.isArray(runs)) {
    throw new SelfImpulseError('INVALID_INPUT', 'runs must be an array of run records')
  }
  const ordered = [...runs].sort(compareChronological)
  if (ordered.length === 0) return emptyScenarioAggregate(scenarioId)

  let completed = 0
  let errors = 0
  let passes = 0
  let scoreTotal = 0
  let costTotal = 0
  let inputTokens = 0
  let outputTokens = 0
  let turnsTotal = 0
  let scenarioName = ordered[0].scenarioName

  for (const run of ordered) {
    if (run.scenarioId !== scenarioId) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `run ${run.id} belongs to scenario '${run.scenarioId}', not '${scenarioId}'`
      )
    }
    scenarioName = run.scenarioName
    if (run.status === 'completed') {
      completed++
      turnsTotal += run.turns
    } else {
      errors++
    }
    if (run.passed) passes++
    scoreTotal += run.score
    costTotal += run.usage.costMicros
    inputTokens += run.usage.inputTokens
    outputTokens += run.usage.outputTokens
  }

  const n = ordered.length
  const flips = countVerdictFlips(ordered)
  return {
    scenarioId,
    scenarioName,
    runs: n,
    completed,
    errors,
    passes,
    passRate: round(passes / n),
    avgScore: round(scoreTotal / n),
    avgCostMicros: round(costTotal / n),
    avgInputTokens: round(inputTokens / n),
    avgOutputTokens: round(outputTokens / n),
    avgTurns: completed > 0 ? round(turnsTotal / completed) : 0,
    verdictFlips: flips,
    flakiness: n > 1 ? round(flips / (n - 1)) : 0,
    firstRunAt: ordered[0].startedAt,
    lastRunAt: ordered[n - 1].startedAt
  }
}

// ---------------------------------------------------------------------------
// Suite aggregation
// ---------------------------------------------------------------------------

/**
 * Group runs by scenario and aggregate each group. Scenarios come back
 * sorted by scenario id (stable dashboards); use `weakestFirst` inside
 * `SuiteTotals` for the repair-ordering view.
 */
export function aggregateEvalRuns(runs: readonly EvalRunRecord[]): ScenarioAggregate[] {
  const grouped = new Map<string, EvalRunRecord[]>()
  for (const run of runs) {
    const bucket = grouped.get(run.scenarioId)
    if (bucket) bucket.push(run)
    else grouped.set(run.scenarioId, [run])
  }
  const aggregates: ScenarioAggregate[] = []
  for (const [scenarioId, bucket] of grouped) {
    aggregates.push(aggregateScenarioRuns(scenarioId, bucket))
  }
  return aggregates.sort((a, b) => (a.scenarioId < b.scenarioId ? -1 : a.scenarioId > b.scenarioId ? 1 : 0))
}

/**
 * Suite-level totals: scenario count, run count, pass rate and means over
 * all runs, plus the weakest-first ordering (pass rate ascending, then
 * average score ascending, then scenario id).
 */
export function summarizeSuite(
  aggregates: readonly ScenarioAggregate[],
  now: () => number = Date.now
): EvalReportSummary {
  if (!Array.isArray(aggregates)) {
    throw new SelfImpulseError('INVALID_INPUT', 'aggregates must be an array')
  }
  let runs = 0
  let passes = 0
  let scoreTotal = 0
  let costTotal = 0
  for (const aggregate of aggregates) {
    runs += aggregate.runs
    passes += aggregate.passes
    scoreTotal += aggregate.avgScore * aggregate.runs
    costTotal += aggregate.avgCostMicros * aggregate.runs
  }
  const weakest: WeakestScenarioRow[] = aggregates
    .map((a) => ({ scenarioId: a.scenarioId, passRate: a.passRate, avgScore: a.avgScore }))
    .sort((a, b) => {
      if (a.passRate !== b.passRate) return a.passRate - b.passRate
      if (a.avgScore !== b.avgScore) return a.avgScore - b.avgScore
      return a.scenarioId < b.scenarioId ? -1 : a.scenarioId > b.scenarioId ? 1 : 0
    })
  const totals: SuiteTotals = {
    scenarios: aggregates.length,
    runs,
    passes,
    passRate: runs > 0 ? round(passes / runs) : 0,
    avgScore: runs > 0 ? round(scoreTotal / runs) : 0,
    avgCostMicros: runs > 0 ? round(costTotal / runs) : 0,
    weakestFirst: weakest
  }
  return {
    generatedAt: new Date(now()).toISOString(),
    scenarios: [...aggregates],
    totals
  }
}

// ---------------------------------------------------------------------------
// CSV export documents
// ---------------------------------------------------------------------------

/** Header of the per-scenario summary document. */
export const SCENARIO_CSV_HEADER: readonly string[] = [
  'scenario_id',
  'scenario_name',
  'runs',
  'completed',
  'errors',
  'passes',
  'pass_rate',
  'avg_score',
  'avg_cost_micros',
  'avg_input_tokens',
  'avg_output_tokens',
  'avg_turns',
  'verdict_flips',
  'flakiness',
  'first_run_at',
  'last_run_at'
]

/** Header of the per-run detail document. */
export const RUN_CSV_HEADER: readonly string[] = [
  'run_id',
  'scenario_id',
  'coworker_id',
  'started_at',
  'finished_at',
  'duration_ms',
  'status',
  'passed',
  'score',
  'turns',
  'tool_calls',
  'verdicts',
  'input_tokens',
  'output_tokens',
  'cost_micros',
  'receipt_id',
  'rerun_of'
]

/** The per-scenario summary document. */
export function scenarioAggregateCsv(aggregates: readonly ScenarioAggregate[]): string {
  if (!Array.isArray(aggregates)) {
    throw new SelfImpulseError('INVALID_INPUT', 'aggregates must be an array')
  }
  return buildCsv(
    SCENARIO_CSV_HEADER,
    aggregates.map((a) => [
      a.scenarioId,
      a.scenarioName,
      a.runs,
      a.completed,
      a.errors,
      a.passes,
      a.passRate,
      a.avgScore,
      a.avgCostMicros,
      a.avgInputTokens,
      a.avgOutputTokens,
      a.avgTurns,
      a.verdictFlips,
      a.flakiness,
      a.firstRunAt,
      a.lastRunAt
    ])
  )
}

/** The per-run detail document, chronological within each scenario. */
export function evalRunCsv(runs: readonly EvalRunRecord[]): string {
  if (!Array.isArray(runs)) {
    throw new SelfImpulseError('INVALID_INPUT', 'runs must be an array')
  }
  const ordered = [...runs].sort(compareChronological)
  return buildCsv(
    RUN_CSV_HEADER,
    ordered.map((run) => [
      run.id,
      run.scenarioId,
      run.coworkerId,
      run.startedAt,
      run.finishedAt,
      run.durationMs,
      run.status,
      run.passed,
      run.score,
      run.turns,
      run.toolCalls.length,
      run.verdicts.length,
      run.usage.inputTokens,
      run.usage.outputTokens,
      run.usage.costMicros,
      run.receiptId,
      run.rerunOf
    ])
  )
}

// ---------------------------------------------------------------------------
// EvalReporter — the service over the store
// ---------------------------------------------------------------------------

/** Filters the reporter accepts (a subset of the store's run filter). */
export interface EvalReportFilter {
  scenarioId?: string
  coworkerId?: string
}

/**
 * Reporting over the recorded runs: `summary` builds the full report
 * (per-scenario aggregates + suite totals), `scenarioCsv` / `runCsv`
 * produce the export documents, and `verdictFlipsFor` answers the flakiness
 * question for a single scenario without re-folding the rest.
 */
export class EvalReporter {
  readonly #store: EvalStore
  readonly #now: () => number

  constructor(opts: { store: EvalStore; now?: () => number }) {
    if (!opts?.store) {
      throw new SelfImpulseError('INVALID_INPUT', 'EvalReporter requires an eval store')
    }
    this.#store = opts.store
    this.#now = opts.now ?? Date.now
  }

  /** Await the store's boot replay. */
  async ready(): Promise<void> {
    await this.#store.ready()
  }

  /** Every run matching the filter, chronological (the fold's input). */
  async runs(filter: EvalReportFilter = {}): Promise<EvalRunRecord[]> {
    this.#assertFilter(filter)
    return this.#store.list({
      ...(filter.scenarioId !== undefined ? { scenarioId: filter.scenarioId } : {}),
      ...(filter.coworkerId !== undefined ? { coworkerId: filter.coworkerId } : {}),
      limit: 1000
    })
  }

  /**
   * The full report: per-scenario aggregates (sorted by scenario id) and
   * the suite totals with the weakest-first ordering.
   */
  async summary(filter: EvalReportFilter = {}): Promise<EvalReportSummary> {
    const runs = await this.runs(filter)
    return summarizeSuite(aggregateEvalRuns(runs), this.#now)
  }

  /** The per-scenario summary CSV document. */
  async scenarioCsv(filter: EvalReportFilter = {}): Promise<string> {
    const runs = await this.runs(filter)
    return scenarioAggregateCsv(aggregateEvalRuns(runs))
  }

  /** The per-run detail CSV document. */
  async runCsv(filter: EvalReportFilter = {}): Promise<string> {
    const runs = await this.runs(filter)
    return evalRunCsv(runs)
  }

  /** The aggregate of one scenario, or null when it has no runs. */
  async scenarioAggregate(scenarioId: string): Promise<ScenarioAggregate | null> {
    const runs = await this.#store.runsForScenario(scenarioId)
    return runs.length > 0 ? aggregateScenarioRuns(scenarioId, runs) : null
  }

  /** Verdict flips and flakiness for one scenario (0 when fewer than 2 runs). */
  async scenarioFlakiness(
    scenarioId: string
  ): Promise<{ runs: number; flips: number; flakiness: number }> {
    const runs = await this.#store.runsForScenario(scenarioId)
    return {
      runs: runs.length,
      flips: countVerdictFlips(runs),
      flakiness: flakiness(runs)
    }
  }

  /** The per-criterion health rows over the filtered runs (worst first). */
  async criteria(filter: EvalReportFilter = {}): Promise<CriterionBreakdown[]> {
    const runs = await this.runs(filter)
    return criterionBreakdown(runs)
  }

  /** The per-criterion breakdown CSV document. */
  async criterionCsv(filter: EvalReportFilter = {}): Promise<string> {
    const breakdown = await this.criteria(filter)
    return criterionBreakdownCsv(breakdown)
  }

  /** Validate filter inputs; throws `INVALID_INPUT` on malformed values. */
  #assertFilter(filter: EvalReportFilter): void {
    if (filter === null || typeof filter !== 'object') {
      throw new SelfImpulseError('INVALID_INPUT', 'report filter must be an object')
    }
    if (
      filter.coworkerId !== undefined &&
      (typeof filter.coworkerId !== 'string' || filter.coworkerId.length === 0)
    ) {
      throw new SelfImpulseError('INVALID_INPUT', 'coworkerId filter must be a non-empty string')
    }
  }
}

// ---------------------------------------------------------------------------
// Per-criterion breakdown — which criteria fail most
// ---------------------------------------------------------------------------

/** Pass health of one rubric criterion over every completed run. */
export interface CriterionBreakdown {
  scenarioId: string
  itemId: string
  kind: string
  criterion: string
  /** Completed runs that produced a verdict for this criterion. */
  total: number
  passes: number
  passRate: number
}

/**
 * Fold verdicts of every completed run into per-criterion health rows:
 * the "which criterion is the coworker reliably failing" view. Rows are
 * sorted worst pass rate first (then scenario id, then item id) — the
 * coaching list.
 */
export function criterionBreakdown(runs: readonly EvalRunRecord[]): CriterionBreakdown[] {
  const rows = new Map<string, CriterionBreakdown>()
  for (const run of runs) {
    if (run.status !== 'completed') continue
    for (const verdict of run.verdicts) {
      const key = `${run.scenarioId}\u0000${verdict.itemId}`
      let row = rows.get(key)
      if (!row) {
        row = {
          scenarioId: run.scenarioId,
          itemId: verdict.itemId,
          kind: verdict.kind,
          criterion: verdict.criterion,
          total: 0,
          passes: 0,
          passRate: 0
        }
        rows.set(key, row)
      }
      row.total++
      if (verdict.passed) row.passes++
    }
  }
  return [...rows.values()]
    .map((row) => ({ ...row, passRate: round(row.passes / row.total) }))
    .sort((a, b) => {
      if (a.passRate !== b.passRate) return a.passRate - b.passRate
      if (a.scenarioId !== b.scenarioId) return a.scenarioId < b.scenarioId ? -1 : 1
      return a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0
    })
}

/** Header of the per-criterion breakdown document. */
export const CRITERION_CSV_HEADER: readonly string[] = [
  'scenario_id',
  'item_id',
  'kind',
  'criterion',
  'total',
  'passes',
  'pass_rate'
]

/** The per-criterion breakdown CSV document (worst first, as folded). */
export function criterionBreakdownCsv(breakdown: readonly CriterionBreakdown[]): string {
  if (!Array.isArray(breakdown)) {
    throw new SelfImpulseError('INVALID_INPUT', 'breakdown must be an array')
  }
  return buildCsv(
    CRITERION_CSV_HEADER,
    breakdown.map((row) => [
      row.scenarioId,
      row.itemId,
      row.kind,
      row.criterion,
      row.total,
      row.passes,
      row.passRate
    ])
  )
}
