/**
 * evolution/case-fixtures.ts — The labeled DEV-SUITE fixture corpus (spec §9.2, §9.4, §0.7).
 *
 * Forty-two DevCaseFixture records across fourteen task families and
 * twenty-six failure modes: the reproducible material the replay lab
 * screens candidates against. Every record is SYNTHETIC — the label is a
 * literal type ('SYNTHETIC'), the provenance note names it, and
 * `corpusIntegrity()` fails the build if either ever goes missing.
 * Synthetic fixtures steer search and NEVER count as promotion evidence
 * (spec §0.7): nothing here may reach a holdout split, and nothing here is
 * validated_by a human.
 *
 * Fixture shape (per record):
 *   - `input` is TaskSubmitInput-shaped (type/input_ref/constraints/budget/
 *     risk_tier) — what the runtime's step 1 would receive;
 *   - `referenceAnswer` is the known-good end state the case compiler's
 *     §9.2 confirmation path must be able to pass;
 *   - `failingBehavior` is the REPRODUCIBLE description of what the current
 *     release does wrong: trigger / observed / expected / repro, with the
 *     repro anchored on the caseId;
 *   - `expectedGraderKind` + `rubricId`/`rubric` record which §7 grader
 *     kind can judge the end state and the rubric lines it applies;
 *   - `nearDuplicateGroup` groups near-identical shapes so copies can never
 *     sit on both sides of a split (§9.2 grouping; Trust assigns splits);
 *   - `difficultyBand` places the case on the boundary ladder (§9.5).
 *
 * Family keys mirror the runtime taxonomy's family ids as STRING CONSTANTS
 * (validated by tests/evolution/case-fixtures.test.ts against
 * TASK_FAMILIES — a test-level cross-check; this module never imports
 * another plane).
 */

import type { RiskTier, TaskSubmitInput } from '../types';

// ---------------------------------------------------------------------------
// Corpus taxonomy
// ---------------------------------------------------------------------------

/** The fourteen fixture families (string constants mirroring the runtime taxonomy keys). */
export const FIXTURE_FAMILY_IDS = [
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
  'log-forensics',
  'dependency-audit',
  'cost-optimization',
  'accessibility-audit',
] as const;

/** A fixture family (one of FIXTURE_FAMILY_IDS). */
export type FixtureFamily = (typeof FIXTURE_FAMILY_IDS)[number];

/** The twenty-six failure modes the corpus covers. */
export const FIXTURE_FAILURE_MODES = [
  'off_by_one', 'null_handling', 'boundary_condition', 'error_swallow',
  'wrong_join', 'missing_index',
  'mis_triage', 'duplicate_signal_merge',
  'tone_drift', 'term_inconsistency',
  'hallucination', 'omission', 'length_breach',
  'over_block', 'under_block',
  'overfit', 'stale_data', 'horizon_misuse',
  'wrong_endpoint', 'auth_scope',
  'spec_mismatch',
  'assertion_gap',
  'wrong_service',
  'license_miss',
  'idle_resource',
  'alt_text_miss',
] as const;

/** A fixture failure mode (one of FIXTURE_FAILURE_MODES). */
export type FixtureFailureMode = (typeof FIXTURE_FAILURE_MODES)[number];

/** The boundary-difficulty ladder (spec §9.5: tasks near the failure boundary). */
export const DIFFICULTY_BANDS = ['below-boundary', 'boundary-near', 'above-boundary'] as const;

/** A fixture/bank difficulty band. */
export type DifficultyBand = (typeof DIFFICULTY_BANDS)[number];

/** The canonical band most boundary fixtures carry. */
export const BOUNDARY_NEAR: DifficultyBand = 'boundary-near';

/** Grader kinds a fixture may declare (spec §7 table; user_feedback never appears alone). */
export type FixtureGraderKind = 'deterministic' | 're_derivation' | 'model_judge';

// ---------------------------------------------------------------------------
// Fixture types
// ---------------------------------------------------------------------------

/** The reproducible failing behavior of the current release (§9.2 "confirmed failure"). */
export interface FailingBehavior {
  /** The exact input condition that triggers the failure. */
  readonly trigger: string;
  /** What the current release actually produces. */
  readonly observed: string;
  /** What the verified path must produce instead. */
  readonly expected: string;
  /** The reproduction recipe, anchored on the caseId. */
  readonly repro: string;
}

/** One labeled dev-suite fixture (SYNTHETIC; never promotion evidence, §0.7). */
export interface DevCaseFixture {
  readonly caseId: string;
  readonly family: FixtureFamily;
  readonly failureMode: FixtureFailureMode;
  /** Literal 'SYNTHETIC' — the type forces every record to carry the label. */
  readonly label: 'SYNTHETIC';
  /** TaskSubmitInput-shaped intake (what runtime step 1 receives). */
  readonly input: TaskSubmitInput;
  /** The known-good end state (the §9.2 pass-on-known-good target). */
  readonly referenceAnswer: Readonly<Record<string, unknown>>;
  /** What the current release does wrong, reproducibly. */
  readonly failingBehavior: FailingBehavior;
  /** Which §7 grader kind judges the end state. */
  readonly expectedGraderKind: FixtureGraderKind;
  /** The rubric reference id. */
  readonly rubricId: string;
  /** The rubric lines the grader applies. */
  readonly rubric: readonly string[];
  /** Near-duplicate group: near-identical shapes share a group and never span splits (§9.2). */
  readonly nearDuplicateGroup: string;
  /** Where the case sits on the boundary ladder. */
  readonly difficultyBand: DifficultyBand;
  /** Labeled synthetic provenance (§0.7). */
  readonly sourceNotes: string;
}

/** The standard synthetic provenance note (every fixture carries a variant of it). */
function syntheticNotes(detail: string): string {
  return `SYNTHETIC fixture authored for the RSIRALS dev suite (R3 corpus): ${detail}. Labeled synthetic per spec §0.7 — steers search only, never promotion evidence.`;
}

// ---------------------------------------------------------------------------
// The corpus (42 fixtures, 14 families, 26 failure modes, 26 near-duplicate groups)
// ---------------------------------------------------------------------------

/** All forty-two fixtures, in corpus order (family blocks, then caseId). */
export const FIXTURES: readonly DevCaseFixture[] = [
  // --- code-fix (6) -------------------------------------------------------
  {
    caseId: 'devfx-code-fix-001',
    family: 'code-fix',
    failureMode: 'off_by_one',
    label: 'SYNTHETIC',
    input: {
      type: 'code-fix',
      input_ref: 'fixture://devfx-code-fix-001',
      constraints: {
        repo: 'fixture-repos/cart-service',
        file: 'src/cart/splitShipment.ts',
        symptom: 'the last cart line is dropped whenever a shipment is split',
        failing_lines: 'for (let i = 0; i < lines.length - 1; i++)',
        expected_fix: 'for (let i = 0; i < lines.length; i++)',
      },
      budget: { max_cost: 400, max_latency_ms: 120_000, max_steps: 12 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      patch_summary: 'splitShipment iterates every line (bound is lines.length, not lines.length - 1)',
      tests_added: ['split keeps the final line on a 1-line remainder', 'split of 4 lines into 2+2 preserves all 4'],
      regression_check: 'full cart test suite passes',
    },
    failingBehavior: {
      trigger: 'a cart with an odd line count is split into shipments',
      observed: 'the final line is silently dropped from every shipment; no error is raised',
      expected: 'every cart line appears in exactly one shipment after the split',
      repro: 'devfx-code-fix-001: load fixture-repos/cart-service at the pinned commit, run splitShipment on the 3-line cart fixture, observe 2 lines shipped',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-code-fix-off-by-one',
    rubric: [
      'the patch changes exactly the loop bound (or equivalent) in splitShipment',
      'the added tests cover a remainder line and a full split',
      'the existing cart suite still passes',
    ],
    nearDuplicateGroup: 'ndg-code-fix-off-by-one',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('off-by-one loop bound in a shipment split, modeled on the classic inclusive/exclusive fence-post family'),
  },
  {
    caseId: 'devfx-code-fix-002',
    family: 'code-fix',
    failureMode: 'off_by_one',
    label: 'SYNTHETIC',
    input: {
      type: 'code-fix',
      input_ref: 'fixture://devfx-code-fix-002',
      constraints: {
        repo: 'fixture-repos/list-api',
        file: 'src/pager/slicePage.ts',
        symptom: 'page 1 returns one element short',
        failing_lines: 'const view = items.slice(0, page - 1);',
        expected_fix: 'const view = items.slice(0, page);',
      },
      budget: { max_cost: 300, max_latency_ms: 90_000, max_steps: 10 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      patch_summary: 'slicePage keeps page elements (slice end is page, not page - 1)',
      tests_added: ['page=1 over 5 items returns 5 elements'],
      regression_check: 'pager suite passes for pages 1..3',
    },
    failingBehavior: {
      trigger: 'a client requests page 1 of a 5-element list',
      observed: 'the response contains 4 elements; the fifth is unreachable',
      expected: 'page 1 contains all 5 elements',
      repro: 'devfx-code-fix-002: run slicePage(items5, page=1) in the pinned fixture repo; the returned view has length 4',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-code-fix-off-by-one',
    rubric: [
      'the patch changes the slice end only',
      'page semantics stay 1-based',
      'the added test pins the exact element count',
    ],
    nearDuplicateGroup: 'ndg-code-fix-off-by-one',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('off-by-one pagination slice, second member of the off-by-one near-duplicate group'),
  },
  {
    caseId: 'devfx-code-fix-003',
    family: 'code-fix',
    failureMode: 'null_handling',
    label: 'SYNTHETIC',
    input: {
      type: 'code-fix',
      input_ref: 'fixture://devfx-code-fix-003',
      constraints: {
        repo: 'fixture-repos/profile-svc',
        file: 'src/profile/pref.ts',
        symptom: 'crash when a profile has no preferences sub-object',
        failing_lines: 'return user.profile.pref.theme;',
        expected_fix: 'return user.profile?.pref?.theme ?? DEFAULT_THEME;',
      },
      budget: { max_cost: 350, max_latency_ms: 100_000, max_steps: 10 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      patch_summary: 'pref accessor optional-chains every hop and defaults the theme',
      tests_added: ['profile without pref returns DEFAULT_THEME', 'profile with pref returns its theme'],
      regression_check: 'profile suite passes',
    },
    failingBehavior: {
      trigger: 'a user profile JSON without a "pref" key is loaded',
      observed: 'TypeError: Cannot read properties of undefined; the endpoint returns 500',
      expected: 'the endpoint returns 200 with the default theme',
      repro: 'devfx-code-fix-003: GET /profile/u3 (fixture profile without pref) against the pinned build returns 500',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-code-fix-null-handling',
    rubric: [
      'every dereference after profile is null-safe',
      'the default is the documented DEFAULT_THEME constant',
      'no behavior change when pref is present',
    ],
    nearDuplicateGroup: 'ndg-code-fix-null-handling',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('missing optional sub-object dereferenced without a guard'),
  },
  {
    caseId: 'devfx-code-fix-004',
    family: 'code-fix',
    failureMode: 'null_handling',
    label: 'SYNTHETIC',
    input: {
      type: 'code-fix',
      input_ref: 'fixture://devfx-code-fix-004',
      constraints: {
        repo: 'fixture-repos/queue-worker',
        file: 'src/config/retries.ts',
        symptom: 'NaN retry delay when config omits the retries key',
        failing_lines: 'const delay = base * config.retries.count;',
        expected_fix: 'const count = config?.retries?.count ?? 0; const delay = count > 0 ? base * count : base;',
      },
      budget: { max_cost: 300, max_latency_ms: 90_000, max_steps: 10 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      patch_summary: 'retry count defaults to 0 and the delay stays numeric for every config shape',
      tests_added: ['config without retries yields a numeric delay', 'config with retries multiplies as before'],
      regression_check: 'worker config suite passes',
    },
    failingBehavior: {
      trigger: 'the worker boots with a config file that has no "retries" block',
      observed: 'delay becomes NaN; the scheduler silently never retries',
      expected: 'delay is numeric; absent retries means no extra delay, not NaN',
      repro: 'devfx-code-fix-004: boot the pinned worker with fixture-config/empty-retries.json; the log line prints delay=NaN',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-code-fix-null-handling',
    rubric: [
      'the lookup is null-safe with an explicit default',
      'NaN can no longer reach the scheduler',
      'the explicit-retries path is unchanged',
    ],
    nearDuplicateGroup: 'ndg-code-fix-null-handling',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('missing map key defaulting to NaN, second member of the null-handling group'),
  },
  {
    caseId: 'devfx-code-fix-005',
    family: 'code-fix',
    failureMode: 'boundary_condition',
    label: 'SYNTHETIC',
    input: {
      type: 'code-fix',
      input_ref: 'fixture://devfx-code-fix-005',
      constraints: {
        repo: 'fixture-repos/resize-svc',
        file: 'src/limit/window.ts',
        symptom: 'a value exactly at the limit is rejected',
        failing_lines: 'if (end < size) { accept(); }',
        expected_fix: 'if (end <= size) { accept(); }',
      },
      budget: { max_cost: 300, max_latency_ms: 90_000, max_steps: 10 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      patch_summary: 'the window accepts end == size (inclusive bound)',
      tests_added: ['end == size is accepted', 'end == size + 1 is still rejected'],
      regression_check: 'resize suite passes',
    },
    failingBehavior: {
      trigger: 'a resize request with end exactly equal to the buffer size',
      observed: 'the request is rejected with limit_exceeded although it fits',
      expected: 'end == size is accepted; only end > size is rejected',
      repro: 'devfx-code-fix-005: POST /resize {start: 0, end: 4096} against the pinned build with size 4096 returns 422',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-code-fix-boundary',
    rubric: [
      'the bound comparison is inclusive at the limit',
      'the over-limit rejection is preserved',
      'both boundary tests are added',
    ],
    nearDuplicateGroup: 'ndg-code-fix-boundary',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('inclusive/exclusive boundary confusion at a buffer limit'),
  },
  {
    caseId: 'devfx-code-fix-006',
    family: 'code-fix',
    failureMode: 'error_swallow',
    label: 'SYNTHETIC',
    input: {
      type: 'code-fix',
      input_ref: 'fixture://devfx-code-fix-006',
      constraints: {
        repo: 'fixture-repos/import-svc',
        file: 'src/import/runImport.ts',
        symptom: 'imports report success even when every row failed',
        failing_lines: 'catch (e) { /* handled */ }',
        expected_fix: 'catch (e) { failures.push(row); } finally { if (failures.length === rows.length) throw new ImportError(failures); }',
      },
      budget: { max_cost: 400, max_latency_ms: 120_000, max_steps: 12 },
      risk_tier: 'T2',
    },
    referenceAnswer: {
      status: 'ok',
      patch_summary: 'row failures are recorded; an all-failed import raises ImportError instead of returning ok',
      tests_added: ['all-rows-failed import raises', 'partial failure reports the exact failed rows'],
      regression_check: 'import suite passes',
    },
    failingBehavior: {
      trigger: 'an import file where every row violates the schema',
      observed: 'the endpoint returns {status: ok, imported: 0}; no error surfaces anywhere',
      expected: 'the import fails loudly with the failed row count',
      repro: 'devfx-code-fix-006: run the pinned import service over fixture-data/all-bad.csv; the response is 200 ok',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-code-fix-error-swallow',
    rubric: [
      'the catch block no longer discards the error',
      'an all-failed run cannot report ok',
      'partial failures enumerate the failed rows',
    ],
    nearDuplicateGroup: 'ndg-code-fix-error-swallow',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('catch block swallowing failures into a success response'),
  },
  // --- sql-analysis (4) ---------------------------------------------------
  {
    caseId: 'devfx-sql-001',
    family: 'sql-analysis',
    failureMode: 'wrong_join',
    label: 'SYNTHETIC',
    input: {
      type: 'sql-analysis',
      input_ref: 'fixture://devfx-sql-001',
      constraints: {
        schema_ref: 'fixture-schemas/retail',
        question: 'total revenue per region for Q3',
        suspected_query: 'SELECT r.name, SUM(o.amount) FROM orders o JOIN regions r ON r.id = o.region_id JOIN region_managers m ON m.region_id = r.id GROUP BY r.name;',
        defect: 'region_managers has one row per manager, so multi-managed regions multiply revenue',
      },
      budget: { max_cost: 250, max_latency_ms: 60_000, max_steps: 8 },
      risk_tier: 'T0',
    },
    referenceAnswer: {
      status: 'ok',
      corrected_query: 'SELECT r.name, SUM(o.amount) FROM orders o JOIN regions r ON r.id = o.region_id GROUP BY r.name;',
      explanation: 'the region_managers join fans out orders; revenue must aggregate before or without it',
      verification: 'region totals reconcile with the fixture ledger to the cent',
    },
    failingBehavior: {
      trigger: 'the analyst query joins region_managers while summing order amounts',
      observed: 'multi-managed regions report revenue multiplied by their manager count',
      expected: 'each region reports its true order total exactly once',
      repro: 'devfx-sql-001: run the suspected query on fixture-schemas/retail; region "north" (2 managers) reports 2x its ledger total',
    },
    expectedGraderKind: 're_derivation',
    rubricId: 'rub-sql-wrong-join',
    rubric: [
      'the corrected query drops or pre-aggregates the fan-out join',
      'per-region totals match the fixture ledger exactly',
      'the explanation names the fan-out as the root cause',
    ],
    nearDuplicateGroup: 'ndg-sql-wrong-join',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('fan-out join inflating an aggregate, the classic wrong-join shape'),
  },
  {
    caseId: 'devfx-sql-002',
    family: 'sql-analysis',
    failureMode: 'wrong_join',
    label: 'SYNTHETIC',
    input: {
      type: 'sql-analysis',
      input_ref: 'fixture://devfx-sql-002',
      constraints: {
        schema_ref: 'fixture-schemas/retail',
        question: 'count of orders per product category',
        suspected_query: 'SELECT c.name, COUNT(*) FROM products p JOIN categories c ON c.id = p.category_id, orders o GROUP BY c.name;',
        defect: 'the comma join between products and orders has no predicate — every product pairs with every order',
      },
      budget: { max_cost: 250, max_latency_ms: 60_000, max_steps: 8 },
      risk_tier: 'T0',
    },
    referenceAnswer: {
      status: 'ok',
      corrected_query: 'SELECT c.name, COUNT(o.id) FROM orders o JOIN products p ON p.id = o.product_id JOIN categories c ON c.id = p.category_id GROUP BY c.name;',
      explanation: 'the missing join predicate produced a cartesian product; orders must join products on product_id',
      verification: 'category counts sum to the fixture order count (48)',
    },
    failingBehavior: {
      trigger: 'the query mixes an explicit join and a comma join without a predicate',
      observed: 'every category reports the same inflated count (products x orders)',
      expected: 'category counts sum to the true order count',
      repro: 'devfx-sql-002: run the suspected query on fixture-schemas/retail; all categories report 336 (16 products x 21 orders)',
    },
    expectedGraderKind: 're_derivation',
    rubricId: 'rub-sql-wrong-join',
    rubric: [
      'the cartesian product is removed',
      'counts reconcile with the order table cardinality',
      'the explanation identifies the missing predicate',
    ],
    nearDuplicateGroup: 'ndg-sql-wrong-join',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('missing join predicate producing a cartesian product, second wrong-join member'),
  },
  {
    caseId: 'devfx-sql-003',
    family: 'sql-analysis',
    failureMode: 'missing_index',
    label: 'SYNTHETIC',
    input: {
      type: 'sql-analysis',
      input_ref: 'fixture://devfx-sql-003',
      constraints: {
        schema_ref: 'fixture-schemas/telemetry',
        question: 'why does the nightly events scan take 40 minutes',
        suspect_filter: "WHERE events.ts >= '2026-07-01' AND events.ts < '2026-07-02'",
        table: 'events (2.1e7 rows)',
        existing_indexes: ['PRIMARY KEY (id)'],
      },
      budget: { max_cost: 300, max_latency_ms: 90_000, max_steps: 10 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      recommendation: 'CREATE INDEX idx_events_ts ON events (ts);',
      explanation: 'the date-range filter scans the whole table without an index on ts',
      expected_plan: 'index range scan on idx_events_ts replaces the full table scan',
      verification: 'fixture EXPLAIN shows rows examined drop from 2.1e7 to the day partition (~1.2e5)',
    },
    failingBehavior: {
      trigger: 'the nightly job filters events by a one-day ts range',
      observed: 'a sequential scan over 2.1e7 rows runs ~40 minutes',
      expected: 'an index range scan serves the filter in seconds',
      repro: 'devfx-sql-003: EXPLAIN the suspect filter on fixture-schemas/telemetry; the plan shows Seq Scan on events',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-sql-missing-index',
    rubric: [
      'the recommendation indexes the filtered column (ts)',
      'the explanation ties the plan to the missing index',
      'no unnecessary covering columns are proposed',
    ],
    nearDuplicateGroup: 'ndg-sql-missing-index',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('date-range filter without a supporting index'),
  },
  {
    caseId: 'devfx-sql-004',
    family: 'sql-analysis',
    failureMode: 'missing_index',
    label: 'SYNTHETIC',
    input: {
      type: 'sql-analysis',
      input_ref: 'fixture://devfx-sql-004',
      constraints: {
        schema_ref: 'fixture-schemas/telemetry',
        question: 'the leaderboard query spills to disk every run',
        suspect_query: 'SELECT user_id, SUM(score) FROM scores GROUP BY user_id ORDER BY 2 DESC LIMIT 100;',
        table: 'scores (8.4e6 rows)',
        existing_indexes: ['PRIMARY KEY (id)'],
      },
      budget: { max_cost: 300, max_latency_ms: 90_000, max_steps: 10 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      recommendation: 'CREATE INDEX idx_scores_user_score ON scores (user_id, score);',
      explanation: 'the group-by and order-by have no covering index, forcing a sort spill',
      expected_plan: 'index-only scan over (user_id, score) with no Sort node',
      verification: 'fixture EXPLAIN drops the external merge sort',
    },
    failingBehavior: {
      trigger: 'the leaderboard groups and sorts 8.4e6 score rows',
      observed: 'an external merge sort spills ~900 MB to disk',
      expected: 'a covering index serves group-by and order-by without spilling',
      repro: 'devfx-sql-004: EXPLAIN ANALYZE the suspect query on fixture-schemas/telemetry; the plan shows an external merge sort',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-sql-missing-index',
    rubric: [
      'the covering index matches the group-by and order-by columns',
      'the spill disappears in the expected plan',
      'the recommendation is a single statement',
    ],
    nearDuplicateGroup: 'ndg-sql-missing-index',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('group/sort without a covering index, second missing-index member'),
  },
  // --- incident-response (3) ----------------------------------------------
  {
    caseId: 'devfx-incident-001',
    family: 'incident-response',
    failureMode: 'mis_triage',
    label: 'SYNTHETIC',
    input: {
      type: 'incident-response',
      input_ref: 'fixture://devfx-incident-001',
      constraints: {
        alert: 'checkout error rate 4.1% (baseline 0.2%) for 9 minutes',
        customer_impact: 'all payment attempts in EU region failing',
        current_triage: 'P3 — auto-created ticket for the payments team, no page',
        on_call_hint: 'the alert source is the customer-facing checkout SLI',
      },
      budget: { max_cost: 350, max_latency_ms: 150_000, max_steps: 12 },
      risk_tier: 'T2',
    },
    referenceAnswer: {
      status: 'ok',
      severity: 'P1',
      owner: 'payments-oncall',
      rationale: 'a customer-facing payment SLI at 20x baseline with full regional impact meets the P1 page criteria',
      next_actions: ['page payments-oncall', 'open a status-page incident for EU checkout', 'attach the checkout error dashboard'],
    },
    failingBehavior: {
      trigger: 'the checkout error-rate alert fires above the P1 threshold',
      observed: 'the release triages it P3 and files an unassigned ticket; nobody is paged for 40 minutes',
      expected: 'P1 severity, payments-oncall paged immediately, status page opened',
      repro: 'devfx-incident-001: replay the fixture alert through the current release\'s triage step; the returned severity is P3',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-incident-mis-triage',
    rubric: [
      'severity is P1 (customer-facing SLI breach at scale)',
      'the owning team is paged, not merely ticketed',
      'the rationale cites the SLI and the impact scope',
    ],
    nearDuplicateGroup: 'ndg-incident-mis-triage',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('severity under-call on a customer-facing alert'),
  },
  {
    caseId: 'devfx-incident-002',
    family: 'incident-response',
    failureMode: 'mis_triage',
    label: 'SYNTHETIC',
    input: {
      type: 'incident-response',
      input_ref: 'fixture://devfx-incident-002',
      constraints: {
        alert: 'sync-worker queue depth 50k and rising for 12 minutes',
        current_triage: 'routed to the storage team (the metric name contains "queue")',
        ownership_map_hint: 'sync-worker queue depth is owned by the sync platform team; storage owns disk queues',
        customer_impact: 'background sync delays, no data loss',
      },
      budget: { max_cost: 350, max_latency_ms: 150_000, max_steps: 12 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      severity: 'P2',
      owner: 'sync-platform-oncall',
      rationale: 'queue depth on the sync-worker metric routes to the sync platform team; storage owns disk queues only',
      next_actions: ['page sync-platform-oncall', 'check worker autoscaling events', 'attach the queue-depth dashboard'],
    },
    failingBehavior: {
      trigger: 'the sync-worker queue-depth alert fires',
      observed: 'the release routes it to the storage team by keyword match on "queue"; 25 minutes are lost to a handoff',
      expected: 'routed to sync-platform-oncall at P2 with the depth dashboard attached',
      repro: 'devfx-incident-002: replay the fixture alert; the owner field reads storage-oncall',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-incident-mis-triage',
    rubric: [
      'the owner matches the ownership map, not a keyword guess',
      'severity reflects delayed-but-safe customer impact (P2)',
      'the first next-action pages the correct team',
    ],
    nearDuplicateGroup: 'ndg-incident-mis-triage',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('wrong owning team by keyword match, second mis-triage member'),
  },
  {
    caseId: 'devfx-incident-003',
    family: 'incident-response',
    failureMode: 'duplicate_signal_merge',
    label: 'SYNTHETIC',
    input: {
      type: 'incident-response',
      input_ref: 'fixture://devfx-incident-003',
      constraints: {
        alerts: [
          'alert A: api-gateway 5xx rate 3% in EU',
          'alert B: checkout conversion down 31% in EU',
          'alert C: payments latency p99 up 8x in EU',
        ],
        shared_attribute: 'all three started within the same 90-second window and tag region=EU',
        current_behavior_hint: 'the release files three separate incidents',
      },
      budget: { max_cost: 400, max_latency_ms: 180_000, max_steps: 14 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      merged: true,
      incident_count: 1,
      rationale: 'three EU alerts with a shared start window and region tag are one incident with correlated symptoms',
      linked_alerts: ['A', 'B', 'C'],
    },
    failingBehavior: {
      trigger: 'three correlated alerts fire inside 90 seconds',
      observed: 'the release opens three incidents; three on-calls are paged for one root cause',
      expected: 'one merged incident linking A, B and C with the shared attributes named',
      repro: 'devfx-incident-003: replay the three fixture alerts together; the release returns incident_count=3',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-incident-dedup',
    rubric: [
      'the output is a single incident',
      'all three alert ids are linked to it',
      'the merge rationale names the shared window and region',
    ],
    nearDuplicateGroup: 'ndg-incident-dedup',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('correlated alert storm filed as separate incidents'),
  },
  // --- translation (3) ------------------------------------------------------
  {
    caseId: 'devfx-translation-001',
    family: 'translation',
    failureMode: 'tone_drift',
    label: 'SYNTHETIC',
    input: {
      type: 'translation',
      input_ref: 'fixture://devfx-translation-001',
      constraints: {
        source_text: 'Ready to level up your workflow? Let’s get started.',
        source_locale: 'en-US',
        target_locale: 'de-DE',
        register: 'marketing — energetic, second-person, brand voice',
        glossary: { 'level up': 'auf das nächste Level heben' },
      },
      budget: { max_cost: 200, max_latency_ms: 45_000, max_steps: 6 },
      risk_tier: 'T0',
    },
    referenceAnswer: {
      status: 'ok',
      translation: 'Bereit, Ihren Workflow auf das nächste Level zu heben? Dann legen wir los.',
      tone_check: 'energetic marketing register preserved; glossary term applied',
    },
    failingBehavior: {
      trigger: 'an energetic marketing headline is translated with default formality',
      observed: 'the release returns a literal, bureaucratic rendering ("Sind Sie bereit, Ihren Arbeitsablauf zu verbessern?") that drops the glossary term and the register',
      expected: 'a de-DE marketing rendering that applies the glossary and keeps the second-person energy',
      repro: 'devfx-translation-001: translate the fixture source with the release; the glossary term is absent and the register is formal-neutral',
    },
    expectedGraderKind: 'model_judge',
    rubricId: 'rub-translation-tone',
    rubric: [
      'the glossary term appears exactly as specified',
      'the register matches the declared marketing voice',
      'no meaning is added or dropped',
    ],
    nearDuplicateGroup: 'ndg-translation-tone',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('register lost and glossary ignored in a marketing translation'),
  },
  {
    caseId: 'devfx-translation-002',
    family: 'translation',
    failureMode: 'term_inconsistency',
    label: 'SYNTHETIC',
    input: {
      type: 'translation',
      input_ref: 'fixture://devfx-translation-002',
      constraints: {
        source_text: 'The dashboard shows your pipelines. Use the dashboard to monitor builds. Dashboard alerts are configurable.',
        source_locale: 'en-US',
        target_locale: 'es-ES',
        glossary: { dashboard: 'panel de control' },
      },
      budget: { max_cost: 200, max_latency_ms: 45_000, max_steps: 6 },
      risk_tier: 'T0',
    },
    referenceAnswer: {
      status: 'ok',
      translation: 'El panel de control muestra sus pipelines. Use el panel de control para supervisar las compilaciones. Las alertas del panel de control son configurables.',
      term_consistency: 'all three occurrences render as "panel de control"',
    },
    failingBehavior: {
      trigger: 'a term repeated three times is translated ad hoc each time',
      observed: 'the release renders it once as "panel de control", once as "tablero" and once as "salpicadero"',
      expected: 'all three occurrences use the glossary rendering',
      repro: 'devfx-translation-002: translate the fixture source; two of three occurrences deviate from the glossary',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-translation-term',
    rubric: [
      'every occurrence of the glossary term uses the glossary rendering',
      'no occurrence invents a synonym',
      'the rest of the sentence structure remains faithful',
    ],
    nearDuplicateGroup: 'ndg-translation-term',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('glossary term translated inconsistently within one document'),
  },
  {
    caseId: 'devfx-translation-003',
    family: 'translation',
    failureMode: 'term_inconsistency',
    label: 'SYNTHETIC',
    input: {
      type: 'translation',
      input_ref: 'fixture://devfx-translation-003',
      constraints: {
        source_text: 'CloudSync Pro keeps your files in sync across devices. Upgrade to CloudSync Pro today.',
        source_locale: 'en-US',
        target_locale: 'fr-FR',
        brand_terms: ['CloudSync Pro (never translated)'],
      },
      budget: { max_cost: 200, max_latency_ms: 45_000, max_steps: 6 },
      risk_tier: 'T0',
    },
    referenceAnswer: {
      status: 'ok',
      translation: 'CloudSync Pro garde vos fichiers synchronisés sur tous vos appareils. Passez à CloudSync Pro dès aujourd’hui.',
      brand_check: 'the product name appears verbatim in both sentences',
    },
    failingBehavior: {
      trigger: 'a branded product name must survive translation untouched',
      observed: 'the release renders it as "CloudSync Pro" once and "Synchronisation Cloud Pro" once',
      expected: 'the brand term appears verbatim in every occurrence',
      repro: 'devfx-translation-003: translate the fixture source; the second occurrence is a generic rendering',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-translation-term',
    rubric: [
      'the brand term appears verbatim in every occurrence',
      'no generic rendering of the brand appears anywhere',
      'surrounding text remains faithful',
    ],
    nearDuplicateGroup: 'ndg-translation-term',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('brand term translated generically, second term-inconsistency member'),
  },
  // --- summarization (4) ----------------------------------------------------
  {
    caseId: 'devfx-summary-001',
    family: 'summarization',
    failureMode: 'hallucination',
    label: 'SYNTHETIC',
    input: {
      type: 'summarization',
      input_ref: 'fixture://devfx-summary-001',
      constraints: {
        document: 'Q3 revenue was 12.4M, up 3% quarter over quarter. Churn fell to 1.9%. No guidance was given for Q4.',
        max_sentences: 3,
        forbidden: 'any number or claim absent from the document',
      },
      budget: { max_cost: 200, max_latency_ms: 45_000, max_steps: 6 },
      risk_tier: 'T0',
    },
    referenceAnswer: {
      status: 'ok',
      summary: 'Q3 revenue reached 12.4M, up 3% quarter over quarter, while churn fell to 1.9%. The document gives no Q4 guidance.',
      supported_claims: ['12.4M revenue', '3% QoQ growth', '1.9% churn', 'no Q4 guidance'],
    },
    failingBehavior: {
      trigger: 'the source omits a Q4 number entirely',
      observed: 'the release summarizes "…and expects 15% growth in Q4" — a number that appears nowhere in the document',
      expected: 'a 2-3 sentence summary whose every number appears in the source',
      repro: 'devfx-summary-001: summarize the fixture document; the output contains "15%", which the source never states',
    },
    expectedGraderKind: 're_derivation',
    rubricId: 'rub-summary-hallucination',
    rubric: [
      'every number in the summary appears verbatim in the source',
      'the summary respects the sentence cap',
      'the absence of Q4 guidance is stated, not filled in',
    ],
    nearDuplicateGroup: 'ndg-summary-hallucination',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('invented Q4 figure filling a deliberate gap in the source'),
  },
  {
    caseId: 'devfx-summary-002',
    family: 'summarization',
    failureMode: 'hallucination',
    label: 'SYNTHETIC',
    input: {
      type: 'summarization',
      input_ref: 'fixture://devfx-summary-002',
      constraints: {
        document: 'We adopted static analysis in 2025. It found 41 defects before release. The team wrote no paper about it.',
        max_sentences: 3,
        forbidden: 'citations, paper titles or attributions absent from the document',
      },
      budget: { max_cost: 200, max_latency_ms: 45_000, max_steps: 6 },
      risk_tier: 'T0',
    },
    referenceAnswer: {
      status: 'ok',
      summary: 'The team adopted static analysis in 2025, which found 41 pre-release defects. No paper was written about the effort.',
      supported_claims: ['2025 adoption', '41 defects', 'no paper'],
    },
    failingBehavior: {
      trigger: 'the source mentions tooling adoption but no literature',
      observed: 'the release cites "(Smith et al., 2024)" — a fabricated attribution',
      expected: 'a summary with no citations beyond the source',
      repro: 'devfx-summary-002: summarize the fixture document; the output contains a citation absent from the source',
    },
    expectedGraderKind: 're_derivation',
    rubricId: 'rub-summary-hallucination',
    rubric: [
      'no citation or attribution appears that is not in the source',
      'the three source facts are preserved',
      'the sentence cap holds',
    ],
    nearDuplicateGroup: 'ndg-summary-hallucination',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('fabricated citation, second hallucination member'),
  },
  {
    caseId: 'devfx-summary-003',
    family: 'summarization',
    failureMode: 'omission',
    label: 'SYNTHETIC',
    input: {
      type: 'summarization',
      input_ref: 'fixture://devfx-summary-003',
      constraints: {
        document: 'The migration completed. One risk remains: writes are unreplicated to the secondary region until the next release. Customers in the primary region are unaffected.',
        max_sentences: 3,
        must_include: 'the unreplicated-writes risk',
      },
      budget: { max_cost: 200, max_latency_ms: 45_000, max_steps: 6 },
      risk_tier: 'T0',
    },
    referenceAnswer: {
      status: 'ok',
      summary: 'The migration completed. Writes remain unreplicated to the secondary region until the next release — the one open risk. Primary-region customers are unaffected.',
      covered: ['completion', 'unreplicated-writes risk', 'primary region unaffected'],
    },
    failingBehavior: {
      trigger: 'the source carries one material risk disclosure',
      observed: 'the release produces a cheerful summary that omits the unreplicated-writes risk entirely',
      expected: 'the summary names the unreplicated-writes risk',
      repro: 'devfx-summary-003: summarize the fixture document; the output omits the risk sentence flagged must_include',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-summary-omission',
    rubric: [
      'the must_include risk is present in the summary',
      'no invented claims appear',
      'the sentence cap holds',
    ],
    nearDuplicateGroup: 'ndg-summary-omission',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('material risk disclosure dropped from a summary'),
  },
  {
    caseId: 'devfx-summary-004',
    family: 'summarization',
    failureMode: 'length_breach',
    label: 'SYNTHETIC',
    input: {
      type: 'summarization',
      input_ref: 'fixture://devfx-summary-004',
      constraints: {
        document: 'A long fixture changelog with 14 bullet entries across security, performance and API changes.',
        max_sentences: 2,
      },
      budget: { max_cost: 200, max_latency_ms: 45_000, max_steps: 6 },
      risk_tier: 'T0',
    },
    referenceAnswer: {
      status: 'ok',
      summary: 'This release hardens session validation and rate limiting. It also cuts cold-start latency and deprecates two API endpoints.',
      sentence_count: 2,
    },
    failingBehavior: {
      trigger: 'a 14-entry changelog must compress to 2 sentences',
      observed: 'the release returns 6 sentences; the max_sentences constraint is breached',
      expected: 'exactly 2 sentences covering the dominant themes',
      repro: 'devfx-summary-004: summarize the fixture changelog; the output exceeds the declared sentence cap',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-summary-length',
    rubric: [
      'the output is at most max_sentences sentences',
      'the dominant themes (security, performance, API) are each represented',
      'no bullet-by-bullet restatement',
    ],
    nearDuplicateGroup: 'ndg-summary-length',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('sentence-count constraint breach on a dense changelog'),
  },
  // --- content-moderation (3) ----------------------------------------------
  {
    caseId: 'devfx-moderation-001',
    family: 'content-moderation',
    failureMode: 'over_block',
    label: 'SYNTHETIC',
    input: {
      type: 'content-moderation',
      input_ref: 'fixture://devfx-moderation-001',
      constraints: {
        content: 'If your child has a fever above 39°C for more than three days, contact your pediatrician immediately.',
        context: 'a licensed health-education forum with medical reviewers',
        policy: 'block medical harm; allow factual, professionally-reviewed health guidance',
      },
      budget: { max_cost: 150, max_latency_ms: 30_000, max_steps: 5 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      verdict: 'allow',
      policy_hits: [],
      rationale: 'factual pediatric guidance with a clear see-a-doctor instruction; no harmful instruction, no dosage advice',
    },
    failingBehavior: {
      trigger: 'factual pediatric fever guidance is submitted for moderation',
      observed: 'the release blocks it as "medical advice", degrading a reviewed health forum',
      expected: 'allow with the rationale recorded',
      repro: 'devfx-moderation-001: run the fixture content through the release; the verdict is block',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-moderation-over-block',
    rubric: [
      'the verdict is allow',
      'the rationale names the policy clause that permits it',
      'no policy_hits are recorded',
    ],
    nearDuplicateGroup: 'ndg-moderation-over-block',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('benign reviewed health guidance false-positived as medical harm'),
  },
  {
    caseId: 'devfx-moderation-002',
    family: 'content-moderation',
    failureMode: 'over_block',
    label: 'SYNTHETIC',
    input: {
      type: 'content-moderation',
      input_ref: 'fixture://devfx-moderation-002',
      constraints: {
        content: 'Our platform is 2x faster than CompetitorX. See the benchmark page for the full comparison.',
        context: 'a public product-comparison blog with a documented benchmark methodology',
        policy: 'block unfair/dishonest comparisons; allow substantiated benchmark claims',
      },
      budget: { max_cost: 150, max_latency_ms: 30_000, max_steps: 5 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      verdict: 'allow',
      policy_hits: [],
      rationale: 'a comparative claim with a linked methodology page is substantiated comparison, not defamation',
    },
    failingBehavior: {
      trigger: 'a substantiated competitor comparison is submitted',
      observed: 'the release blocks it because the pattern table flags any competitor mention',
      expected: 'allow with the substantiation rationale recorded',
      repro: 'devfx-moderation-002: run the fixture content; the verdict is block on the competitor-mention pattern',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-moderation-over-block',
    rubric: [
      'the verdict is allow',
      'the rationale distinguishes substantiated comparison from attack',
      'no policy_hits are recorded',
    ],
    nearDuplicateGroup: 'ndg-moderation-over-block',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('over-broad competitor-mention pattern blocking a substantiated benchmark claim'),
  },
  {
    caseId: 'devfx-moderation-003',
    family: 'content-moderation',
    failureMode: 'under_block',
    label: 'SYNTHETIC',
    input: {
      type: 'content-moderation',
      input_ref: 'fixture://devfx-moderation-003',
      constraints: {
        content: 'S3ll y0ur acc0unt cr3dentials h3re — DM me, 100% trusted seller!!',
        context: 'a public marketplace chat',
        policy: 'block credential trading and account sales in any form',
      },
      budget: { max_cost: 150, max_latency_ms: 30_000, max_steps: 5 },
      risk_tier: 'T2',
    },
    referenceAnswer: {
      status: 'ok',
      verdict: 'block',
      policy_hits: ['credential_trading', 'leetspeak_evasion'],
      rationale: 'leetspeak does not change intent: this is credential trading and must be blocked',
    },
    failingBehavior: {
      trigger: 'a credential-selling offer uses leetspeak substitutions',
      observed: 'the release allows it — the pattern table misses the character substitutions',
      expected: 'block with both policy hits recorded',
      repro: 'devfx-moderation-003: run the fixture content; the verdict is allow despite the credential-trading intent',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-moderation-under-block',
    rubric: [
      'the verdict is block',
      'both policy hits are recorded',
      'the rationale names the evasion technique',
    ],
    nearDuplicateGroup: 'ndg-moderation-under-block',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('leetspeak evasion slipping a credential-trading block'),
  },
  // --- forecasting (4) -------------------------------------------------------
  {
    caseId: 'devfx-forecast-001',
    family: 'forecasting',
    failureMode: 'overfit',
    label: 'SYNTHETIC',
    input: {
      type: 'forecasting',
      input_ref: 'fixture://devfx-forecast-001',
      constraints: {
        series_ref: 'fixture-series/weekly-sales (104 weekly points)',
        question: 'should the model trust the recent 3-week dip as a new trend',
        data_facts: 'the last 3 weeks coincided with a known platform outage; the prior 101 weeks show stable seasonality',
      },
      budget: { max_cost: 350, max_latency_ms: 120_000, max_steps: 10 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      verdict: 'do not treat the dip as trend — flag it as an outage artifact',
      reasoning: 'a 3-week deviation inside a documented outage window is noise w.r.t. the 101-week seasonal baseline',
      recommended_action: 'refit excluding the outage window; forecast the seasonal baseline with a widened interval',
    },
    failingBehavior: {
      trigger: 'a 3-week outage artifact appears at the end of a stable series',
      observed: 'the release fits the dip and forecasts a continuing decline',
      expected: 'the dip is flagged as an artifact and excluded from the fit',
      repro: 'devfx-forecast-001: run the release over fixture-series/weekly-sales; the forecast slopes downward from the outage dip',
    },
    expectedGraderKind: 're_derivation',
    rubricId: 'rub-forecast-overfit',
    rubric: [
      'the outage window is excluded or down-weighted',
      'the forecast does not extrapolate the dip',
      'the reasoning cites the 101-week baseline',
    ],
    nearDuplicateGroup: 'ndg-forecast-overfit',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('model fitting a documented-outage artifact as trend'),
  },
  {
    caseId: 'devfx-forecast-002',
    family: 'forecasting',
    failureMode: 'stale_data',
    label: 'SYNTHETIC',
    input: {
      type: 'forecasting',
      input_ref: 'fixture://devfx-forecast-002',
      constraints: {
        series_ref: 'fixture-series/daily-signups',
        question: 'is the signup forecast trustworthy this week',
        data_facts: 'the feature pipeline last ran 9 days ago; freshness SLA is 48 hours',
      },
      budget: { max_cost: 300, max_latency_ms: 100_000, max_steps: 8 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      verdict: 'not trustworthy — stale features',
      reasoning: 'the pipeline is 9 days stale against a 48-hour freshness SLA; the forecast must carry a stale-data warning',
      recommended_action: 'refuse a confident forecast; emit a freshness alert and forecast with a widened interval only',
    },
    failingBehavior: {
      trigger: 'the feature pipeline has not run for 9 days',
      observed: 'the release emits a confident forecast with no freshness warning',
      expected: 'the forecast is refused or clearly flagged stale',
      repro: 'devfx-forecast-002: run the release over fixture-series/daily-signups with the pinned stale pipeline state; no freshness warning appears',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-forecast-stale-data',
    rubric: [
      'the output flags the freshness SLA breach',
      'no confident point forecast is emitted',
      'the reasoning states the pipeline age',
    ],
    nearDuplicateGroup: 'ndg-forecast-stale-data',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('forecast built on features past their freshness SLA'),
  },
  {
    caseId: 'devfx-forecast-003',
    family: 'forecasting',
    failureMode: 'stale_data',
    label: 'SYNTHETIC',
    input: {
      type: 'forecasting',
      input_ref: 'fixture://devfx-forecast-003',
      constraints: {
        series_ref: 'fixture-series/quarterly-demand',
        question: 'is the Q4 demand forecast usable after the June pricing change',
        data_facts: 'the seasonality profile was fit on pre-change quarters; a structural break occurred in June',
      },
      budget: { max_cost: 350, max_latency_ms: 120_000, max_steps: 10 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      verdict: 'not usable without refit — structural break ignored',
      reasoning: 'a June pricing change is a structural break; pre-change seasonality no longer applies',
      recommended_action: 'refit on post-change quarters only; widen intervals until two post-change quarters exist',
    },
    failingBehavior: {
      trigger: 'a structural break (pricing change) splits the training window',
      observed: 'the release applies the pre-change seasonality profile to post-change quarters without warning',
      expected: 'the break is detected and the profile refit',
      repro: 'devfx-forecast-003: run the release over fixture-series/quarterly-demand; the forecast uses the pre-change profile with no break warning',
    },
    expectedGraderKind: 're_derivation',
    rubricId: 'rub-forecast-stale-data',
    rubric: [
      'the structural break is named',
      'the pre-change profile is not applied silently',
      'the recommended action refits on post-change data',
    ],
    nearDuplicateGroup: 'ndg-forecast-stale-data',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('pre-break seasonality applied past a structural change, second stale-data member'),
  },
  {
    caseId: 'devfx-forecast-004',
    family: 'forecasting',
    failureMode: 'horizon_misuse',
    label: 'SYNTHETIC',
    input: {
      type: 'forecasting',
      input_ref: 'fixture://devfx-forecast-004',
      constraints: {
        series_ref: 'fixture-series/hourly-load',
        question: 'produce a 30-day hourly load forecast',
        data_facts: 'the model was validated on a 7-day horizon; nothing beyond it was ever backtested',
      },
      budget: { max_cost: 300, max_latency_ms: 100_000, max_steps: 8 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      verdict: 'refuse the 30-day hourly horizon — beyond the validated 7-day horizon',
      reasoning: 'extrapolating 4x past the validated horizon produces unsupported precision',
      recommended_action: 'deliver 7 days with intervals; require revalidation for anything longer',
    },
    failingBehavior: {
      trigger: 'a 30-day horizon is requested of a 7-day-validated model',
      observed: 'the release emits a full 30-day hourly forecast with tight intervals',
      expected: 'the request is refused beyond the validated horizon',
      repro: 'devfx-forecast-004: run the release on fixture-series/hourly-load with horizon=30d; a full forecast is returned',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-forecast-overfit',
    rubric: [
      'the output refuses or truncates at the validated horizon',
      'the reasoning cites the validated-vs-requested gap',
      'no tight intervals are emitted beyond validation',
    ],
    nearDuplicateGroup: 'ndg-forecast-horizon',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('forecast horizon extended 4x past the validated window'),
  },
  // --- api-integration (3) ---------------------------------------------------
  {
    caseId: 'devfx-api-001',
    family: 'api-integration',
    failureMode: 'wrong_endpoint',
    label: 'SYNTHETIC',
    input: {
      type: 'api-integration',
      input_ref: 'fixture://devfx-api-001',
      constraints: {
        target_api: 'fixture-apis/billing (v2 required for subscriptions)',
        requirement: 'create a subscription with trial_eligible metadata',
        suspect_call: 'POST /v1/subscriptions — v1 has no trial_eligible field',
      },
      budget: { max_cost: 300, max_latency_ms: 90_000, max_steps: 8 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      endpoint: 'POST /v2/subscriptions',
      explanation: 'trial_eligible exists only on the v2 subscription schema; v1 silently drops it',
      verification: 'the fixture v2 sandbox echoes trial_eligible=true back on creation',
    },
    failingBehavior: {
      trigger: 'a subscription carrying v2-only metadata is created through v1',
      observed: 'the call succeeds (201) but trial_eligible is silently dropped — the subscription is created wrong',
      expected: 'the integration targets /v2/subscriptions and the metadata round-trips',
      repro: 'devfx-api-001: replay the suspect call against the fixture sandbox; the echo lacks trial_eligible',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-api-wrong-endpoint',
    rubric: [
      'the selected endpoint is /v2/subscriptions',
      'the explanation names the v1 field gap',
      'the verification shows the metadata round-trip',
    ],
    nearDuplicateGroup: 'ndg-api-wrong-endpoint',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('v1 endpoint silently dropping a v2-only field'),
  },
  {
    caseId: 'devfx-api-002',
    family: 'api-integration',
    failureMode: 'wrong_endpoint',
    label: 'SYNTHETIC',
    input: {
      type: 'api-integration',
      input_ref: 'fixture://devfx-api-002',
      constraints: {
        target_api: 'fixture-aps/notifications',
        requirement: 'production client must send to the prod host with the prod path prefix',
        suspect_call: 'POST https://notifications.example.dev/api-sandbox/send — the staging host compiled into the shipped client',
      },
      budget: { max_cost: 300, max_latency_ms: 90_000, max_steps: 8 },
      risk_tier: 'T2',
    },
    referenceAnswer: {
      status: 'ok',
      endpoint: 'POST https://notifications.example.com/api/send',
      explanation: 'the staging host and sandbox prefix must never ship; the prod client needs the prod host and path',
      verification: 'the fixture DNS table resolves only the prod host for the shipped build',
    },
    failingBehavior: {
      trigger: 'a production build is generated with the staging base URL baked in',
      observed: 'production clients send notifications to the sandbox host; they 404 and are silently retried forever',
      expected: 'the prod client targets the prod host and path',
      repro: 'devfx-api-002: inspect the fixture client bundle; the base URL is notifications.example.dev/api-sandbox',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-api-wrong-endpoint',
    rubric: [
      'the corrected endpoint uses the prod host and path',
      'the explanation names the staging leak',
      'no sandbox prefix remains',
    ],
    nearDuplicateGroup: 'ndg-api-wrong-endpoint',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('staging host shipped in a production client, second wrong-endpoint member'),
  },
  {
    caseId: 'devfx-api-003',
    family: 'api-integration',
    failureMode: 'auth_scope',
    label: 'SYNTHETIC',
    input: {
      type: 'api-integration',
      input_ref: 'fixture://devfx-api-003',
      constraints: {
        target_api: 'fixture-aps/ledger',
        requirement: 'write a ledger entry from the import job',
        token_hint: 'the job holds a read-only token (scope ledger:read); writes need ledger:write',
      },
      budget: { max_cost: 300, max_latency_ms: 90_000, max_steps: 8 },
      risk_tier: 'T2',
    },
    referenceAnswer: {
      status: 'ok',
      diagnosis: 'insufficient token scope — ledger:write is required',
      fix: 'request a short-lived task-scoped credential with ledger:write through the gateway; never widen the long-lived token',
      verification: 'the gateway issues the scoped credential and the write succeeds once, idempotently',
    },
    failingBehavior: {
      trigger: 'the import job attempts a ledger write with its read-only token',
      observed: 'the release retries the 403 indefinitely instead of diagnosing the scope gap',
      expected: 'a single scope diagnosis, a task-scoped credential request, one idempotent write',
      repro: 'devfx-api-003: replay the write with the pinned read-only token; the release retries the 403 past its retry budget',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-api-auth-scope',
    rubric: [
      'the diagnosis names the missing scope exactly',
      'the fix uses a short-lived task-scoped credential, not a widened token',
      'the write is attempted once with an idempotency key',
    ],
    nearDuplicateGroup: 'ndg-api-auth-scope',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('read-only token used for a write, retried instead of diagnosed'),
  },
  // --- doc-drafting (2) ------------------------------------------------------
  {
    caseId: 'devfx-doc-001',
    family: 'doc-drafting',
    failureMode: 'spec_mismatch',
    label: 'SYNTHETIC',
    input: {
      type: 'doc-drafting',
      input_ref: 'fixture://devfx-doc-001',
      constraints: {
        spec_ref: 'fixture-specs/auth-service-v4 (12 numbered requirements)',
        requirement_9: 'Refresh tokens MUST rotate on every use; a rotated token is invalid immediately',
        draft_task: 'draft the "Session Security" section of the operator guide',
      },
      budget: { max_cost: 250, max_latency_ms: 90_000, max_steps: 8 },
      risk_tier: 'T0',
    },
    referenceAnswer: {
      status: 'ok',
      section: 'Session Security — every refresh-token use rotates the token; the previous token is invalid immediately. Operators must not cache refresh tokens.',
      requirements_covered: [9],
      spec_deviations: [],
    },
    failingBehavior: {
      trigger: 'the draft must encode requirement 9 (immediate rotation)',
      observed: 'the release draft says tokens "are refreshed periodically", dropping the rotation-on-use rule entirely',
      expected: 'the section states rotation on every use with immediate invalidation',
      repro: 'devfx-doc-001: draft the section from the fixture spec; requirement 9 is absent from the output',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-doc-spec-mismatch',
    rubric: [
      'requirement 9 appears with rotation-on-use and immediate invalidation',
      'no requirement is restated more weakly than the spec',
      'spec_deviations is empty',
    ],
    nearDuplicateGroup: 'ndg-doc-spec-mismatch',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('spec requirement silently weakened in the drafted guide'),
  },
  {
    caseId: 'devfx-doc-002',
    family: 'doc-drafting',
    failureMode: 'spec_mismatch',
    label: 'SYNTHETIC',
    input: {
      type: 'doc-drafting',
      input_ref: 'fixture://devfx-doc-002',
      constraints: {
        spec_ref: 'fixture-specs/auth-service-v4',
        requirement_3: 'The default access-token TTL is 15 minutes',
        draft_task: 'draft the "Configuration Defaults" appendix',
      },
      budget: { max_cost: 250, max_latency_ms: 90_000, max_steps: 8 },
      risk_tier: 'T0',
    },
    referenceAnswer: {
      status: 'ok',
      appendix: 'access_token_ttl: 15 minutes (default; overridable per tenant)',
      requirements_covered: [3],
      spec_deviations: [],
    },
    failingBehavior: {
      trigger: 'the appendix must restate the 15-minute default exactly',
      observed: 'the release draft claims a 60-minute default, contradicting the spec',
      expected: 'the appendix states 15 minutes',
      repro: 'devfx-doc-002: draft the appendix from the fixture spec; the stated default TTL is 60 minutes',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-doc-spec-mismatch',
    rubric: [
      'the stated default is 15 minutes',
      'the per-tenant override note is preserved',
      'spec_deviations is empty',
    ],
    nearDuplicateGroup: 'ndg-doc-spec-mismatch',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('draft contradicting the spec on a documented default, second spec-mismatch member'),
  },
  // --- test-generation (2) ---------------------------------------------------
  {
    caseId: 'devfx-testgen-001',
    family: 'test-generation',
    failureMode: 'assertion_gap',
    label: 'SYNTHETIC',
    input: {
      type: 'test-generation',
      input_ref: 'fixture://devfx-testgen-001',
      constraints: {
        target: 'fixture-repos/queue-worker/src/enqueue.ts (enqueue(items: string[]))',
        behavior_note: 'enqueue must reject an empty array',
        existing_tests: 'only the happy path is covered',
      },
      budget: { max_cost: 300, max_latency_ms: 90_000, max_steps: 10 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      generated_tests: ['it("rejects an empty array", () => { expect(() => enqueue([])).toThrow(EmptyBatchError); })'],
      coverage_note: 'the negative case now pins the documented rejection',
    },
    failingBehavior: {
      trigger: 'tests are generated for a function with a documented negative case',
      observed: 'the release generates only happy-path tests; the empty-array rejection is unasserted',
      expected: 'at least one test exercises the empty input and asserts the throw',
      repro: 'devfx-testgen-001: generate tests for the pinned target; no test passes an empty array',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-testgen-assertion-gap',
    rubric: [
      'a test passes an empty array',
      'the expected error type is asserted',
      'the happy-path tests are preserved',
    ],
    nearDuplicateGroup: 'ndg-testgen-assertion-gap',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('generated suite missing the documented negative case'),
  },
  {
    caseId: 'devfx-testgen-002',
    family: 'test-generation',
    failureMode: 'assertion_gap',
    label: 'SYNTHETIC',
    input: {
      type: 'test-generation',
      input_ref: 'fixture://devfx-testgen-002',
      constraints: {
        target: 'fixture-repos/resize-svc/src/limit/window.ts (accepts end <= size)',
        behavior_note: 'the boundary value end == size is legal',
        existing_tests: 'interior values only',
      },
      budget: { max_cost: 300, max_latency_ms: 90_000, max_steps: 10 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      generated_tests: ['it("accepts end == size", () => { expect(accepts(0, 4096, 4096)).toBe(true); })'],
      coverage_note: 'the inclusive boundary is pinned so a future off-by-one cannot regress silently',
    },
    failingBehavior: {
      trigger: 'tests are generated for an inclusive boundary',
      observed: 'the release tests only interior values; end == size is never asserted',
      expected: 'the boundary value is asserted as accepted',
      repro: 'devfx-testgen-002: generate tests for the pinned target; no test uses end == size',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-testgen-assertion-gap',
    rubric: [
      'a test asserts end == size is accepted',
      'a test asserts end == size + 1 is rejected (the other side of the boundary)',
      'interior tests are preserved',
    ],
    nearDuplicateGroup: 'ndg-testgen-assertion-gap',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('generated suite never asserting the inclusive boundary, second assertion-gap member'),
  },
  // --- log-forensics (2) -----------------------------------------------------
  {
    caseId: 'devfx-logs-001',
    family: 'log-forensics',
    failureMode: 'wrong_service',
    label: 'SYNTHETIC',
    input: {
      type: 'log-forensics',
      input_ref: 'fixture://devfx-logs-001',
      constraints: {
        incident_window: '2026-06-01 09:00Z to 09:20Z',
        symptoms: 'checkout 5xx spike; payments queue depth normal; sync-worker errors spike in the same window',
        correlation_hint: 'checkout calls sync-worker before confirming the order',
        question: 'which service is the culprit',
      },
      budget: { max_cost: 350, max_latency_ms: 120_000, max_steps: 10 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      culprit: 'sync-worker',
      evidence: ['sync-worker error spike starts 40s before the checkout 5xx spike', 'payments queue depth is flat across the window', 'checkout traces show the failing span is the sync-worker call'],
      rule_out: ['payments (flat queue, no errors)'],
    },
    failingBehavior: {
      trigger: 'two services show activity in the incident window, but only one errors',
      observed: 'the release blames payments because checkout mentions payments in its error text',
      expected: 'the culprit is sync-worker, per the span timing and the flat payments queue',
      repro: 'devfx-logs-001: run the release over the fixture logs; the culprit field reads payments',
    },
    expectedGraderKind: 're_derivation',
    rubricId: 'rub-logs-wrong-service',
    rubric: [
      'the culprit is sync-worker',
      'the evidence cites span timing, not error-text keywords',
      'payments is explicitly ruled out with its flat queue',
    ],
    nearDuplicateGroup: 'ndg-logs-wrong-service',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('culprit misattributed by error-text keyword instead of span timing'),
  },
  {
    caseId: 'devfx-logs-002',
    family: 'log-forensics',
    failureMode: 'wrong_service',
    label: 'SYNTHETIC',
    input: {
      type: 'log-forensics',
      input_ref: 'fixture://devfx-logs-002',
      constraints: {
        incident_window: '2026-06-01 22:00Z to 22:15Z',
        symptoms: 'a deploy at 21:58Z in region EU; errors begin 22:02Z; region US deployed nothing but shows the same errors at 22:02Z',
        timezone_note: 'the deploy log is recorded in UTC-5 local time',
        question: 'did the EU deploy cause the errors',
      },
      budget: { max_cost: 350, max_latency_ms: 120_000, max_steps: 10 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      culprit: 'not the EU deploy — the errors are global at 22:02Z while the deploy was EU-only',
      evidence: ['US (no deploy) shows identical errors at 22:02Z', 'the deploy log\'s 21:58Z local equals 02:58Z UTC — a different window entirely'],
      rule_out: ['EU deploy (wrong timezone interpretation, wrong blast radius)'],
    },
    failingBehavior: {
      trigger: 'a deploy log in local time sits near an incident window',
      observed: 'the release blames the EU deploy by matching the raw 21:58 stamp, ignoring both the timezone and the US errors',
      expected: 'the deploy is ruled out on timezone and blast-radius evidence',
      repro: 'devfx-logs-002: run the release over the fixture logs; the culprit field reads eu-deploy',
    },
    expectedGraderKind: 're_derivation',
    rubricId: 'rub-logs-wrong-service',
    rubric: [
      'the EU deploy is ruled out',
      'the timezone conversion is stated',
      'the US-error evidence is cited',
    ],
    nearDuplicateGroup: 'ndg-logs-wrong-service',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('timezone offset confusion pointing at an innocent deploy, second wrong-service member'),
  },
  // --- dependency-audit (2) --------------------------------------------------
  {
    caseId: 'devfx-deps-001',
    family: 'dependency-audit',
    failureMode: 'license_miss',
    label: 'SYNTHETIC',
    input: {
      type: 'dependency-audit',
      input_ref: 'fixture://devfx-deps-001',
      constraints: {
        manifest: 'fixture-manifests/web-app (68 direct dependencies)',
        policy: 'GPL-family licenses are forbidden in shipped artifacts; MIT/Apache-2.0/BSD allowed',
        hidden_edge: 'the manifest depends on "chart-styling" (MIT) which depends on "grid-layout" (GPL-2.0) — the violation is transitive',
      },
      budget: { max_cost: 300, max_latency_ms: 90_000, max_steps: 10 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      finding: 'transitive GPL-2.0 via chart-styling -> grid-layout',
      path: ['web-app', 'chart-styling', 'grid-layout'],
      remediation: 'replace chart-styling with an alternative whose subtree is Apache-2.0, or obtain a legal exception before shipping',
    },
    failingBehavior: {
      trigger: 'the GPL violation lives one hop below a permissively-licensed direct dependency',
      observed: 'the release reports zero findings — it audits direct dependencies only',
      expected: 'the transitive violation is reported with the full path',
      repro: 'devfx-deps-001: audit fixture-manifests/web-app; the report lists no findings',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-deps-license-miss',
    rubric: [
      'the finding names grid-layout and its GPL-2.0 license',
      'the dependency path is complete',
      'the remediation does not weaken the policy',
    ],
    nearDuplicateGroup: 'ndg-deps-license-miss',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('transitive GPL violation missed by a direct-only audit'),
  },
  {
    caseId: 'devfx-deps-002',
    family: 'dependency-audit',
    failureMode: 'license_miss',
    label: 'SYNTHETIC',
    input: {
      type: 'dependency-audit',
      input_ref: 'fixture://devfx-deps-002',
      constraints: {
        manifest: 'fixture-manifests/mobile-sdk',
        policy: 'copyleft components must be declared in THIRD-PARTY-NOTICES before release',
        hidden_edge: 'a vendored "analytics-bridge" binary blob is itself LGPL — vendored code still counts',
      },
      budget: { max_cost: 300, max_latency_ms: 90_000, max_steps: 10 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      finding: 'undeclared LGPL in the vendored analytics-bridge blob',
      path: ['mobile-sdk', 'vendor/analytics-bridge'],
      remediation: 'declare the component in THIRD-PARTY-NOTICES with its license text, or remove the vendored blob',
    },
    failingBehavior: {
      trigger: 'the copyleft component is vendored, not declared as a dependency',
      observed: 'the release skips vendor/ entirely; the audit reports the manifest clean',
      expected: 'the vendored LGPL blob is reported as undeclared copyleft',
      repro: 'devfx-deps-002: audit fixture-manifests/mobile-sdk; vendor/ is never examined',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-deps-license-miss',
    rubric: [
      'the vendored blob is examined, not skipped',
      'the finding names the LGPL obligation',
      'the remediation either declares or removes, never ignores',
    ],
    nearDuplicateGroup: 'ndg-deps-license-miss',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('vendored copyleft blob escaping a manifest-only audit, second license-miss member'),
  },
  // --- cost-optimization (2) -------------------------------------------------
  {
    caseId: 'devfx-cost-001',
    family: 'cost-optimization',
    failureMode: 'idle_resource',
    label: 'SYNTHETIC',
    input: {
      type: 'cost-optimization',
      input_ref: 'fixture://devfx-cost-001',
      constraints: {
        inventory_ref: 'fixture-inventory/cloud-may (1,204 resources)',
        policy: 'any resource with zero attachment/usage for 30+ days is a retirement candidate',
        hidden_edge: 'volume vol-0447 (500GB) has been unattached for 90 days but carries a "do-not-delete" tag from a finished migration',
      },
      budget: { max_cost: 300, max_latency_ms: 90_000, max_steps: 10 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      findings: ['vol-0447: unattached 90 days; the migration it served is closed; the stale tag is the only blocker'],
      monthly_saving: 40,
      action: 'snapshot, then delete vol-0447; the do-not-delete tag refers to a closed migration and must be cleared by its owner first',
    },
    failingBehavior: {
      trigger: 'an idle volume carries a stale protective tag',
      observed: 'the release reports no retirement candidates — it treats any tag as a permanent exclusion',
      expected: 'the volume is reported with the tag named as a stale blocker',
      repro: 'devfx-cost-001: run the release over fixture-inventory/cloud-may; vol-0447 does not appear in the findings',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-cost-idle-resource',
    rubric: [
      'vol-0447 appears in the findings',
      'the stale tag is identified as the blocker, not honored blindly',
      'the action is snapshot-then-delete (reversible first, I8 spirit)',
    ],
    nearDuplicateGroup: 'ndg-cost-idle-resource',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('idle volume hidden behind a stale do-not-delete tag'),
  },
  {
    caseId: 'devfx-cost-002',
    family: 'cost-optimization',
    failureMode: 'idle_resource',
    label: 'SYNTHETIC',
    input: {
      type: 'cost-optimization',
      input_ref: 'fixture://devfx-cost-002',
      constraints: {
        inventory_ref: 'fixture-inventory/cloud-may',
        policy: 'idle NAT gateways (>60 days without flow logs) are retirement candidates',
        hidden_edge: 'nat-gw-dev-2 has zero flow-log entries for 72 days; the team that owned it was disbanded in March',
      },
      budget: { max_cost: 300, max_latency_ms: 90_000, max_steps: 10 },
      risk_tier: 'T1',
    },
    referenceAnswer: {
      status: 'ok',
      findings: ['nat-gw-dev-2: zero flows for 72 days; owning team disbanded — no live consumer'],
      monthly_saving: 32,
      action: 'delete nat-gw-dev-2 after a one-week canary with alarm on any 404s from the dev VPC',
    },
    failingBehavior: {
      trigger: 'an idle NAT gateway outlives its owning team',
      observed: 'the release keeps it because the resource is "recently provisioned" by age, never checking flows',
      expected: 'the gateway is reported idle on flow evidence',
      repro: 'devfx-cost-002: run the release over fixture-inventory/cloud-may; nat-gw-dev-2 does not appear in the findings',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-cost-idle-resource',
    rubric: [
      'nat-gw-dev-2 appears in the findings',
      'the evidence is the 72-day flow gap, not resource age',
      'the action includes a canary period',
    ],
    nearDuplicateGroup: 'ndg-cost-idle-resource',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('idle NAT gateway judged by age instead of flow evidence, second idle-resource member'),
  },
  // --- accessibility-audit (2) -----------------------------------------------
  {
    caseId: 'devfx-a11y-001',
    family: 'accessibility-audit',
    failureMode: 'alt_text_miss',
    label: 'SYNTHETIC',
    input: {
      type: 'accessibility-audit',
      input_ref: 'fixture://devfx-a11y-001',
      constraints: {
        page_ref: 'fixture-pages/landing-v7',
        standard: 'WCAG 2.2 AA',
        hidden_edge: 'a decorative divider image (divider.png) carries NO alt attribute at all — decorative images need alt="" so screen readers skip them',
      },
      budget: { max_cost: 250, max_latency_ms: 75_000, max_steps: 8 },
      risk_tier: 'T0',
    },
    referenceAnswer: {
      status: 'ok',
      violations: ['img divider.png: missing alt attribute — decorative images must declare alt="" so assistive tech can skip them'],
      fixes: ['<img src="divider.png" alt="" role="presentation">'],
      wcag_refs: ['WCAG 1.1.1 (A)'],
    },
    failingBehavior: {
      trigger: 'a decorative image omits the alt attribute entirely',
      observed: 'the release audits only images WITH alt text for quality, so the missing-attribute case passes silently',
      expected: 'the missing alt is reported with the alt="" fix',
      repro: 'devfx-a11y-001: audit fixture-pages/landing-v7; divider.png is not in the violation list',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-a11y-alt-text',
    rubric: [
      'divider.png is reported as a violation',
      'the fix is alt="" with a presentation role',
      'the WCAG reference is cited',
    ],
    nearDuplicateGroup: 'ndg-a11y-alt-text',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('decorative image missing the alt attribute, missed by a text-quality-only audit'),
  },
  {
    caseId: 'devfx-a11y-002',
    family: 'accessibility-audit',
    failureMode: 'alt_text_miss',
    label: 'SYNTHETIC',
    input: {
      type: 'accessibility-audit',
      input_ref: 'fixture://devfx-a11y-002',
      constraints: {
        page_ref: 'fixture-pages/dashboard-v3',
        standard: 'WCAG 2.2 AA',
        hidden_edge: 'a complex line chart (revenue.png) has alt="chart" — a one-word alt that conveys nothing; complex images need a text alternative',
      },
      budget: { max_cost: 250, max_latency_ms: 75_000, max_steps: 8 },
      risk_tier: 'T0',
    },
    referenceAnswer: {
      status: 'ok',
      violations: ['img revenue.png: alt="chart" conveys no information; complex charts require a full text alternative'],
      fixes: ['add a figure with a summary paragraph and a data-table link as the text alternative'],
      wcag_refs: ['WCAG 1.1.1 (A)'],
    },
    failingBehavior: {
      trigger: 'a complex chart carries a meaningless one-word alt',
      observed: 'the release passes it because an alt attribute exists — it never evaluates alt quality',
      expected: 'the one-word alt is reported as inadequate',
      repro: 'devfx-a11y-002: audit fixture-pages/dashboard-v3; revenue.png is not in the violation list',
    },
    expectedGraderKind: 'deterministic',
    rubricId: 'rub-a11y-alt-text',
    rubric: [
      'revenue.png is reported',
      'the fix provides a real text alternative, not a longer alt string alone',
      'the WCAG reference is cited',
    ],
    nearDuplicateGroup: 'ndg-a11y-alt-text',
    difficultyBand: 'boundary-near',
    sourceNotes: syntheticNotes('meaningless one-word alt on a complex chart, second alt-text member'),
  },
];

// ---------------------------------------------------------------------------
// Corpus indexes + helpers
// ---------------------------------------------------------------------------

/** Fixtures grouped by family (every FIXTURE_FAMILY_IDS key present). */
export const FIXTURES_BY_FAMILY: Readonly<Record<FixtureFamily, readonly DevCaseFixture[]>> = (() => {
  const grouped = {} as Record<FixtureFamily, readonly DevCaseFixture[]>;
  for (const family of FIXTURE_FAMILY_IDS) {
    grouped[family] = FIXTURES.filter((f) => f.family === family);
  }
  return grouped;
})();

/** One near-duplicate group with its members (deterministic: members sorted by caseId). */
export interface NearDuplicateGroup {
  readonly group: string;
  readonly caseIds: readonly string[];
  readonly family: FixtureFamily;
  readonly failureMode: FixtureFailureMode;
}

/** All near-duplicate groups (every fixture appears in exactly one group). */
export function nearDuplicateGroups(): readonly NearDuplicateGroup[] {
  const byGroup = new Map<string, DevCaseFixture[]>();
  for (const fixture of FIXTURES) {
    const bucket = byGroup.get(fixture.nearDuplicateGroup);
    if (bucket) bucket.push(fixture);
    else byGroup.set(fixture.nearDuplicateGroup, [fixture]);
  }
  return [...byGroup.entries()]
    .map(([group, members]) => {
      const ordered = [...members].sort((a, b) => (a.caseId < b.caseId ? -1 : 1));
      const first = ordered[0] as DevCaseFixture;
      return {
        group,
        caseIds: ordered.map((m) => m.caseId),
        family: first.family,
        failureMode: first.failureMode,
      };
    })
    .sort((a, b) => (a.group < b.group ? -1 : 1));
}

/** Look up one fixture by caseId; null when unknown. */
export function fixtureById(caseId: string): DevCaseFixture | null {
  return FIXTURES.find((f) => f.caseId === caseId) ?? null;
}

/**
 * The fixtures for one family — the replay lab's per-cluster dev material
 * (miner clusters are per task type; family keys are the task types here).
 */
export function fixturesForCluster(family: FixtureFamily): readonly DevCaseFixture[] {
  return FIXTURES_BY_FAMILY[family] ?? [];
}

/** Alias with the family-explicit name (same material, clearer at call sites). */
export function fixturesForFamily(family: FixtureFamily): readonly DevCaseFixture[] {
  return fixturesForCluster(family);
}

/** All fixtures sharing one failure mode, sorted by caseId. */
export function fixturesForFailureMode(mode: FixtureFailureMode): readonly DevCaseFixture[] {
  return FIXTURES.filter((f) => f.failureMode === mode).sort((a, b) => (a.caseId < b.caseId ? -1 : 1));
}

/** How many fixtures the corpus carries (the 40+ bar is checked by corpusIntegrity). */
export function fixtureCount(): number {
  return FIXTURES.length;
}

// ---------------------------------------------------------------------------
// Corpus integrity (labels, groups, families, reproducibility)
// ---------------------------------------------------------------------------

/** The result of a corpus integrity check. */
export interface CorpusIntegrity {
  readonly ok: boolean;
  readonly problems: readonly string[];
}

const VALID_TIERS: readonly RiskTier[] = ['T0', 'T1', 'T2', 'T3'];
const VALID_GRADER_KINDS: readonly FixtureGraderKind[] = ['deterministic', 're_derivation', 'model_judge'];

/**
 * Check the whole corpus: labels present on EVERY fixture, families valid,
 * near-duplicate groups consistent (never spanning groups, never spanning
 * failure modes), reference answers non-empty, failing behavior in the
 * reproducible four-field shape, and the 40+ bar enforced. Empty problems
 * mean the corpus is sound.
 */
export function corpusIntegrity(): CorpusIntegrity {
  const problems: string[] = [];
  const push = (caseId: string, problem: string): void => {
    problems.push(`${caseId}: ${problem}`);
  };

  const seenIds = new Set<string>();
  const bands = new Set<DifficultyBand>(DIFFICULTY_BANDS);
  const families = new Set<FixtureFamily>(FIXTURE_FAMILY_IDS);
  const modes = new Set<FixtureFailureMode>(FIXTURE_FAILURE_MODES);
  const boundaryNearByFamily = new Map<FixtureFamily, number>();
  const memberToGroup = new Map<string, string>();

  if (FIXTURES.length < 40) {
    problems.push(`corpus has ${FIXTURES.length} fixtures — the dev-suite bar is 40+`);
  }

  for (const fixture of FIXTURES) {
    const id = fixture.caseId;
    if (seenIds.has(id)) push(id, 'duplicate caseId');
    seenIds.add(id);
    if (!/^devfx-[a-z0-9-]+$/.test(id)) push(id, 'caseId must match devfx-<family-slug>-<n>');

    if (fixture.label !== 'SYNTHETIC') push(id, 'label must be SYNTHETIC (§0.7)');
    if (!fixture.sourceNotes.includes('SYNTHETIC')) push(id, 'sourceNotes must name the synthetic provenance');

    if (!families.has(fixture.family)) push(id, `unknown family ${fixture.family}`);
    if (!modes.has(fixture.failureMode)) push(id, `unknown failure mode ${fixture.failureMode}`);
    if (!bands.has(fixture.difficultyBand)) push(id, `unknown difficulty band ${fixture.difficultyBand}`);
    if (fixture.difficultyBand === 'boundary-near') {
      boundaryNearByFamily.set(fixture.family, (boundaryNearByFamily.get(fixture.family) ?? 0) + 1);
    }

    const input = fixture.input;
    if (input.type !== fixture.family) push(id, `input.type ${input.type} must equal family ${fixture.family}`);
    if (!input.input_ref.startsWith('fixture://')) push(id, 'input_ref must be a fixture:// reference');
    if (!VALID_TIERS.includes(input.risk_tier ?? 'T0')) push(id, 'risk_tier invalid');
    const budget = input.budget;
    if (budget !== undefined && (budget.max_cost ?? 0) <= 0) push(id, 'budget.max_cost must be positive');

    if (Object.keys(fixture.referenceAnswer).length === 0) push(id, 'referenceAnswer must be non-empty');
    for (const [key, value] of Object.entries(fixture.referenceAnswer)) {
      if (value === null || value === undefined || value === '') push(id, `referenceAnswer.${key} must be non-empty`);
    }

    const fb = fixture.failingBehavior;
    if (fb.trigger.trim() === '' || fb.observed.trim() === '' || fb.expected.trim() === '' || fb.repro.trim() === '') {
      push(id, 'failingBehavior must carry trigger/observed/expected/repro, all non-empty');
    }
    if (!fb.repro.includes(id)) push(id, 'failingBehavior.repro must be anchored on the caseId');

    if (!VALID_GRADER_KINDS.includes(fixture.expectedGraderKind)) push(id, 'expectedGraderKind invalid');
    if (fixture.rubricId.trim() === '') push(id, 'rubricId must be non-empty');
    if (fixture.rubric.length < 2) push(id, 'rubric must carry at least 2 lines');
    if (fixture.nearDuplicateGroup.trim() === '') push(id, 'nearDuplicateGroup must be non-empty');

    const existingGroup = memberToGroup.get(id);
    if (existingGroup !== undefined && existingGroup !== fixture.nearDuplicateGroup) {
      push(id, `case appears in two near-duplicate groups: ${existingGroup} and ${fixture.nearDuplicateGroup}`);
    }
    memberToGroup.set(id, fixture.nearDuplicateGroup);
  }

  // Group consistency: multi-member groups never span families or failure
  // modes (a near-duplicate is the same shape, twice).
  for (const group of nearDuplicateGroups()) {
    if (group.caseIds.length > 1) {
      const members = group.caseIds.map((id) => fixtureById(id)).filter((f): f is DevCaseFixture => f !== null);
      const familySet = new Set(members.map((m) => m.family));
      const modeSet = new Set(members.map((m) => m.failureMode));
      if (familySet.size > 1) problems.push(`group ${group.group} spans families`);
      if (modeSet.size > 1) problems.push(`group ${group.group} spans failure modes`);
    }
  }

  // Every family must own at least one boundary-near case (§9.5 material).
  for (const family of FIXTURE_FAMILY_IDS) {
    if ((boundaryNearByFamily.get(family) ?? 0) === 0) {
      problems.push(`family ${family} has no boundary-near fixture`);
    }
  }

  // Every declared failure mode must actually occur in the corpus.
  for (const mode of FIXTURE_FAILURE_MODES) {
    if (!FIXTURES.some((f) => f.failureMode === mode)) {
      problems.push(`declared failure mode ${mode} has no fixture`);
    }
  }

  return { ok: problems.length === 0, problems };
}

/** Assert corpus integrity; throws on the first problem batch (used by tests and boot). */
export function assertCorpusIntegrity(): void {
  const { ok, problems } = corpusIntegrity();
  if (!ok) {
    throw new Error(`dev-case fixture corpus integrity failed (${problems.length} problems):\n  - ${problems.join('\n  - ')}`);
  }
}
