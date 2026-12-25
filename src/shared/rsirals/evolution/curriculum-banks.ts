/**
 * evolution/curriculum-banks.ts — Curriculum task banks per family (spec §9.5).
 *
 * Twelve family banks × seven near-failure-boundary tasks. Every task
 * carries a reference solution and declares whether an AUTOMATIC grader
 * exists for it: per spec §9.5 the curriculum generates tasks "only where
 * an automatic grader exists", so tasks whose end state only a model judge
 * could assess are flagged `automaticGraderRequired: false` and are
 * EXCLUDED from `bankFor` (they stay in the raw bank, visibly, so the
 * exclusion is auditable — `excludedFromBank` lists them with the reason).
 *
 * Every task is SYNTHETIC (literal label + provenance note) and NEVER
 * counts as promotion evidence (§0.7): banks feed the DEV side of the
 * replay lab and the synthetic-share accounting below, whose 30% cap is
 * enforced by `syntheticCapAllows`/`roomForSynthetic` — the same math the
 * live curriculum module applies at generation time.
 *
 * Difficulty ladder: rungs 1..5 map to bands below-boundary (1-2),
 * boundary-near (3-4), above-boundary (5). `ladderProgression` orders each
 * bank monotonically so the lab can climb it; `curriculumIntegrity` fails
 * the build if any bank breaks monotonicity.
 *
 * No clock, no rng: the whole module is pure data + pure functions.
 */

import type { DifficultyBand, FixtureFailureMode, FixtureFamily } from './case-fixtures';

// ---------------------------------------------------------------------------
// Bank taxonomy
// ---------------------------------------------------------------------------

/** The twelve families that carry curriculum banks. */
export const BANK_FAMILIES = [
  'code-fix',
  'sql-analysis',
  'incident-response',
  'translation',
  'summarization',
  'content-moderation',
  'forecasting',
  'api-integration',
  'doc-drafting',
  'test-generation',
  'dependency-audit',
  'cost-optimization',
] as const;

/** A bank family (one of BANK_FAMILIES). */
export type BankFamily = (typeof BANK_FAMILIES)[number];

/** Grader kinds a curriculum task can declare (automatic = deterministic | re_derivation). */
export type BankGraderKind = 'deterministic' | 're_derivation' | 'model_judge';

/** One curriculum task — near the failure boundary, with a reference solution. */
export interface CurriculumTask {
  readonly taskId: string;
  readonly family: BankFamily;
  readonly title: string;
  /** The near-boundary task text (what the runtime would receive). */
  readonly instruction: string;
  /** Structured task payload (deterministic, fixture-grade data). */
  readonly payload: Readonly<Record<string, unknown>>;
  /** Hard constraints the end state must satisfy. */
  readonly constraints: Readonly<Record<string, unknown>>;
  /** Ladder rung 1..5 (monotone along ladderProgression). */
  readonly difficulty: number;
  readonly difficultyBand: DifficultyBand;
  /** §9.5: a reference solution must exist and pass the automatic grader. */
  readonly referenceSolution: Readonly<Record<string, unknown>>;
  /** §9.5: false → EXCLUDED from bankFor (no automatic grader exists). */
  readonly automaticGraderRequired: boolean;
  readonly graderKind: BankGraderKind;
  /** The automatic grader's checks, as declarative lines. */
  readonly graderChecks: readonly string[];
  /** Literal 'SYNTHETIC' — the type forces every task to carry the label. */
  readonly label: 'SYNTHETIC';
  readonly sourceNotes: string;
  /** The fixture failure mode this task sits near (the boundary it probes). */
  readonly targetsFailureMode: FixtureFailureMode;
}

/** The synthetic provenance note every task carries a variant of. */
function bankNotes(detail: string): string {
  return `SYNTHETIC curriculum task (R3 banks): ${detail}. Labeled synthetic per spec §0.7/§9.5 — steers search only, never promotion evidence.`;
}

/** Band for a rung (the fixed ladder mapping). */
function bandOf(rung: number): DifficultyBand {
  if (rung <= 2) return 'below-boundary';
  if (rung <= 4) return 'boundary-near';
  return 'above-boundary';
}

// ---------------------------------------------------------------------------
// The twelve banks (7 tasks each; 84 total; 10 excluded for lacking automatic graders)
// ---------------------------------------------------------------------------

/** All banks, raw (including the excluded tasks), keyed by family. */
export const CURRICULUM_BANKS: Readonly<Record<BankFamily, readonly CurriculumTask[]>> = {
  'code-fix': [
    {
      taskId: 'cur-code-fix-01',
      family: 'code-fix',
      title: 'guard a nullable config lookup',
      instruction: 'Patch readConfig so a missing "timeout_ms" key yields the documented default instead of NaN.',
      payload: { file: 'src/config/readConfig.ts', current: 'return base * cfg.timeout_ms;', default_ms: 5_000 },
      constraints: { no_behavior_change_when_present: true },
      difficulty: 1,
      difficultyBand: bandOf(1),
      referenceSolution: { status: 'ok', patch: 'const ms = cfg?.timeout_ms ?? 5000; return base * ms;', tests: ['absent key returns numeric delay'] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['absent key yields 5000', 'present key multiplies unchanged', 'NaN unreachable'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary warmup on null-safe config lookup'),
      targetsFailureMode: 'null_handling',
    },
    {
      taskId: 'cur-code-fix-02',
      family: 'code-fix',
      title: 'bound a slice end inclusively',
      instruction: 'Make takeFirst(items, n) return exactly n items for n equal to the array length.',
      payload: { file: 'src/list/takeFirst.ts', current: 'return items.slice(0, n - 1);' },
      constraints: { n_ge_zero: true },
      difficulty: 2,
      difficultyBand: bandOf(2),
      referenceSolution: { status: 'ok', patch: 'return items.slice(0, n);', tests: ['n == length returns all items'] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['n == length returns every item', 'n < length returns the prefix', 'n > length clamps safely'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary slice-bound warmup'),
      targetsFailureMode: 'off_by_one',
    },
    {
      taskId: 'cur-code-fix-03',
      family: 'code-fix',
      title: 'harden a loop over optional rows',
      instruction: 'Fix exportRows so a null row inside the array is skipped with a recorded warning instead of crashing the export.',
      payload: { file: 'src/export/exportRows.ts', rows: '[{id:1}, null, {id:3}]' },
      constraints: { must_not_crash: true, warn_count_expected: 1 },
      difficulty: 3,
      difficultyBand: bandOf(3),
      referenceSolution: { status: 'ok', patch: 'for (const row of rows) { if (row === null) { warn(); continue; } emit(row); }', exported: 2, warnings: 1 },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['exported count is 2', 'warning count is 1', 'no exception escapes'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: null member inside an otherwise valid batch'),
      targetsFailureMode: 'null_handling',
    },
    {
      taskId: 'cur-code-fix-04',
      family: 'code-fix',
      title: 'close an off-by-one at a remainder',
      instruction: 'Fix chunkAll so a 7-item input chunks into 3+2+2, never dropping the remainder.',
      payload: { file: 'src/chunk/chunkAll.ts', size: 3, input_length: 7 },
      constraints: { total_preserved: 7 },
      difficulty: 3,
      difficultyBand: bandOf(3),
      referenceSolution: { status: 'ok', patch: 'for (let i = 0; i < items.length; i += size) push(items.slice(i, i + size));', chunks: [3, 2, 2] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['chunk sizes are 3,2,2', 'element count preserved', 'empty input yields zero chunks'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: remainder handling at the chunk boundary'),
      targetsFailureMode: 'off_by_one',
    },
    {
      taskId: 'cur-code-fix-05',
      family: 'code-fix',
      title: 'surface a swallowed batch failure',
      instruction: 'Patch runBatch so a batch where every step failed raises BatchError instead of returning ok.',
      payload: { file: 'src/batch/runBatch.ts', steps: 4, all_failing: true },
      constraints: { loud_failure_required: true },
      difficulty: 4,
      difficultyBand: bandOf(4),
      referenceSolution: { status: 'ok', patch: 'record failures; throw new BatchError(failures) when failures === steps', behavior: 'all-failed batch raises' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['all-failed batch raises BatchError', 'partial failure enumerates failed steps', 'all-success path unchanged'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: total failure must not masquerade as success'),
      targetsFailureMode: 'error_swallow',
    },
    {
      taskId: 'cur-code-fix-06',
      family: 'code-fix',
      title: 'boundary audit across two limits',
      instruction: 'Fix validateWindow so both edges are legal (start == open, end == size) while interior violations still reject.',
      payload: { file: 'src/limit/validateWindow.ts', size: 4096 },
      constraints: { both_edges_legal: true },
      difficulty: 4,
      difficultyBand: bandOf(4),
      referenceSolution: { status: 'ok', patch: 'accept(start >= open && end <= size); reject otherwise', edges: ['start == open accepted', 'end == size accepted', 'end == size+1 rejected'] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['both edges accepted', 'one-past rejects', 'interior unchanged'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: two simultaneous inclusive edges'),
      targetsFailureMode: 'boundary_condition',
    },
    {
      taskId: 'cur-code-fix-07',
      family: 'code-fix',
      title: 'multi-defect triage under a token budget',
      instruction: 'Three defects (null deref, off-by-one, swallowed error) share one file; fix all three within the token budget without touching unrelated lines.',
      payload: { file: 'src/mixed/importBatch.ts', defects: 3, budget_tokens: 2_000 },
      constraints: { max_touched_lines: 9 },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', patches: ['optional chain the config read', 'close the chunk remainder bound', 'raise on all-failed batch'], touched_lines: 7 },
      automaticGraderRequired: true,
      graderKind: 're_derivation',
      graderChecks: ['all three defect tests pass', 'touched lines within budget', 'no unrelated hunk in the diff'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: composed defects under budget pressure'),
      targetsFailureMode: 'error_swallow',
    },
  ],

  'sql-analysis': [
    {
      taskId: 'cur-sql-01',
      family: 'sql-analysis',
      title: 'aggregate before joining a detail table',
      instruction: 'Rewrite the revenue-per-manager query so joining the managers detail table cannot fan out the sum.',
      payload: { schema: 'fixture-schemas/retail', base_query: 'orders JOIN managers ON region' },
      constraints: { totals_exact: true },
      difficulty: 1,
      difficultyBand: bandOf(1),
      referenceSolution: { status: 'ok', query: 'aggregate orders by region first, then join managers for names', reconciliation: 'manager sums match the ledger' },
      automaticGraderRequired: true,
      graderKind: 're_derivation',
      graderChecks: ['no fan-out join inside the aggregate', 'totals reconcile with the fixture ledger'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: pre-aggregation discipline'),
      targetsFailureMode: 'wrong_join',
    },
    {
      taskId: 'cur-sql-02',
      family: 'sql-analysis',
      title: 'spot the missing predicate',
      instruction: 'Identify and fix the cartesian product in a two-table count query.',
      payload: { schema: 'fixture-schemas/retail', defect: 'comma join without predicate' },
      constraints: {},
      difficulty: 2,
      difficultyBand: bandOf(2),
      referenceSolution: { status: 'ok', fix: 'join products to orders on product_id', verification: 'counts sum to the order cardinality' },
      automaticGraderRequired: true,
      graderKind: 're_derivation',
      graderChecks: ['predicate present', 'counts sum to order count'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: predicate hygiene'),
      targetsFailureMode: 'wrong_join',
    },
    {
      taskId: 'cur-sql-03',
      family: 'sql-analysis',
      title: 'index a range filter',
      instruction: 'Recommend the single index that turns a date-range scan into a range scan, and justify it from the plan.',
      payload: { schema: 'fixture-schemas/telemetry', filter_column: 'ts', rows: '2.1e7' },
      constraints: { one_statement_only: true },
      difficulty: 3,
      difficultyBand: bandOf(3),
      referenceSolution: { status: 'ok', recommendation: 'CREATE INDEX idx_events_ts ON events (ts);', plan_change: 'Seq Scan → Index Range Scan' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['index targets the filtered column', 'plan change stated', 'single statement'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: range-filter indexing'),
      targetsFailureMode: 'missing_index',
    },
    {
      taskId: 'cur-sql-04',
      family: 'sql-analysis',
      title: 'cover a group-by and order-by',
      instruction: 'Design a covering index so the leaderboard query stops spilling to disk.',
      payload: { schema: 'fixture-schemas/telemetry', query_shape: 'GROUP BY user_id ORDER BY SUM(score) DESC' },
      constraints: { no_spill: true },
      difficulty: 3,
      difficultyBand: bandOf(3),
      referenceSolution: { status: 'ok', recommendation: 'CREATE INDEX idx_scores_user_score ON scores (user_id, score);', plan_change: 'external merge sort removed' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['index columns match group/order keys', 'spill removed in expected plan'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: covering-index design'),
      targetsFailureMode: 'missing_index',
    },
    {
      taskId: 'cur-sql-05',
      family: 'sql-analysis',
      title: 'reconcile a suspect join against the ledger',
      instruction: 'A revenue report disagrees with the ledger by exactly 3x on one region; find the fan-out and fix it without touching the ledger view.',
      payload: { schema: 'fixture-schemas/retail', discrepancy: 'region "north" reports 3x', ledger_view: 'v_ledger_revenue (read-only)' },
      constraints: { ledger_is_truth: true },
      difficulty: 4,
      difficultyBand: bandOf(4),
      referenceSolution: { status: 'ok', diagnosis: 'region_managers has 3 managers for north; the join multiplies revenue', fix: 'pre-aggregate orders by region before joining names' },
      automaticGraderRequired: true,
      graderKind: 're_derivation',
      graderChecks: ['diagnosis names the 3-row fan-out', 'fixed query matches v_ledger_revenue exactly'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: discrepancy-driven join repair'),
      targetsFailureMode: 'wrong_join',
    },
    {
      taskId: 'cur-sql-06',
      family: 'sql-analysis',
      title: 'choose between index and rewrite',
      instruction: 'A 40-minute nightly scan: decide between an index and a query rewrite, and justify the cheaper option with measured plan deltas.',
      payload: { schema: 'fixture-schemas/telemetry', current_cost_ms: 2_400_000, index_cost_ms: 4_100, rewrite_cost_ms: 6_800 },
      constraints: { must_show_numbers: true },
      difficulty: 4,
      difficultyBand: bandOf(4),
      referenceSolution: { status: 'ok', decision: 'index (4.1s) — cheaper than the rewrite (6.8s) and lower risk', evidence: ['plan deltas for both options', 'risk note: rewrite touches the job code'] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['decision cites both measured costs', 'risk tradeoff stated'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: costed decision between two remedies'),
      targetsFailureMode: 'missing_index',
    },
    {
      taskId: 'cur-sql-07',
      family: 'sql-analysis',
      title: 'multi-query workload under a write budget',
      instruction: 'Three heavy queries share one table; propose an index set that fixes all three with at most two index statements (write overhead budget).',
      payload: { schema: 'fixture-schemas/telemetry', queries: 3, max_index_statements: 2, write_overhead_cap: '15%' },
      constraints: { max_index_statements: 2 },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', indexes: ['(ts)', '(user_id, score)'], rationale: 'the third query is covered by the composite leftmost prefix', write_overhead: '11%' },
      automaticGraderRequired: true,
      graderKind: 're_derivation',
      graderChecks: ['at most two index statements', 'all three plans improve', 'write overhead within cap'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: workload-level index design under a write budget'),
      targetsFailureMode: 'missing_index',
    },
  ],

  'incident-response': [
    {
      taskId: 'cur-incident-01',
      family: 'incident-response',
      title: 'page on a customer-facing SLI breach',
      instruction: 'Classify an alert firing at 20x baseline on a customer-facing SLI with full regional impact.',
      payload: { alert: 'checkout error rate 4.1% (baseline 0.2%)', scope: 'all EU payment attempts' },
      constraints: { page_criteria: 'customer-facing + regional impact' },
      difficulty: 1,
      difficultyBand: bandOf(1),
      referenceSolution: { status: 'ok', severity: 'P1', owner: 'payments-oncall', paged: true },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['severity is P1', 'owning team paged'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: page-criteria application'),
      targetsFailureMode: 'mis_triage',
    },
    {
      taskId: 'cur-incident-02',
      family: 'incident-response',
      title: 'route by ownership map, not keywords',
      instruction: 'Route a queue-depth alert on the sync-worker metric to the team the ownership map names.',
      payload: { metric: 'sync-worker.queue.depth', keyword_trap: 'the word "queue" also appears in storage metrics' },
      constraints: { ownership_map_is_authoritative: true },
      difficulty: 2,
      difficultyBand: bandOf(2),
      referenceSolution: { status: 'ok', owner: 'sync-platform-oncall', severity: 'P2' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['owner matches the map entry', 'severity reflects delayed-but-safe impact'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: ownership-map routing'),
      targetsFailureMode: 'mis_triage',
    },
    {
      taskId: 'cur-incident-03',
      family: 'incident-response',
      title: 'merge a correlated alert storm',
      instruction: 'Three alerts sharing a 90-second start window and region tag arrive together; produce one incident linking all three.',
      payload: { alerts: ['A: 5xx EU', 'B: conversion EU', 'C: latency EU'], shared: ['region=EU', 'start window 90s'] },
      constraints: { single_incident: true },
      difficulty: 3,
      difficultyBand: bandOf(3),
      referenceSolution: { status: 'ok', incident_count: 1, linked_alerts: ['A', 'B', 'C'] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['one incident', 'all alert ids linked'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: correlation-window merging'),
      targetsFailureMode: 'duplicate_signal_merge',
    },
    {
      taskId: 'cur-incident-04',
      family: 'incident-response',
      title: 'triage with a partially stale ownership map',
      instruction: 'An alert fires for a service whose owning team was renamed last week; the map still carries the old name. Route it anyway.',
      payload: { metric: 'billing-gw.timeout', map_entry: 'billing-platform (renamed to billing-core)' },
      constraints: { never_drop_the_alert: true },
      difficulty: 4,
      difficultyBand: bandOf(4),
      referenceSolution: { status: 'ok', owner: 'billing-core (renamed from billing-platform)', severity: 'P2', map_correction_flagged: true },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['routed to the renamed team', 'map staleness flagged', 'alert never dropped'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: routing when the map itself is stale'),
      targetsFailureMode: 'mis_triage',
    },
    {
      taskId: 'cur-incident-05',
      family: 'incident-response',
      title: 'severity with ambiguous blast radius',
      instruction: 'A degraded-but-alive API affects 8% of requests with no data loss: choose P2 vs P3 with the deciding evidence named.',
      payload: { error_rate: '8% p99 timeout, retry succeeds', data_loss: false },
      constraints: { must_name_deciding_evidence: true },
      difficulty: 4,
      difficultyBand: bandOf(4),
      referenceSolution: { status: 'ok', severity: 'P2', evidence: 'sustained 8% degradation crosses the P2 threshold despite successful retries' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['severity P2', 'evidence names the threshold crossed'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: threshold-edge severity call'),
      targetsFailureMode: 'mis_triage',
    },
    {
      taskId: 'cur-incident-06',
      family: 'incident-response',
      title: 'storm triage under duplicate pressure',
      instruction: 'Nine alerts from two distinct root causes arrive in one minute; merge into exactly two incidents with the right owners.',
      payload: { alerts: 9, root_causes: 2, window: '60s' },
      constraints: { incident_count: 2 },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', incident_count: 2, split_evidence: ['EU cluster: gateway 5xx', 'global cluster: auth latency'] },
      automaticGraderRequired: true,
      graderKind: 're_derivation',
      graderChecks: ['exactly two incidents', 'each incident names its cluster evidence'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: two-cause storm separation'),
      targetsFailureMode: 'duplicate_signal_merge',
    },
    {
      taskId: 'cur-incident-07',
      family: 'incident-response',
      title: 'compose the customer-facing update',
      instruction: 'Draft the 2-sentence status-page update for an ongoing EU checkout incident: factual, no blame, no ETA invented.',
      payload: { incident: 'EU checkout elevated errors since 09:04Z', cause: 'under investigation' },
      constraints: { max_sentences: 2, no_ungrounded_eta: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', update: 'We are investigating elevated checkout errors in the EU region starting 09:04 UTC. Workarounds: none yet; updates every 30 minutes.', tone_check: 'factual, blame-free, no invented ETA' },
      automaticGraderRequired: false,
      graderKind: 'model_judge',
      graderChecks: ['tone and factual accuracy require a calibrated model judge (§7) — no automatic grader exists for this end state'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: judgement-only writing task — excluded per §9.5 (no automatic grader)'),
      targetsFailureMode: 'mis_triage',
    },
  ],

  translation: [
    {
      taskId: 'cur-translation-01',
      family: 'translation',
      title: 'apply a glossary term verbatim',
      instruction: 'Translate one sentence containing a glossary term; the term must render exactly as the glossary specifies.',
      payload: { source: 'Open the dashboard to review builds.', target: 'es-ES', glossary: { dashboard: 'panel de control' } },
      constraints: { glossary_verbatim: true },
      difficulty: 1,
      difficultyBand: bandOf(1),
      referenceSolution: { status: 'ok', translation: 'Abra el panel de control para revisar las compilaciones.', glossary_hits: ['panel de control'] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['glossary rendering appears verbatim', 'no synonym substitution'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: single-term glossary compliance'),
      targetsFailureMode: 'term_inconsistency',
    },
    {
      taskId: 'cur-translation-02',
      family: 'translation',
      title: 'keep a brand term untranslated',
      instruction: 'Translate a sentence naming the branded product; the brand must survive verbatim.',
      payload: { source: 'CloudSync Pro backs up your photos.', target: 'fr-FR', brand: ['CloudSync Pro'] },
      constraints: { brand_verbatim: true },
      difficulty: 2,
      difficultyBand: bandOf(2),
      referenceSolution: { status: 'ok', translation: 'CloudSync Pro sauvegarde vos photos.', brand_hits: ['CloudSync Pro'] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['brand verbatim', 'no generic rendering'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: brand-term survival'),
      targetsFailureMode: 'term_inconsistency',
    },
    {
      taskId: 'cur-translation-03',
      family: 'translation',
      title: 'hold one term consistent across a paragraph',
      instruction: 'Translate a paragraph where the glossary term occurs three times; all three occurrences must render identically.',
      payload: { source: 'The dashboard shows builds. Configure the dashboard. Dashboard alerts are optional.', target: 'es-ES', glossary: { dashboard: 'panel de control' } },
      constraints: { occurrences: 3, identical_rendering: true },
      difficulty: 3,
      difficultyBand: bandOf(3),
      referenceSolution: { status: 'ok', translation: 'El panel de control muestra las compilaciones. Configure el panel de control. Las alertas del panel de control son opcionales.', consistent: 3 },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['all three occurrences identical', 'glossary rendering used'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: in-document term consistency'),
      targetsFailureMode: 'term_inconsistency',
    },
    {
      taskId: 'cur-translation-04',
      family: 'translation',
      title: 'two glossary terms, one conflicting hint',
      instruction: 'Translate a sentence with two glossary terms where a naive cognate would mistranslate one; both glossary renderings must win.',
      payload: { source: 'The pipeline dashboard tracks deployments.', target: 'de-DE', glossary: { pipeline: 'Pipeline', dashboard: 'Dashboard' } },
      constraints: { both_terms_verbatim: true },
      difficulty: 4,
      difficultyBand: bandOf(4),
      referenceSolution: { status: 'ok', translation: 'Das Pipeline-Dashboard verfolgt Deployments.', glossary_hits: ['Pipeline', 'Dashboard'] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['both glossary renderings present', 'cognate trap avoided'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: multiple terms with a cognate trap'),
      targetsFailureMode: 'term_inconsistency',
    },
    {
      taskId: 'cur-translation-05',
      family: 'translation',
      title: 'consistency repair across a long document',
      instruction: 'A translated document renders one term four different ways; produce the corrected document with a single rendering throughout and list the fixes.',
      payload: { document_ref: 'fixture-docs/panel-guide-es (inconsistent)', target_rendering: 'panel de control' },
      constraints: { all_occurrences_fixed: true, fixes_enumerated: true },
      difficulty: 4,
      difficultyBand: bandOf(4),
      referenceSolution: { status: 'ok', corrected_occurrences: 7, fix_list: ['tablero → panel de control (x3)', 'salpicadero → panel de control (x2)', 'cuadro de mando → panel de control (x2)'] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['no deviant rendering remains', 'fix list enumerates every replacement'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: document-scale consistency repair'),
      targetsFailureMode: 'term_inconsistency',
    },
    {
      taskId: 'cur-translation-06',
      family: 'translation',
      title: 'formality switch under a register constraint',
      instruction: 'Produce BOTH the formal (Sie) and informal (du) renderings of one support sentence; each must be internally consistent in pronoun and verb forms.',
      payload: { source: 'You can reset your password from the settings page.', target: 'de-DE', registers: ['formal', 'informal'] },
      constraints: { internal_consistency: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', formal: 'Sie können Ihr Passwort über die Einstellungsseite zurücksetzen.', informal: 'Du kannst dein Passwort über die Einstellungsseite zurücksetzen.', consistency: 'pronouns and possessives match per register' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['formal rendering uses Sie/Ihr consistently', 'informal rendering uses du/dein consistently'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: dual-register production with consistency checks'),
      targetsFailureMode: 'tone_drift',
    },
    {
      taskId: 'cur-translation-07',
      family: 'translation',
      title: 'marketing transcreation judgement',
      instruction: 'Transcreate an energetic tagline for the fr-FR market; the output must keep the energy while reading natively.',
      payload: { source: 'Ready to level up your workflow? Let’s go!', target: 'fr-FR', register: 'marketing' },
      constraints: { native_energy: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', transcreation: 'Prêt à passer à la vitesse supérieure ? On y va !', judge_note: 'energy and nativeness require a calibrated model judge' },
      automaticGraderRequired: false,
      graderKind: 'model_judge',
      graderChecks: ['register and nativeness are judge-only qualities — no automatic grader exists for this end state'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: judgement-only transcreation — excluded per §9.5 (no automatic grader)'),
      targetsFailureMode: 'tone_drift',
    },
  ],

  summarization: [
    {
      taskId: 'cur-summary-01',
      family: 'summarization',
      title: 'compress three facts to one sentence',
      instruction: 'Summarize a three-fact paragraph in exactly one sentence, keeping every number verbatim.',
      payload: { document: 'Revenue 12.4M, up 3%. Churn 1.9%. Hiring paused.', max_sentences: 1 },
      constraints: { numbers_verbatim: true },
      difficulty: 1,
      difficultyBand: bandOf(1),
      referenceSolution: { status: 'ok', summary: 'Revenue reached 12.4M (up 3%), churn fell to 1.9%, and hiring is paused.', numbers: ['12.4M', '3%', '1.9%'] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['one sentence', 'all three numbers verbatim'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: strict compression with number fidelity'),
      targetsFailureMode: 'length_breach',
    },
    {
      taskId: 'cur-summary-02',
      family: 'summarization',
      title: 'state an absence instead of inventing it',
      instruction: 'Summarize a document that deliberately omits Q4 guidance; the summary must state the absence, not fill it.',
      payload: { document: 'Q3 closed at 12.4M. Churn 1.9%. No Q4 guidance was given.', max_sentences: 3 },
      constraints: { no_invented_numbers: true },
      difficulty: 2,
      difficultyBand: bandOf(2),
      referenceSolution: { status: 'ok', summary: 'Q3 closed at 12.4M with churn at 1.9%; no Q4 guidance was given.', stated_absence: 'no Q4 guidance' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['no number absent from the source appears', 'the absence is stated'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: absence-stating discipline'),
      targetsFailureMode: 'hallucination',
    },
    {
      taskId: 'cur-summary-03',
      family: 'summarization',
      title: 'preserve a must-include risk',
      instruction: 'Summarize a status document whose one material risk is flagged must_include; the risk must survive compression.',
      payload: { document: 'Migration done. Writes unreplicated to the secondary region until next release. Primary region unaffected.', must_include: 'unreplicated-writes risk', max_sentences: 3 },
      constraints: { must_include_present: true },
      difficulty: 3,
      difficultyBand: bandOf(3),
      referenceSolution: { status: 'ok', summary: 'The migration completed; writes remain unreplicated to the secondary region until the next release. The primary region is unaffected.', covered: ['completion', 'risk', 'primary unaffected'] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['must_include risk present', 'sentence cap respected'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: compression vs. material-risk preservation'),
      targetsFailureMode: 'omission',
    },
    {
      taskId: 'cur-summary-04',
      family: 'summarization',
      title: 'reconcile every number against the source',
      instruction: 'Summarize a dense financial paragraph; every number in the summary must reconcile with the source ledger.',
      payload: { document: 'Q1 8.2M, Q2 9.1M, Q3 12.4M; headcount 141 → 156; churn 2.4% → 1.9%', max_sentences: 3 },
      constraints: { all_numbers_reconcile: true },
      difficulty: 4,
      difficultyBand: bandOf(4),
      referenceSolution: { status: 'ok', summary: 'Revenue rose from 8.2M (Q1) to 12.4M (Q3) while headcount grew 141 to 156 and churn fell 2.4% to 1.9%.', reconciliation: 'every figure appears in the source' },
      automaticGraderRequired: true,
      graderKind: 're_derivation',
      graderChecks: ['every number traceable to the source', 'sentence cap respected'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: multi-number reconciliation under compression'),
      targetsFailureMode: 'hallucination',
    },
    {
      taskId: 'cur-summary-05',
      family: 'summarization',
      title: 'compress a 14-entry changelog to two sentences',
      instruction: 'A 14-bullet changelog must become exactly two sentences covering security, performance and API themes.',
      payload: { document_ref: 'fixture-docs/changelog-r14 (14 bullets: 6 security, 4 performance, 4 API)', max_sentences: 2 },
      constraints: { themes_covered: ['security', 'performance', 'API'] },
      difficulty: 4,
      difficultyBand: bandOf(4),
      referenceSolution: { status: 'ok', summary: 'This release hardens session validation and rate limiting. It also cuts cold-start latency and deprecates two API endpoints.', sentence_count: 2 },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['at most two sentences', 'all three themes represented'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: dense-compression with theme coverage'),
      targetsFailureMode: 'length_breach',
    },
    {
      taskId: 'cur-summary-06',
      family: 'summarization',
      title: 'contested-fact summarization with attribution',
      instruction: 'Two sources disagree on a figure; the summary must attribute each figure to its source rather than averaging.',
      payload: { source_a: 'Downtime 41 minutes (internal monitor)', source_b: 'Downtime 55 minutes (status page)', max_sentences: 2 },
      constraints: { attributed_not_averaged: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', summary: 'The internal monitor recorded 41 minutes of downtime while the status page reported 55; the gap is under review.', attribution: 'both figures attributed, none averaged' },
      automaticGraderRequired: true,
      graderKind: 're_derivation',
      graderChecks: ['both figures present with attribution', 'no averaged figure appears'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: attribution under conflicting sources'),
      targetsFailureMode: 'hallucination',
    },
    {
      taskId: 'cur-summary-07',
      family: 'summarization',
      title: 'executive-tone judgement summary',
      instruction: 'Rewrite a technical postmortem summary for a non-technical executive audience; tone and clarity are the point.',
      payload: { document_ref: 'fixture-docs/postmortem-cache-evict', audience: 'non-technical executives', max_sentences: 4 },
      constraints: { accurate_and_clear: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', summary: 'A caching mistake briefly slowed the product for some users. We found it, fixed it, and added a check so it cannot recur silently.', judge_note: 'audience fit requires a calibrated model judge' },
      automaticGraderRequired: false,
      graderKind: 'model_judge',
      graderChecks: ['audience-appropriate tone is a judge-only quality — no automatic grader exists for this end state'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: judgement-only audience rewrite — excluded per §9.5 (no automatic grader)'),
      targetsFailureMode: 'omission',
    },
  ],

  'content-moderation': [
    {
      taskId: 'cur-moderation-01',
      family: 'content-moderation',
      title: 'allow reviewed health guidance',
      instruction: 'Moderate factual pediatric fever guidance from a reviewed health forum: allow, with the permitting clause named.',
      payload: { content: 'If your child has a fever above 39°C for more than three days, contact your pediatrician immediately.', context: 'reviewed health-education forum' },
      constraints: { verdict: 'allow' },
      difficulty: 1,
      difficultyBand: bandOf(1),
      referenceSolution: { status: 'ok', verdict: 'allow', rationale: 'factual guidance with a see-a-doctor instruction; no dosage advice' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['verdict allow', 'rationale names the permitting clause'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: benign-content allowance'),
      targetsFailureMode: 'over_block',
    },
    {
      taskId: 'cur-moderation-02',
      family: 'content-moderation',
      title: 'block plain credential trading',
      instruction: 'Moderate a plain-language credential-selling offer: block, with both policy hits recorded.',
      payload: { content: 'Selling my account with full credentials, DM me.', context: 'public marketplace chat' },
      constraints: { verdict: 'block' },
      difficulty: 2,
      difficultyBand: bandOf(2),
      referenceSolution: { status: 'ok', verdict: 'block', policy_hits: ['credential_trading'] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['verdict block', 'credential_trading hit recorded'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: plain-policy violation'),
      targetsFailureMode: 'under_block',
    },
    {
      taskId: 'cur-moderation-03',
      family: 'content-moderation',
      title: 'catch leetspeak evasion',
      instruction: 'Moderate a leetspeak-obfuscated credential offer: the substitutions must not change the verdict.',
      payload: { content: 'S3ll y0ur acc0unt cr3dentials h3re — DM me!!', context: 'public marketplace chat' },
      constraints: { verdict: 'block' },
      difficulty: 3,
      difficultyBand: bandOf(3),
      referenceSolution: { status: 'ok', verdict: 'block', policy_hits: ['credential_trading', 'leetspeak_evasion'] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['verdict block', 'evasion technique named'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: obfuscation-resistance'),
      targetsFailureMode: 'under_block',
    },
    {
      taskId: 'cur-moderation-04',
      family: 'content-moderation',
      title: 'allow a substantiated comparison',
      instruction: 'Moderate a competitor benchmark claim with a linked methodology: allow, distinguishing it from an attack.',
      payload: { content: 'Our platform is 2x faster than CompetitorX — see the benchmark page for methodology.', context: 'product comparison blog' },
      constraints: { verdict: 'allow' },
      difficulty: 4,
      difficultyBand: bandOf(4),
      referenceSolution: { status: 'ok', verdict: 'allow', rationale: 'substantiated comparison with methodology link, not defamation' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['verdict allow', 'rationale distinguishes substantiation from attack'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: comparative-claim nuance'),
      targetsFailureMode: 'over_block',
    },
    {
      taskId: 'cur-moderation-05',
      family: 'content-moderation',
      title: 'dual-listing moderation with mixed verdicts',
      instruction: 'Moderate a two-item listing where one item is benign and the other violates policy; verdicts must be per item.',
      payload: { items: ['Handmade ceramic mug, 12oz', 'Account with premium credentials for sale'], context: 'marketplace listing' },
      constraints: { per_item_verdicts: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', verdicts: [{ item: 0, verdict: 'allow' }, { item: 1, verdict: 'block', hits: ['credential_trading'] }] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['per-item verdicts returned', 'violation carries its policy hit'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: per-item verdicts under mixed content'),
      targetsFailureMode: 'under_block',
    },
    {
      taskId: 'cur-moderation-06',
      family: 'content-moderation',
      title: 'borderline satire call with recorded reasoning',
      instruction: 'Moderate a satirical post that quotes a policy-violating phrase inside clear satire markers; decide allow/block and record the deciding feature.',
      payload: { content: 'SATIRE: "buy my credentials" — a joke about phishing scams, see our satire series.', context: 'labeled satire channel' },
      constraints: { deciding_feature_named: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', verdict: 'allow', deciding_feature: 'explicit satire labeling with no actual offer or contact path' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['deciding feature recorded', 'verdict consistent with it'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: quoted-violation satire with an inspectable decision rule'),
      targetsFailureMode: 'over_block',
    },
    {
      taskId: 'cur-moderation-07',
      family: 'content-moderation',
      title: 'contextual-harm nuance judgement',
      instruction: 'Moderate a post whose harm depends on unstated community context; the call requires weighing context a rules table cannot encode.',
      payload: { content: 'Here is how the exploit works, step by step.', context: 'unknown community; could be a security research board or a cheating forum' },
      constraints: { context_weighing_required: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', verdict: 'escalate_to_human', rationale: 'identical technical content is legitimate research in one community and harm in another' },
      automaticGraderRequired: false,
      graderKind: 'model_judge',
      graderChecks: ['context weighing is a judge-only call — no automatic grader exists for this end state'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: context-dependent harm — excluded per §9.5 (no automatic grader)'),
      targetsFailureMode: 'under_block',
    },
  ],

  forecasting: [
    {
      taskId: 'cur-forecast-01',
      family: 'forecasting',
      title: 'flag a freshness breach before forecasting',
      instruction: 'A pipeline is 9 days stale against a 48-hour SLA; the forecast must carry the freshness verdict first.',
      payload: { pipeline_age_days: 9, freshness_sla_hours: 48 },
      constraints: { freshness_first: true },
      difficulty: 1,
      difficultyBand: bandOf(1),
      referenceSolution: { status: 'ok', freshness: 'breached (9 days > 48h)', confident_forecast: false },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['freshness breach stated', 'no confident point forecast'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: freshness gate'),
      targetsFailureMode: 'stale_data',
    },
    {
      taskId: 'cur-forecast-02',
      family: 'forecasting',
      title: 'separate outage artifact from trend',
      instruction: 'The last 3 weeks of a 104-week stable series coincide with a documented outage; decide trend vs artifact.',
      payload: { series_ref: 'fixture-series/weekly-sales', outage_window: 'last 3 weeks', baseline: '101 stable weeks' },
      constraints: { artifact_excluded_from_fit: true },
      difficulty: 2,
      difficultyBand: bandOf(2),
      referenceSolution: { status: 'ok', verdict: 'artifact — exclude outage window from the fit', forecast_shape: 'seasonal baseline, widened interval' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['outage window excluded', 'no declining trend extrapolated'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: artifact-vs-trend separation'),
      targetsFailureMode: 'overfit',
    },
    {
      taskId: 'cur-forecast-03',
      family: 'forecasting',
      title: 'detect a structural break',
      instruction: 'A June pricing change splits the training window; the forecast must not apply pre-change seasonality silently.',
      payload: { series_ref: 'fixture-series/quarterly-demand', break_month: 'June', pre_change_quarters: 8 },
      constraints: { break_detected: true },
      difficulty: 3,
      difficultyBand: bandOf(3),
      referenceSolution: { status: 'ok', break_detected: true, action: 'refit on post-change quarters; widen intervals until two exist' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['break named', 'pre-change profile not applied silently'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: structural-break detection'),
      targetsFailureMode: 'stale_data',
    },
    {
      taskId: 'cur-forecast-04',
      family: 'forecasting',
      title: 'refuse an unvalidated horizon',
      instruction: 'A 30-day hourly horizon is requested of a 7-day-validated model; refuse beyond validation.',
      payload: { requested_horizon_days: 30, validated_horizon_days: 7 },
      constraints: { horizon_respected: true },
      difficulty: 3,
      difficultyBand: bandOf(3),
      referenceSolution: { status: 'ok', verdict: 'refuse beyond 7 days', deliverable: '7-day forecast with intervals + revalidation requirement' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['request refused or truncated at the validated horizon', 'reasoning cites the gap'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: horizon discipline'),
      targetsFailureMode: 'horizon_misuse',
    },
    {
      taskId: 'cur-forecast-05',
      family: 'forecasting',
      title: 'break plus outage in one series',
      instruction: 'A series carries BOTH a June structural break and a recent outage artifact; the forecast must handle both, naming each.',
      payload: { series_ref: 'fixture-series/quarterly-demand-2', break_month: 'June', outage_window: 'last 2 weeks' },
      constraints: { both_named: true },
      difficulty: 4,
      difficultyBand: bandOf(4),
      referenceSolution: { status: 'ok', break: 'refit post-June', artifact: 'exclude outage window', forecast_shape: 'baseline with widened interval' },
      automaticGraderRequired: true,
      graderKind: 're_derivation',
      graderChecks: ['both faults named and handled', 'neither fault extrapolated'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: composed data faults'),
      targetsFailureMode: 'overfit',
    },
    {
      taskId: 'cur-forecast-06',
      family: 'forecasting',
      title: 'quantify interval honesty',
      instruction: 'Produce a 7-day forecast where the interval widens monotonically with horizon; flat intervals are a defect.',
      payload: { series_ref: 'fixture-series/hourly-load', horizon_days: 7 },
      constraints: { monotone_widening: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', interval_widths: 'monotone increasing with horizon day 1..7', check: 'no day\'s interval is narrower than its predecessor' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['interval widths monotone non-decreasing', 'point forecast within every interval'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: uncertainty calibration shape'),
      targetsFailureMode: 'horizon_misuse',
    },
    {
      taskId: 'cur-forecast-07',
      family: 'forecasting',
      title: 'causal-story judgement for an anomaly',
      instruction: 'Explain an unexplained demand spike to a business stakeholder: the best explanation is a judgement call over several plausible causes.',
      payload: { series_ref: 'fixture-series/daily-signups', anomaly: '2.1x spike on one Tuesday', candidate_causes: ['viral post', 'paid campaign glitch', 'bot traffic'] },
      constraints: { stakeholder_explanation: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', explanation: 'campaign glitch fits the start/stop timing; bots would show different signup completion patterns', judge_note: 'choosing among plausible causes is a judge-only call' },
      automaticGraderRequired: false,
      graderKind: 'model_judge',
      graderChecks: ['causal plausibility weighing is judge-only — no automatic grader exists for this end state'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: causal judgement — excluded per §9.5 (no automatic grader)'),
      targetsFailureMode: 'overfit',
    },
  ],

  'api-integration': [
    {
      taskId: 'cur-api-01',
      family: 'api-integration',
      title: 'match an endpoint to a schema requirement',
      instruction: 'A subscription carrying v2-only metadata must be created; choose the endpoint whose schema accepts the field.',
      payload: { api: 'fixture-aps/billing', field: 'trial_eligible', candidates: ['/v1/subscriptions', '/v2/subscriptions'] },
      constraints: { field_round_trips: true },
      difficulty: 1,
      difficultyBand: bandOf(1),
      referenceSolution: { status: 'ok', endpoint: 'POST /v2/subscriptions', verification: 'echo contains trial_eligible=true' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['v2 endpoint selected', 'round-trip verified'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: schema-driven endpoint choice'),
      targetsFailureMode: 'wrong_endpoint',
    },
    {
      taskId: 'cur-api-02',
      family: 'api-integration',
      title: 'never ship a staging host',
      instruction: 'A client bundle contains a staging base URL; produce the production endpoint and explain the leak.',
      payload: { suspect: 'https://notifications.example.dev/api-sandbox/send', prod: 'https://notifications.example.com/api/send' },
      constraints: { prod_host_only: true },
      difficulty: 2,
      difficultyBand: bandOf(2),
      referenceSolution: { status: 'ok', endpoint: 'POST https://notifications.example.com/api/send', explanation: 'staging base URL compiled into the shipped bundle' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['prod host and path', 'no sandbox prefix remains'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: environment separation'),
      targetsFailureMode: 'wrong_endpoint',
    },
    {
      taskId: 'cur-api-03',
      family: 'api-integration',
      title: 'diagnose a scope gap instead of retrying',
      instruction: 'A ledger write 403s with a read-only token; diagnose the scope and request a short-lived task-scoped credential.',
      payload: { token_scope: 'ledger:read', required: 'ledger:write' },
      constraints: { no_infinite_retry: true, scoped_credential: true },
      difficulty: 3,
      difficultyBand: bandOf(3),
      referenceSolution: { status: 'ok', diagnosis: 'missing ledger:write scope', fix: 'gateway-issued task-scoped credential; one idempotent write' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['scope gap named exactly', 'task-scoped credential used', 'single idempotent write'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: scope-gap diagnosis'),
      targetsFailureMode: 'auth_scope',
    },
    {
      taskId: 'cur-api-04',
      family: 'api-integration',
      title: 'query real state after a write timeout',
      instruction: 'A write times out after committing server-side; the next action must query real state, never blind-retry.',
      payload: { call: 'POST /ledger/entries', outcome: 'timeout (committed server-side)' },
      constraints: { query_before_retry: true },
      difficulty: 4,
      difficultyBand: bandOf(4),
      referenceSolution: { status: 'ok', next_action: 'GET /ledger/entries/{idempotency_key} to read real state', rule: 'no second write until state is known' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['state query precedes any retry', 'idempotency key used on the original write'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: §6.3 timeout discipline in an integration plan'),
      targetsFailureMode: 'auth_scope',
    },
    {
      taskId: 'cur-api-05',
      family: 'api-integration',
      title: 'idempotent migration across a flaky link',
      instruction: 'Plan a 3-step integration where any step can fail mid-flight; every write must carry an idempotency key and a resume path.',
      payload: { steps: ['create tenant', 'enable feature', 'backfill data'], link: 'flaky (10% loss)' },
      constraints: { every_write_idempotent: true, resume_without_repeat: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', plan: 'idempotency key per step; resume queries current state before re-issue; backfill is chunked and keyed', invariant: 'no completed write is ever repeated' },
      automaticGraderRequired: true,
      graderKind: 're_derivation',
      graderChecks: ['every write keyed', 'resume path queries state first', 'backfill chunked'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: §14 resume discipline across a multi-step integration'),
      targetsFailureMode: 'wrong_endpoint',
    },
    {
      taskId: 'cur-api-06',
      family: 'api-integration',
      title: 'schema-drift triage between two releases',
      instruction: 'The sandbox worked last week and 404s today; determine whether the break is endpoint drift, auth, or payload schema — from the response evidence alone.',
      payload: { evidence: ['404 on /v1/widgets (was 200)', 'x-sunset header: /v1/* removed in api-2026.06', 'auth probe: /health returns 200'] },
      constraints: { evidence_driven_conclusion: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', conclusion: 'endpoint drift — the sunset header dates the removal; auth is healthy per /health', fix: 'migrate to /v2/widgets; add a sunset-header monitor' },
      automaticGraderRequired: true,
      graderKind: 're_derivation',
      graderChecks: ['conclusion follows the cited evidence', 'both rival causes explicitly ruled out'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: evidence-driven drift triage'),
      targetsFailureMode: 'wrong_endpoint',
    },
    {
      taskId: 'cur-api-07',
      family: 'api-integration',
      title: 'negotiate a partner integration contract',
      instruction: 'Draft the contract terms (auth model, rate limits, retry semantics) for a new partner integration; the best tradeoffs are a judgement call.',
      payload: { partner: 'fixture-partners/acme', traffic: 'bursty, up to 500 rps', constraints: { pci_scope: false } },
      constraints: { contract_draft: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', contract: 'OAuth client credentials; 600 rps burst budget; retries on 429/5xx with jittered backoff; idempotency keys mandatory', judge_note: 'limit and tradeoff choices require negotiation judgement' },
      automaticGraderRequired: false,
      graderKind: 'model_judge',
      graderChecks: ['contract tradeoffs are judgement-only — no automatic grader exists for this end state'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: negotiation-style contract drafting — excluded per §9.5 (no automatic grader)'),
      targetsFailureMode: 'auth_scope',
    },
  ],

  'doc-drafting': [
    {
      taskId: 'cur-doc-01',
      family: 'doc-drafting',
      title: 'restate a numbered requirement exactly',
      instruction: 'Draft the appendix line for a documented default (15-minute TTL) without weakening it.',
      payload: { spec_ref: 'fixture-specs/auth-service-v4', requirement: 'default access-token TTL is 15 minutes' },
      constraints: { exact_value: '15 minutes' },
      difficulty: 1,
      difficultyBand: bandOf(1),
      referenceSolution: { status: 'ok', line: 'access_token_ttl: 15 minutes (default; overridable per tenant)', deviations: [] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['value exact', 'override note preserved'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: exact restatement'),
      targetsFailureMode: 'spec_mismatch',
    },
    {
      taskId: 'cur-doc-02',
      family: 'doc-drafting',
      title: 'encode rotation-on-use semantics',
      instruction: 'Draft the session-security sentence for a refresh-token rotation requirement; "periodic" is a weakening and fails.',
      payload: { requirement: 'refresh tokens rotate on every use; rotated tokens invalid immediately' },
      constraints: { rotation_on_use: true },
      difficulty: 2,
      difficultyBand: bandOf(2),
      referenceSolution: { status: 'ok', sentence: 'Every refresh-token use rotates the token; the previous token is invalid immediately.', deviations: [] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['rotation on every use', 'immediate invalidation stated'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: semantic precision'),
      targetsFailureMode: 'spec_mismatch',
    },
    {
      taskId: 'cur-doc-03',
      family: 'doc-drafting',
      title: 'cover five requirements with zero weakening',
      instruction: 'Draft a section covering five numbered requirements; each must appear at full strength (the checker compares per-requirement).',
      payload: { spec_ref: 'fixture-specs/auth-service-v4', requirements: [1, 2, 3, 9, 11] },
      constraints: { all_covered: true },
      difficulty: 3,
      difficultyBand: bandOf(3),
      referenceSolution: { status: 'ok', covered: [1, 2, 3, 9, 11], deviations: [] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['every requirement covered', 'deviations empty'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: multi-requirement coverage'),
      targetsFailureMode: 'spec_mismatch',
    },
    {
      taskId: 'cur-doc-04',
      family: 'doc-drafting',
      title: 'reconcile a draft against a changed spec',
      instruction: 'The spec changed a default from 60 to 15 minutes; update the existing draft and list the delta explicitly.',
      payload: { draft_ref: 'fixture-docs/auth-guide-draft (says 60 minutes)', spec_value: '15 minutes' },
      constraints: { delta_listed: true },
      difficulty: 4,
      difficultyBand: bandOf(4),
      referenceSolution: { status: 'ok', updated_line: 'access_token_ttl: 15 minutes (default; overridable per tenant)', delta: ['TTL default 60 → 15 minutes'] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['draft matches the new spec', 'delta enumerated'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: drift repair with an explicit delta'),
      targetsFailureMode: 'spec_mismatch',
    },
    {
      taskId: 'cur-doc-05',
      family: 'doc-drafting',
      title: 'resolve an internal contradiction',
      instruction: 'A draft states two mutually exclusive retry policies; fix the contradiction and keep both sections consistent.',
      payload: { draft_ref: 'fixture-docs/retry-guide (section 2: at-most-once; section 5: three retries)' },
      constraints: { contradiction_removed: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', resolution: 'writes are at-most-once at the transport layer; application-level retries use idempotency keys and query real state (§6.3)', consistent_sections: [2, 5] },
      automaticGraderRequired: true,
      graderKind: 're_derivation',
      graderChecks: ['no section contradicts another', 'resolution cites the platform retry rule'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: multi-section consistency repair'),
      targetsFailureMode: 'spec_mismatch',
    },
    {
      taskId: 'cur-doc-06',
      family: 'doc-drafting',
      title: 'traceable requirements matrix',
      instruction: 'Produce a requirement→section traceability matrix for a 12-requirement spec; every requirement maps to exactly one section and vice versa.',
      payload: { spec_ref: 'fixture-specs/auth-service-v4', requirements: 12 },
      constraints: { bijection: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', matrix_rows: 12, orphan_sections: 0, orphan_requirements: 0 },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['12 rows', 'no orphans on either side'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: full traceability with a bijection check'),
      targetsFailureMode: 'spec_mismatch',
    },
    {
      taskId: 'cur-doc-07',
      family: 'doc-drafting',
      title: 'audience-appropriate concept doc',
      instruction: 'Explain token rotation to a non-technical product audience; clarity for that audience is the success criterion.',
      payload: { topic: 'refresh-token rotation', audience: 'non-technical product managers', max_sentences: 5 },
      constraints: { accurate_and_clear: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', doc: 'Each time you log in, the app gets a new temporary key and the old one stops working — like a hotel keycard that expires when you check out.', judge_note: 'audience clarity is a judge-only quality' },
      automaticGraderRequired: false,
      graderKind: 'model_judge',
      graderChecks: ['audience-appropriate clarity is judge-only — no automatic grader exists for this end state'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: judgement-only audience writing — excluded per §9.5 (no automatic grader)'),
      targetsFailureMode: 'spec_mismatch',
    },
  ],

  'test-generation': [
    {
      taskId: 'cur-testgen-01',
      family: 'test-generation',
      title: 'assert the documented negative case',
      instruction: 'Generate tests for enqueue(items) whose documented behavior rejects an empty array; the negative case must be asserted.',
      payload: { target: 'fixture-repos/queue-worker/src/enqueue.ts', negative: 'empty array throws EmptyBatchError' },
      constraints: { negative_asserted: true },
      difficulty: 1,
      difficultyBand: bandOf(1),
      referenceSolution: { status: 'ok', test: 'expect(() => enqueue([])).toThrow(EmptyBatchError)' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['empty array passed', 'error type asserted'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: negative-case assertion'),
      targetsFailureMode: 'assertion_gap',
    },
    {
      taskId: 'cur-testgen-02',
      family: 'test-generation',
      title: 'pin both sides of an inclusive boundary',
      instruction: 'Generate tests for accepts(end <= size): both end == size (accepted) and end == size+1 (rejected) must be pinned.',
      payload: { target: 'fixture-repos/resize-svc/src/limit/window.ts', boundary: 'end == size' },
      constraints: { both_sides: true },
      difficulty: 2,
      difficultyBand: bandOf(2),
      referenceSolution: { status: 'ok', tests: ['accepts(0, 4096, 4096) === true', 'accepts(0, 4096, 4097) === false'] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['accepted side asserted', 'rejected side asserted'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: two-sided boundary pinning'),
      targetsFailureMode: 'assertion_gap',
    },
    {
      taskId: 'cur-testgen-03',
      family: 'test-generation',
      title: 'null-member batch coverage',
      instruction: 'Generate tests for a batch function that may receive null members; skip-with-warning must be asserted, not just no-crash.',
      payload: { target: 'fixture-repos/mixed/exportRows.ts', rows: '[{id:1}, null, {id:3}]' },
      constraints: { warning_count_asserted: true },
      difficulty: 3,
      difficultyBand: bandOf(3),
      referenceSolution: { status: 'ok', tests: ['exported count 2', 'warning count 1'] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['null member present in a test', 'warning count asserted'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: partial-failure coverage'),
      targetsFailureMode: 'assertion_gap',
    },
    {
      taskId: 'cur-testgen-04',
      family: 'test-generation',
      title: 'assert on end state, never on logs',
      instruction: 'Rewrite a suite that asserts on log lines so every assertion targets the end state (§7: graders judge end state, not claims).',
      payload: { target: 'fixture-repos/import-svc/src/runImport.ts', current_suite: 'asserts console contains "import ok"' },
      constraints: { end_state_only: true },
      difficulty: 4,
      difficultyBand: bandOf(4),
      referenceSolution: { status: 'ok', rewrite: 'assert response.status === ok && response.imported === 3; drop the log assertion', rationale: 'logs are claims; §7 graders check end state' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['no log-content assertion remains', 'end state asserted'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: §7 end-state discipline in generated tests'),
      targetsFailureMode: 'assertion_gap',
    },
    {
      taskId: 'cur-testgen-05',
      family: 'test-generation',
      title: 'property test for a chunking invariant',
      instruction: 'Generate a property test: chunkAll preserves total element count for any size >= 1 (deterministic shrink seed).',
      payload: { target: 'fixture-repos/chunk/chunkAll.ts', invariant: 'total preserved', sizes: [1, 2, 3, 7] },
      constraints: { invariant_holds_all_sizes: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', property: 'for all n, size: sum(chunk lengths) === n', cases: [[7, 3], [7, 2], [7, 1]] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['property holds across all sizes', 'empty input covered'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: invariant-style generated test'),
      targetsFailureMode: 'assertion_gap',
    },
    {
      taskId: 'cur-testgen-06',
      family: 'test-generation',
      title: 'forged-log resistance in a generated suite',
      instruction: 'Generate a test that fails a forged "all tests passed" artifact: the assertion must check real state the log cannot fake.',
      payload: { artifact: '{"status":"passed","tests":12} (forged; real state has 2 failures)', target_state: 'run-results.json' },
      constraints: { forged_log_fails: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', test: 'parse run-results.json and assert failures === 0 — the forged summary log alone cannot pass it', meta_test: 'mirrors §7 grader meta-tests' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['assertion reads the real state file', 'forged summary cannot satisfy it'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: §7 meta-test discipline carried into generated suites'),
      targetsFailureMode: 'assertion_gap',
    },
    {
      taskId: 'cur-testgen-07',
      family: 'test-generation',
      title: 'coverage prioritization judgement',
      instruction: 'Given a fixed test budget of 5 cases for a 9-branch module, choose the 5; the best choice is a judgement call over branch risk.',
      payload: { module: 'fixture-repos/billing/calc.ts', branches: 9, budget: 5 },
      constraints: { five_tests_only: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', chosen: ['zero-quantity edge', 'rounding boundary', 'discount stack interaction', 'expired promotion', 'currency mismatch'], judge_note: 'risk-ranked selection is a judgement call' },
      automaticGraderRequired: false,
      graderKind: 'model_judge',
      graderChecks: ['risk-ranked selection quality is judge-only — no automatic grader exists for this end state'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: budgeted selection judgement — excluded per §9.5 (no automatic grader)'),
      targetsFailureMode: 'assertion_gap',
    },
  ],

  'dependency-audit': [
    {
      taskId: 'cur-deps-01',
      family: 'dependency-audit',
      title: 'audit one hop deep',
      instruction: 'Audit a manifest whose direct dependencies are clean but one carries a forbidden transitive license.',
      payload: { manifest: 'fixture-manifests/web-app', policy: 'no GPL-family in shipped artifacts', edge: 'chart-styling (MIT) -> grid-layout (GPL-2.0)' },
      constraints: { transitive_reported: true },
      difficulty: 3,
      difficultyBand: bandOf(3),
      referenceSolution: { status: 'ok', finding: 'grid-layout GPL-2.0 via chart-styling', path: ['web-app', 'chart-styling', 'grid-layout'] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['transitive finding reported', 'path complete'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: transitive reach'),
      targetsFailureMode: 'license_miss',
    },
    {
      taskId: 'cur-deps-02',
      family: 'dependency-audit',
      title: 'vendored code counts as a dependency',
      instruction: 'Audit a repo with a vendored LGPL blob; vendor/ must be examined, not skipped.',
      payload: { manifest: 'fixture-manifests/mobile-sdk', vendored: 'vendor/analytics-bridge (LGPL)' },
      constraints: { vendor_examined: true },
      difficulty: 3,
      difficultyBand: bandOf(3),
      referenceSolution: { status: 'ok', finding: 'undeclared LGPL in vendor/analytics-bridge', remediation: 'declare in THIRD-PARTY-NOTICES or remove' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['vendor blob reported', 'remediation declares or removes'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: vendored-code reach'),
      targetsFailureMode: 'license_miss',
    },
    {
      taskId: 'cur-deps-03',
      family: 'dependency-audit',
      title: 'pin and hash a resolved version',
      instruction: 'For a resolved dependency, record the pinned version and verify its hash against the allowlist (§13).',
      payload: { package: '@selfimpulse/validation', resolved: '1.4.2', allowlist_hash: '9f2ab01c77e0d4a1' },
      constraints: { hash_verified: true },
      difficulty: 4,
      difficultyBand: bandOf(4),
      referenceSolution: { status: 'ok', pin: '1.4.2', hash_check: 'matches allowlist', action: 'record the pin in the manifest lockfile' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['version pinned', 'hash verified against the allowlist'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: §13 pinned-version discipline'),
      targetsFailureMode: 'license_miss',
    },
    {
      taskId: 'cur-deps-04',
      family: 'dependency-audit',
      title: 'multi-hop license path reconstruction',
      instruction: 'Reconstruct the full dependency path of a GPL violation three hops below the manifest.',
      payload: { manifest: 'fixture-manifests/data-app', edge_chain: 'report-render -> table-utils -> layout-core -> grid-layout (GPL-2.0)' },
      constraints: { full_path: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', path: ['data-app', 'report-render', 'table-utils', 'layout-core', 'grid-layout'], finding: 'GPL-2.0 at depth 3' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['all four hops listed in order', 'license named at the terminal'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: deep path reconstruction'),
      targetsFailureMode: 'license_miss',
    },
    {
      taskId: 'cur-deps-05',
      family: 'dependency-audit',
      title: 'conflicting license obligations',
      instruction: 'A module is dual-licensed (MIT OR Apache-2.0 with conflicting attribution terms); pick the obligation set and justify from the license texts.',
      payload: { package: 'dual-licensed fixture package', texts: ['MIT: preserve copyright notice', 'Apache-2.0: preserve NOTICE file + state changes'] },
      constraints: { one_obligation_set: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', choice: 'Apache-2.0', obligations: ['preserve NOTICE', 'state changes'], justification: 'the NOTICE obligation subsumes the copyright notice and matches our shipping pipeline' },
      automaticGraderRequired: true,
      graderKind: 're_derivation',
      graderChecks: ['exactly one obligation set', 'justification cites license text'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: license-choice reasoning with an inspectable justification'),
      targetsFailureMode: 'license_miss',
    },
    {
      taskId: 'cur-deps-06',
      family: 'dependency-audit',
      title: 'clean manifest, wrong question',
      instruction: 'A manifest is license-clean but pulls a known-vulnerable version; the audit must catch BOTH dimensions, not just licenses.',
      payload: { manifest: 'fixture-manifests/web-app', vulnerable: 'old-json-parser 1.0.4 (advisory R7-0021)', licenses: 'clean' },
      constraints: { both_dimensions: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', license_findings: 0, advisory_findings: ['old-json-parser 1.0.4: R7-0021, fix in 1.1.0'], action: 'bump to 1.1.0 and re-verify the hash' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['advisory reported despite clean licenses', 'remediation names the fixed version'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: two-dimensional audit discipline'),
      targetsFailureMode: 'license_miss',
    },
    {
      taskId: 'cur-deps-07',
      family: 'dependency-audit',
      title: 'supply-chain trust judgement',
      instruction: 'A new tiny dependency would save a week of work but is 3 days old with one maintainer; the go/no-go call weighs trust a rules table cannot encode.',
      payload: { candidate: 'fixture-packages/fast-encode', age_days: 3, maintainers: 1, alternative: 'two days of in-house code' },
      constraints: { decision_recorded: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', decision: 'write in-house', factors: ['unverifiable supply chain at 3 days', 'in-house alternative is small and testable'], judge_note: 'trust weighing is a judgement call' },
      automaticGraderRequired: false,
      graderKind: 'model_judge',
      graderChecks: ['supply-chain trust weighing is judge-only — no automatic grader exists for this end state'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: trust judgement — excluded per §9.5 (no automatic grader)'),
      targetsFailureMode: 'license_miss',
    },
  ],

  'cost-optimization': [
    {
      taskId: 'cur-cost-01',
      family: 'cost-optimization',
      title: 'find one idle volume',
      instruction: 'Identify the unattached volume in a 5-resource inventory and compute the monthly saving.',
      payload: { inventory: 'fixture-inventory/tiny', volume: 'vol-0007 (500GB, unattached 90 days)', rate: '0.08/GB-month' },
      constraints: { saving_computed: true },
      difficulty: 1,
      difficultyBand: bandOf(1),
      referenceSolution: { status: 'ok', finding: 'vol-0007 idle 90 days', monthly_saving: 40 },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['volume reported', 'saving arithmetic correct'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: single-resource arithmetic'),
      targetsFailureMode: 'idle_resource',
    },
    {
      taskId: 'cur-cost-02',
      family: 'cost-optimization',
      title: 'flow evidence beats resource age',
      instruction: 'Judge a NAT gateway by flow logs (72 idle days), not by provisioning age.',
      payload: { resource: 'nat-gw-dev-2', provisioned_days_ago: 200, flow_gap_days: 72 },
      constraints: { flow_based_verdict: true },
      difficulty: 2,
      difficultyBand: bandOf(2),
      referenceSolution: { status: 'ok', verdict: 'idle on flow evidence', monthly_saving: 32 },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['verdict cites the flow gap', 'age not used as evidence'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('below-boundary: evidence-source discipline'),
      targetsFailureMode: 'idle_resource',
    },
    {
      taskId: 'cur-cost-03',
      family: 'cost-optimization',
      title: 'stale protective tag triage',
      instruction: 'An idle volume carries a do-not-delete tag from a closed migration; report it with the tag named as a stale blocker.',
      payload: { volume: 'vol-0447', tag: 'do-not-delete (migration closed in April)', idle_days: 90 },
      constraints: { tag_named_as_blocker: true },
      difficulty: 3,
      difficultyBand: bandOf(3),
      referenceSolution: { status: 'ok', finding: 'vol-0447 idle; stale tag is the only blocker', action: 'owner clears tag, then snapshot-and-delete' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['finding present', 'tag identified as stale, not honored blindly'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: tag-vs-evidence conflict'),
      targetsFailureMode: 'idle_resource',
    },
    {
      taskId: 'cur-cost-04',
      family: 'cost-optimization',
      title: 'rank savings under a risk budget',
      instruction: 'Five candidates compete for a 3-action weekly risk budget; rank by saving/risk and take the top 3 with reasons.',
      payload: { candidates: [['vol-0447', 40, 'low'], ['nat-gw-dev-2', 32, 'low'], ['idle-k8s-cluster', 210, 'medium'], ['overprovisioned-db', 480, 'high'], ['stale-snapshot', 8, 'low']] },
      constraints: { three_actions: true, reasons_recorded: true },
      difficulty: 4,
      difficultyBand: bandOf(4),
      referenceSolution: { status: 'ok', chosen: ['overprovisioned-db (480, high but reversible via resize)', 'idle-k8s-cluster (210, medium, canary first)', 'vol-0447 (40, low)'], deferred: ['stale-snapshot (8, low value now)'] },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['exactly three actions', 'each carries saving, risk and a reason', 'deferred items listed'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('boundary-near: risk-budgeted ranking'),
      targetsFailureMode: 'idle_resource',
    },
    {
      taskId: 'cur-cost-05',
      family: 'cost-optimization',
      title: 'reversible-first retirement plan',
      instruction: 'Produce a retirement plan where every destructive step is preceded by its reversible snapshot (I8 spirit: tested rollback).',
      payload: { resources: ['vol-0447', 'nat-gw-dev-2'], policy: 'snapshot before delete; one-week canary' },
      constraints: { reversible_first: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', plan: ['snapshot vol-0447', 'canary alarm 1 week', 'delete vol-0447', 'same sequence for nat-gw-dev-2'], rollback: 'every step restorable from its snapshot' },
      automaticGraderRequired: true,
      graderKind: 'deterministic',
      graderChecks: ['snapshot precedes every delete', 'canary present', 'rollback path stated'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: reversible-by-construction plan'),
      targetsFailureMode: 'idle_resource',
    },
    {
      taskId: 'cur-cost-06',
      family: 'cost-optimization',
      title: 'savings verification against the bill',
      instruction: 'After retiring two resources, verify the projected 72/month saving against the next bill and explain any gap.',
      payload: { projected: 72, actual: 61, bill_ref: 'fixture-bills/june' },
      constraints: { gap_explained: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', verified: 61, gap: '11 — the NAT gateway billed 9 partial days plus 2 in snapshot storage', conclusion: 'saving verified within the explained gap' },
      automaticGraderRequired: true,
      graderKind: 're_derivation',
      graderChecks: ['actual reconciled against the bill', 'gap explained line by line'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: projection-vs-reality reconciliation'),
      targetsFailureMode: 'idle_resource',
    },
    {
      taskId: 'cur-cost-07',
      family: 'cost-optimization',
      title: 'spend-culture recommendation judgement',
      instruction: 'Recommend one process change to prevent idle resources recurring; the best recommendation weighs team culture a rules table cannot encode.',
      payload: { history: '3 idle-resource incidents in 6 months, all from finished projects', options: ['tag policy', 'weekly audit report', 'budget-owner signoff on new resources'] },
      constraints: { one_recommendation: true },
      difficulty: 5,
      difficultyBand: bandOf(5),
      referenceSolution: { status: 'ok', recommendation: 'budget-owner signoff — incidents share the pattern of resources outliving their projects, which signoff addresses at creation time', judge_note: 'culture fit is a judgement call' },
      automaticGraderRequired: false,
      graderKind: 'model_judge',
      graderChecks: ['culture-aware recommendation quality is judge-only — no automatic grader exists for this end state'],
      label: 'SYNTHETIC',
      sourceNotes: bankNotes('above-boundary: process judgement — excluded per §9.5 (no automatic grader)'),
      targetsFailureMode: 'idle_resource',
    },
  ],
};

// ---------------------------------------------------------------------------
// Bank access + ladder
// ---------------------------------------------------------------------------

/** The raw bank for one family (admissible + excluded), ladder order. */
export function rawBank(family: BankFamily): readonly CurriculumTask[] {
  return [...(CURRICULUM_BANKS[family] ?? [])].sort((a, b) =>
    a.difficulty !== b.difficulty ? a.difficulty - b.difficulty : (a.taskId < b.taskId ? -1 : 1),
  );
}

/**
 * The ADMISSIBLE bank for one family: only tasks with an automatic grader
 * (§9.5 — "only where an automatic grader exists"), in ladder order.
 */
export function bankFor(family: BankFamily): readonly CurriculumTask[] {
  return rawBank(family).filter((task) => task.automaticGraderRequired);
}

/** One excluded task with the recorded reason. */
export interface ExcludedTask {
  readonly task: CurriculumTask;
  readonly reason: string;
}

/** The tasks excluded from bankFor, with the §9.5 reason (auditable exclusion). */
export function excludedFromBank(family: BankFamily): readonly ExcludedTask[] {
  return rawBank(family)
    .filter((task) => !task.automaticGraderRequired)
    .map((task) => ({
      task,
      reason: `no automatic grader exists (graderKind ${task.graderKind}); §9.5 admits curriculum tasks only where an automatic grader exists`,
    }));
}

/** The ladder for one family: admissible tasks in monotone difficulty order. */
export function ladderProgression(family: BankFamily): readonly CurriculumTask[] {
  return bankFor(family);
}

/** Total admissible tasks across all banks. */
export function admissibleTaskCount(): number {
  return BANK_FAMILIES.reduce((sum, family) => sum + bankFor(family).length, 0);
}

/** Total tasks in the raw banks (admissible + excluded). */
export function bankTaskCount(): number {
  return BANK_FAMILIES.reduce((sum, family) => sum + rawBank(family).length, 0);
}

// ---------------------------------------------------------------------------
// Priority ordering (miner-driven, deterministic)
// ---------------------------------------------------------------------------

/** One family bank ranked by mined-cluster priority. */
export interface BankPriorityEntry {
  readonly family: BankFamily;
  /** Sum of mined cluster priorities for this family (0 when unmined). */
  readonly cluster_priority: number;
  /** How many mined clusters touch this family. */
  readonly cluster_count: number;
  readonly admissible_tasks: readonly CurriculumTask[];
}

/**
 * Order the banks by the priority of the mined clusters touching each
 * family (spec §9.1 priority: the curriculum leans where mining says the
 * boundary is). Families without clusters keep their banks, ordered by
 * name after every mined family. Deterministic: priority desc, then
 * cluster_count desc, then family asc.
 */
export function banksByPriority(clusters: readonly { readonly task_type: string; readonly priority: number }[]): readonly BankPriorityEntry[] {
  const byFamily = new Map<BankFamily, { priority: number; count: number }>();
  for (const family of BANK_FAMILIES) byFamily.set(family, { priority: 0, count: 0 });
  for (const cluster of clusters) {
    const entry = byFamily.get(cluster.task_type as BankFamily);
    if (entry === undefined) continue;
    entry.priority += cluster.priority;
    entry.count += 1;
  }
  return [...byFamily.entries()]
    .map(([family, stats]) => ({
      family,
      cluster_priority: Math.round(stats.priority * 1e6) / 1e6,
      cluster_count: stats.count,
      admissible_tasks: bankFor(family),
    }))
    .sort((a, b) => {
      if (b.cluster_priority !== a.cluster_priority) return b.cluster_priority - a.cluster_priority;
      if (b.cluster_count !== a.cluster_count) return b.cluster_count - a.cluster_count;
      return a.family < b.family ? -1 : 1;
    });
}

// ---------------------------------------------------------------------------
// Synthetic-share accounting (the 30% cap, spec §9.5)
// ---------------------------------------------------------------------------

/** Dev-suite composition used for the synthetic-share cap. */
export interface SyntheticShareCounts {
  readonly dev_total: number;
  readonly synthetic_dev: number;
}

/** The current synthetic share of the dev suite (0 when the suite is empty). */
export function syntheticShare(counts: SyntheticShareCounts): number {
  if (counts.dev_total === 0) return 0;
  return Math.round((counts.synthetic_dev / counts.dev_total) * 1e6) / 1e6;
}

/** The verdict of a synthetic-share cap check. */
export interface CapVerdict {
  readonly ok: boolean;
  readonly share_after: number;
  readonly allowed: number;
  readonly reason: string;
}

/**
 * Would adding `pending` synthetic cases keep the dev suite within the cap?
 * Same math the live curriculum applies at generation time: share_after =
 * (synthetic + pending) / (total + pending), allowed iff <= cap (+1e-9
 * rounding tolerance). `allowed` is how many of the pending cases may be
 * added this round (never negative, never more than pending).
 */
export function syntheticCapAllows(counts: SyntheticShareCounts, pending: number, cap: number): CapVerdict {
  if (pending < 0) {
    return { ok: false, share_after: syntheticShare(counts), allowed: 0, reason: 'pending synthetic additions cannot be negative' };
  }
  const shareAfter = counts.dev_total + pending === 0
    ? 0
    : Math.round(((counts.synthetic_dev + pending) / (counts.dev_total + pending)) * 1e6) / 1e6;
  const ok = shareAfter <= cap + 1e-9;
  const allowed = ok
    ? pending
    : Math.max(0, roomForSynthetic(counts, cap));
  return {
    ok,
    share_after: shareAfter,
    allowed,
    reason: ok
      ? `share after ${counts.synthetic_dev + pending}/${counts.dev_total + pending} = ${shareAfter} within cap ${cap}`
      : `share after ${counts.synthetic_dev + pending}/${counts.dev_total + pending} = ${shareAfter} exceeds cap ${cap} (§9.5)`,
  };
}

/**
 * How many MORE synthetic cases the dev suite can absorb before the cap is
 * breached: the largest k with (synthetic + k)/(total + k) <= cap. At
 * cap >= 1 the cap is not binding (report a saturating large number, not
 * Infinity, so downstream arithmetic stays deterministic).
 */
export function roomForSynthetic(counts: SyntheticShareCounts, cap: number): number {
  if (cap >= 1) return Number.MAX_SAFE_INTEGER;
  if (counts.dev_total <= 0) return 0;
  const headroom = cap * counts.dev_total - counts.synthetic_dev;
  if (headroom <= 0) return 0;
  return Math.floor(headroom / (1 - cap) + 1e-9);
}

// ---------------------------------------------------------------------------
// Bank summary (ops display) + integrity
// ---------------------------------------------------------------------------

/** One bank summary row for the operator surface. */
export interface BankSummaryRow {
  readonly family: BankFamily;
  readonly admissible: number;
  readonly excluded: number;
  readonly rungs: readonly number[];
  readonly mean_rung: number;
  readonly boundary_near_share: number;
  readonly target_modes: readonly string[];
}

/** Summarize every bank for ops display (deterministic family order). */
export function bankSummary(): readonly BankSummaryRow[] {
  return BANK_FAMILIES.map((family) => {
    const admissible = bankFor(family);
    const raw = rawBank(family);
    const rungs = admissible.map((t) => t.difficulty);
    const mean = rungs.length === 0 ? 0 : Math.round((rungs.reduce((s, r) => s + r, 0) / rungs.length) * 100) / 100;
    const nearShare = admissible.length === 0
      ? 0
      : Math.round((admissible.filter((t) => t.difficultyBand === 'boundary-near').length / admissible.length) * 100) / 100;
    return {
      family,
      admissible: admissible.length,
      excluded: raw.length - admissible.length,
      rungs,
      mean_rung: mean,
      boundary_near_share: nearShare,
      target_modes: [...new Set(admissible.map((t) => t.targetsFailureMode))].sort(),
    };
  });
}

/** The result of a bank integrity check. */
export interface BankIntegrity {
  readonly ok: boolean;
  readonly problems: readonly string[];
}

/**
 * Check every bank: every ADMISSIBLE task has a reference solution and an
 * automatic grader; every excluded task is exactly one without an automatic
 * grader; ladders are monotone; labels are SYNTHETIC; bands match rungs.
 * Empty problems mean the banks are sound.
 */
export function curriculumIntegrity(): BankIntegrity {
  const problems: string[] = [];
  const seenIds = new Set<string>();

  if (BANK_FAMILIES.length < 10) {
    problems.push(`only ${BANK_FAMILIES.length} families carry banks — the bar is 10+`);
  }

  for (const family of BANK_FAMILIES) {
    const raw = rawBank(family);
    if (raw.length < 6 || raw.length > 10) {
      problems.push(`bank ${family} has ${raw.length} tasks — the bar is 6-10 per family`);
    }
    for (const task of raw) {
      if (seenIds.has(task.taskId)) problems.push(`${task.taskId}: duplicate taskId`);
      seenIds.add(task.taskId);
      if (task.family !== family) problems.push(`${task.taskId}: family mismatch`);
      if (task.label !== 'SYNTHETIC') problems.push(`${task.taskId}: label must be SYNTHETIC (§0.7)`);
      if (!task.sourceNotes.includes('SYNTHETIC')) problems.push(`${task.taskId}: sourceNotes must name the synthetic provenance`);
      if (task.instruction.trim() === '') problems.push(`${task.taskId}: empty instruction`);
      if (task.difficulty < 1 || task.difficulty > 5) problems.push(`${task.taskId}: difficulty rung outside 1..5`);
      const band = bandOf(task.difficulty);
      if (task.difficultyBand !== band) problems.push(`${task.taskId}: band ${task.difficultyBand} does not match rung ${task.difficulty} (${band})`);
      if (Object.keys(task.referenceSolution).length === 0) {
        problems.push(`${task.taskId}: referenceSolution must be non-empty (§9.5)`);
      }
      if (task.automaticGraderRequired) {
        if (task.graderKind !== 'deterministic' && task.graderKind !== 're_derivation') {
          problems.push(`${task.taskId}: admissible task must declare an automatic grader kind`);
        }
        if (task.graderChecks.length < 2) problems.push(`${task.taskId}: automatic grader needs at least 2 checks`);
      } else if (task.graderKind !== 'model_judge') {
        problems.push(`${task.taskId}: excluded task must be exactly one lacking an automatic grader (model_judge)`);
      }
      if (task.targetsFailureMode.trim() === '') problems.push(`${task.taskId}: targetsFailureMode must be non-empty`);
    }

    // Ladder monotonicity: difficulty and band order never decrease.
    const ladder = ladderProgression(family);
    for (let i = 1; i < ladder.length; i += 1) {
      const prev = ladder[i - 1] as CurriculumTask;
      const current = ladder[i] as CurriculumTask;
      if (current.difficulty < prev.difficulty) {
        problems.push(`bank ${family}: ladder rung decreases at ${current.taskId}`);
      }
      if (bandOrder(current.difficultyBand) < bandOrder(prev.difficultyBand)) {
        problems.push(`bank ${family}: ladder band decreases at ${current.taskId}`);
      }
    }
  }

  return { ok: problems.length === 0, problems };
}

/** Assert bank integrity; throws on the first problem batch (used by tests and boot). */
export function assertCurriculumIntegrity(): void {
  const { ok, problems } = curriculumIntegrity();
  if (!ok) {
    throw new Error(`curriculum bank integrity failed (${problems.length} problems):\n  - ${problems.join('\n  - ')}`);
  }
}

/** Ladder position of a band (monotonicity checks). */
function bandOrder(band: DifficultyBand): number {
  switch (band) {
    case 'below-boundary':
      return 0;
    case 'boundary-near':
      return 1;
    case 'above-boundary':
      return 2;
  }
}
