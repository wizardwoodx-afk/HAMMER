/**
 * SelfImpulse — evals: the domain shapes.
 *
 * The evaluation harness scores coworkers against scenarios. A **scenario**
 * is a task prompt (`instructions`) plus a **rubric** — a weighted list of
 * machine-checkable criteria — and a deadline. A **run** is one scenario
 * executed by one coworker through the `EvalTurnRunner` port, with the
 * turn's output text, recorded tool calls, usage accounting and turn count
 * captured for the rubric to score.
 *
 * ## Rubric kinds
 *
 * | kind | checks | parameters |
 * |------|--------|------------|
 * | `keyword` | case-insensitive occurrences of a keyword in the output | `keyword`, `minCount` (default 1) |
 * | `regex` | full match of a pattern over the whole output | `pattern`, `flags` |
 * | `json_contains` | deep-path lookup on the parsed JSON output | `path` (`a.b[0].c`), optional `value` |
 * | `length_bounds` | output length within inclusive bounds | `min`/`max`, `unit` (chars/words/lines) |
 * | `tool_used` | a named tool appears in the recorded tool calls | `tool`, `minTimes`, `requireOk` |
 * | `no_tool_used` | zero tool calls (or a named tool absent) | optional `tool` |
 * | `max_turns` | the turn count stays at or under a ceiling | `max` |
 *
 * ## Ids
 *
 * - Scenario ids are human-authored slugs (`engineer-fix-failing-test`): they
 *   name the *content* of a scenario, must stay stable across reruns for
 *   report aggregation, and travel inside receipt subjects.
 * - Run ids are minted locally in the exact shared id format with an `eval_`
 *   prefix (10 base-31 timestamp chars + 14 random chars): sortable by
 *   creation time, collision-resistant, without squatting another entity's
 *   shared prefix.
 */

// ---------------------------------------------------------------------------
// Ids
// ---------------------------------------------------------------------------

/** A minted eval run id (`eval_` + 10 base-31 timestamp chars + 14 random). */
export type EvalRunId = string

/** The id format: `eval_` followed by 24 lowercase base-31 characters. */
export const EVAL_RUN_ID_RE = /^eval_[0-9a-z]{24}$/

/** A scenario id: a lowercase slug naming the scenario's content. */
export type EvalScenarioId = string

/** Legal scenario ids: slug shape, 3..96 chars. */
export const SCENARIO_ID_RE = /^[a-z0-9][a-z0-9-]{2,95}$/

// ---------------------------------------------------------------------------
// Usage accounting
// ---------------------------------------------------------------------------

/** What one evaluated turn cost, in the shared usage vocabulary. */
export interface EvalUsage {
  inputTokens: number
  outputTokens: number
  costMicros: number
}

/** A real zero-usage record (error runs). */
export function zeroEvalUsage(): EvalUsage {
  return { inputTokens: 0, outputTokens: 0, costMicros: 0 }
}

// ---------------------------------------------------------------------------
// Rubric items (discriminated by `kind`)
// ---------------------------------------------------------------------------

/** Every rubric kind the harness can check. */
export type RubricKind =
  | 'keyword'
  | 'regex'
  | 'json_contains'
  | 'length_bounds'
  | 'tool_used'
  | 'no_tool_used'
  | 'max_turns'

/** The unit a `length_bounds` criterion counts the output in. */
export type LengthUnit = 'chars' | 'words' | 'lines'

/** Base fields every rubric item carries. */
export interface RubricItemBase {
  /** Unique id within the scenario's rubric. */
  id: string
  /** The human statement of what "good" means. */
  criterion: string
  /** Positive contribution to the weighted score. */
  weight: number
}

/** Case-insensitive keyword occurrence count at or above `minCount`. */
export interface KeywordRubricItem extends RubricItemBase {
  kind: 'keyword'
  keyword: string
  /** Minimum case-insensitive occurrences (default 1). */
  minCount?: number
}

/** A pattern that must match the *whole* output (anchored at both ends). */
export interface RegexRubricItem extends RubricItemBase {
  kind: 'regex'
  /** JavaScript regex source. Anchoring is added by the checker. */
  pattern: string
  /** Regex flags; `g` and `m` are rejected (they break full-match semantics). */
  flags?: string
}

/**
 * A deep-path lookup on the parsed JSON output: `path` uses the syntax
 * `a.b[0].c` (dots for object keys, brackets for array indexes, quoted
 * keys for keys containing dots or spaces). When `value` is omitted the
 * criterion passes if the path resolves; when present, the resolved value
 * must deep-equal it (JSON semantics).
 */
export interface JsonContainsRubricItem extends RubricItemBase {
  kind: 'json_contains'
  /** Deep path, e.g. `summary.method` or `rows[0].status`. */
  path: string
  /** Optional expected value; deep JSON equality when present. */
  value?: unknown
}

/** Output length within inclusive bounds, counted per `unit`. */
export interface LengthBoundsRubricItem extends RubricItemBase {
  kind: 'length_bounds'
  /** Inclusive lower bound (omitted → no lower bound). */
  min?: number
  /** Inclusive upper bound (omitted → no upper bound). */
  max?: number
  /** What is counted (default `chars`). */
  unit?: LengthUnit
}

/** A named tool must appear in the recorded tool calls. */
export interface ToolUsedRubricItem extends RubricItemBase {
  kind: 'tool_used'
  /** Exact tool name, e.g. `read_file`, `exec_command`. */
  tool: string
  /** Minimum matching calls (default 1). */
  minTimes?: number
  /** When true, matching calls must also have succeeded. */
  requireOk?: boolean
}

/** No tool calls at all — or, when `tool` is given, that tool absent. */
export interface NoToolUsedRubricItem extends RubricItemBase {
  kind: 'no_tool_used'
  /** Optional: only assert this specific tool was not used. */
  tool?: string
}

/** The turn count recorded for the run stays at or under `max`. */
export interface MaxTurnsRubricItem extends RubricItemBase {
  kind: 'max_turns'
  max: number
}

/** One machine-checkable criterion of a scenario's rubric. */
export type RubricItem =
  | KeywordRubricItem
  | RegexRubricItem
  | JsonContainsRubricItem
  | LengthBoundsRubricItem
  | ToolUsedRubricItem
  | NoToolUsedRubricItem
  | MaxTurnsRubricItem

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

/** One evaluable task: a prompt, a rubric and a deadline. */
export interface EvalScenario {
  /** Slug id, stable across reruns (names the scenario's content). */
  id: EvalScenarioId
  /** Human-facing scenario name. */
  name: string
  /** What the scenario exercises and why the rubric looks like it does. */
  description: string
  /** The task prompt sent to the coworker under evaluation. */
  instructions: string
  /** Weighted, machine-checkable success criteria. */
  rubric: RubricItem[]
  /** Wall-clock deadline for one run, in milliseconds. */
  timeoutMs: number
  /** Free-form grouping tags (validated, optional). */
  tags?: string[]
}

// ---------------------------------------------------------------------------
// Run observations (what the port reports back)
// ---------------------------------------------------------------------------

/** One tool call recorded during an eval turn. */
export interface EvalToolCall {
  /** Tool name exactly as recorded by the host runtime. */
  tool: string
  /** Whether the call succeeded. */
  ok: boolean
}

/**
 * What an eval run observed of a coworker turn: the output text and usage,
 * extended with the tool-call trace and the engine turn count — both
 * optional so a minimal port still satisfies the shape (a port that cannot
 * observe tools reports none, and a turn that did not loop is one turn).
 */
export interface EvalTurnObservation {
  text: string
  usage: EvalUsage
  /** Tool calls recorded during the turn, in call order. */
  toolCalls?: EvalToolCall[]
  /** Engine turns the host used to answer (>= 1; absent → 1). */
  turns?: number
}

// ---------------------------------------------------------------------------
// Verdicts and results
// ---------------------------------------------------------------------------

/** The outcome of one rubric criterion applied to one run. */
export interface RubricVerdict {
  /** The rubric item id the verdict belongs to. */
  itemId: string
  /** The item's kind (echoed so consumers can pivot without a join). */
  kind: RubricKind
  /** The item's criterion statement. */
  criterion: string
  /** The item's weight (echoed). */
  weight: number
  /** Whether the criterion held. */
  passed: boolean
  /** Human-readable evidence: match counts, resolved paths, bounds. */
  reason: string
}

/** The rubric applied to one run: per-criterion verdicts + the weighted score. */
export interface EvalRunResult {
  verdicts: RubricVerdict[]
  /** Weighted score 0..100: 100 · Σ(weight·passed) / Σ(weight). */
  score: number
  /** True when every criterion passed (equivalently score 100). */
  passed: boolean
}

/** Why a run errored (port failure or scenario timeout). */
export interface EvalRunError {
  code: string
  message: string
}

/** The outcome status of a run. */
export type EvalRunStatus = 'completed' | 'error'

// ---------------------------------------------------------------------------
// Run records
// ---------------------------------------------------------------------------

/**
 * One persisted eval run: the full observation, the applied rubric, the
 * score, and the receipt binding it to the audit chain. Error runs (port
 * failure or timeout) carry `status: 'error'`, an empty verdict list, a
 * score of 0 and `passed: false` — they still count as failing runs in
 * every aggregate.
 */
export interface EvalRunRecord {
  /** `eval_…` run id. */
  id: EvalRunId
  /** The scenario's slug id (join key for reports). */
  scenarioId: EvalScenarioId
  /** The scenario's name at run time (scenario content may evolve later). */
  scenarioName: string
  /** The coworker whose turn was evaluated (`cwk_…`). */
  coworkerId: string
  /** ISO timestamp when the run started. */
  startedAt: string
  /** ISO timestamp when the run settled (completed or errored). */
  finishedAt: string
  /** Wall-clock duration in milliseconds. */
  durationMs: number
  status: EvalRunStatus
  /** The exact prompt sent (the scenario's instructions). */
  prompt: string
  /** The output text the coworker produced (empty on error runs). */
  outputText: string
  /** Tool calls recorded during the run. */
  toolCalls: EvalToolCall[]
  /** Engine turns used (>= 1; 0 on error runs). */
  turns: number
  /** Provider usage accounting for the run. */
  usage: EvalUsage
  /** Per-criterion verdicts (empty on error runs). */
  verdicts: RubricVerdict[]
  /** Weighted score 0..100 (0 on error runs). */
  score: number
  /** Whether every criterion passed. */
  passed: boolean
  /** Error details for `status: 'error'` runs; null otherwise. */
  error: EvalRunError | null
  /** The receipt id when a receipt was appended, else null. */
  receiptId: string | null
  /** The run this run re-ran (for flakiness measurement), else null. */
  rerunOf: EvalRunId | null
}

/** The persisted mirror document shape: the run map keyed by run id. */
export interface EvalsFileState {
  runs: Record<string, EvalRunRecord>
}

// ---------------------------------------------------------------------------
// Reporting shapes
// ---------------------------------------------------------------------------

/** Aggregated statistics over every run of one scenario. */
export interface ScenarioAggregate {
  scenarioId: EvalScenarioId
  /** The scenario name as recorded by the newest run. */
  scenarioName: string
  /** Total runs recorded. */
  runs: number
  /** Runs that completed (as opposed to erroring). */
  completed: number
  /** Runs that errored (port failure or timeout). */
  errors: number
  /** Runs that passed every rubric criterion. */
  passes: number
  /** passes / runs (0 when no runs). */
  passRate: number
  /** Mean weighted score 0..100 over all runs (errors count 0). */
  avgScore: number
  /** Mean costMicros over all runs. */
  avgCostMicros: number
  /** Mean input tokens over all runs. */
  avgInputTokens: number
  /** Mean output tokens over all runs. */
  avgOutputTokens: number
  /** Mean engine turns over completed runs. */
  avgTurns: number
  /** Adjacent verdict flips in chronological order (see flakiness). */
  verdictFlips: number
  /** verdictFlips / max(1, runs − 1): 0 when fewer than two runs. */
  flakiness: number
  /** ISO timestamp of the first run. */
  firstRunAt: string
  /** ISO timestamp of the last run. */
  lastRunAt: string
}

/** One row of the suite's weakest-first ordering. */
export interface WeakestScenarioRow {
  scenarioId: EvalScenarioId
  passRate: number
  avgScore: number
}

/** Suite-level totals over every aggregated scenario. */
export interface SuiteTotals {
  scenarios: number
  runs: number
  passes: number
  passRate: number
  avgScore: number
  avgCostMicros: number
  /** Scenario ids ordered by pass rate ascending, then by scenario id. */
  weakestFirst: WeakestScenarioRow[]
}

/** A full report: per-scenario aggregates plus suite totals. */
export interface EvalReportSummary {
  generatedAt: string
  scenarios: ScenarioAggregate[]
  totals: SuiteTotals
}
