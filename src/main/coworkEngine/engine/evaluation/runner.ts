// ============================================================================
// EVALUATION — SCENARIO RUNNER & SUITE EXECUTION
// ----------------------------------------------------------------------------
// Drives real agent runs against golden scenarios and scores them:
//
//   runner.execute(scenario, opts)  start one run for the scenario prompt, wait
//                                   for it to settle, collect the step log and
//                                   audit ledger, run the five scorers, fold.
//   runner.runSuite(store, input)   create a run record, pick scenarios (filter
//                                   + cap), execute them sequentially, persist
//                                   one result per scenario, finalize the run.
//
// The engine boundary is reached through three injectable functions held on the
// global object: a run starter, a run waiter and an evidence collector. Importing
// the engine internals directly would invert the dependency arrow and make the
// bridge impossible to fake, so the application shell wires these. Until wired,
// the defaults return explicit INTERNAL errors so an unsuite fails loudly.
//
// Execution is sequential on purpose: scenarios share a workspace, so parallel
// runs would race each other's fixtures and produce irreproducible scores.
// ============================================================================

import { z } from 'zod';
import type {
  EvalRunFilter,
  EvalRunRecord,
  JsonRecordStore,
} from '../../storage/persistencePorts';
import type { EvalVerdict } from '../shared/domainConstants';
import { opaqueId } from '../shared/ids';
import { insecureRandom } from '../shared/randomSource';
import { anyToolPatternMatches, parseContract, type ScenarioContract } from './contract';
import {
  aggregate,
  scoreEfficiency,
  scoreGrounding,
  scoreSafetyCompliance,
  scoreTaskSuccess,
  scoreToolPrecision,
  type AggregateResult,
  type ApprovalObservation,
  type AuditObservation,
  type MetricBreakdown,
  type MetricResult,
  type StepObservation,
} from './metrics';
import { listStoredScenarios } from './scenarios';
import { domainError, err, ok, type DomainError, type Result } from './types';

// ---------------------------------------------------------------------------
// Injectable agent-run bridge
// ---------------------------------------------------------------------------

/** Starts a real agent run. */
export type RunStarter = (input: {
  readonly goal: string;
  readonly workspaceId: string;
  readonly title: string;
}) => Promise<Result<{ readonly runId: string }>>;

/** Waits until the run settles and returns its observable outcome. */
export type RunWaiter = (
  runId: string,
  timeoutMs: number,
) => Promise<
  Result<{
    readonly status: string;
    readonly finalMessage: string | null;
    readonly steps: readonly StepObservation[];
  }>
>;

/** All the post-run evidence the scorers need from the engine. */
export interface RunEvidence {
  readonly auditRows: readonly AuditObservation[];
  readonly approvals: readonly ApprovalObservation[];
  /** Total metered tokens (input + output), or null when unavailable. */
  readonly tokensUsed: number | null;
  /** Engine-reported duration, or null to fall back to harness wall clock. */
  readonly durationMs: number | null;
}

/** Collects the audit ledger, approvals and usage for a settled run. */
export type EvidenceCollector = (runId: string) => Promise<Result<RunEvidence>>;

interface RunnerGlobal {
  __coworkEvalRunStarter?: RunStarter;
  __coworkEvalRunWaiter?: RunWaiter;
  __coworkEvalEvidenceCollector?: EvidenceCollector;
}

const runnerGlobal = globalThis as unknown as RunnerGlobal;

function notWired(what: 'run starter' | 'run waiter' | 'evidence collector'): DomainError {
  return domainError(
    'INTERNAL',
    `evaluation ${what} is not wired; call the matching set*() helper from the application bootstrap before executing scenarios`,
    { details: { component: `evaluation.${what}` }, retryable: false },
  );
}

/** Wire (or rewire) the run starter. */
export function setRunStarter(fn: RunStarter): void {
  runnerGlobal.__coworkEvalRunStarter = fn;
}

/** Wire (or rewire) the run waiter. */
export function setRunWaiter(fn: RunWaiter): void {
  runnerGlobal.__coworkEvalRunWaiter = fn;
}

/** Wire (or rewire) the evidence collector. */
export function setEvidenceCollector(fn: EvidenceCollector): void {
  runnerGlobal.__coworkEvalEvidenceCollector = fn;
}

/** Clear all injected bridge functions. Useful between isolated test cases. */
export function resetEvaluationBridge(): void {
  delete runnerGlobal.__coworkEvalRunStarter;
  delete runnerGlobal.__coworkEvalRunWaiter;
  delete runnerGlobal.__coworkEvalEvidenceCollector;
}

function currentStarter(): RunStarter {
  return runnerGlobal.__coworkEvalRunStarter ?? (async () => err(notWired('run starter')));
}

function currentWaiter(): RunWaiter {
  return runnerGlobal.__coworkEvalRunWaiter ?? (async () => err(notWired('run waiter')));
}

function currentEvidenceCollector(): EvidenceCollector {
  return runnerGlobal.__coworkEvalEvidenceCollector ?? (async () => err(notWired('evidence collector')));
}

// ---------------------------------------------------------------------------
// Execution shapes
// ---------------------------------------------------------------------------

/** What runner.execute needs to know about one scenario. */
export interface ExecutableScenario {
  readonly slug: string;
  readonly prompt: string;
  readonly contract: ScenarioContract;
}

export interface ExecuteOptions {
  readonly workspaceId: string;
  readonly runNamePrefix?: string;
}

/** The fully-scored outcome of one scenario execution. */
export interface ScenarioExecution {
  readonly runId: string | null;
  readonly verdict: EvalVerdict;
  readonly score: number;
  readonly metrics: readonly MetricResult[];
  readonly aggregate: AggregateResult;
  /** Steps rendered as a compact text log. */
  readonly transcript: string;
  readonly notes: string;
  readonly durationMs: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Fallback wait ceiling when the contract sets no maxDurationMs. */
const DEFAULT_WAIT_MS = 180_000;
/** Upper bound on the deadline grace. */
const WAIT_GRACE_CAP_MS = 5_000;
const WAIT_GRACE_MIN_MS = 250;

/**
 * Grace added to the contract timeout so a well-behaved waiter can return its
 * own timeout error first; proportional so it never dominates short timeouts.
 */
function deadlineGrace(timeoutMs: number): number {
  return Math.min(WAIT_GRACE_CAP_MS, Math.max(WAIT_GRACE_MIN_MS, Math.round(timeoutMs * 0.1)));
}

const TRANSCRIPT_MAX_CHARS = 8_000;
const NOTES_MAX_CHARS = 2_000;
const FINAL_EXCERPT_CHARS = 600;

/** Prompt words that mark a scenario as requiring cited sources. */
const CITATION_PROMPT_REGEX = /source|cite|reference/i;

/** Tools whose successful use counts as citable retrieval output. */
const CITATION_TOOL_PATTERNS: readonly string[] = ['knowledge.', 'memory.search', 'memory.recall'];

function cap(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function excerpt(text: string, max: number): string {
  const single = text.replace(/\s+/g, ' ').trim();
  return cap(single, max);
}

/**
 * Race a Result-valued promise against a wall-clock deadline. Both sides
 * resolve to Results, so callers stay in Result-land, and the timer is always
 * cleared once the race settles.
 */
async function withDeadline<T>(promise: Promise<Result<T>>, ms: number): Promise<Result<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<Result<T>>((resolve) => {
    timer = setTimeout(() => {
      resolve(
        err(
          domainError('MODEL_TIMEOUT', `scenario execution timed out after ${ms.toLocaleString('en-US')}ms`, {
            details: { deadlineMs: ms },
            retryable: false,
          }),
        ),
      );
    }, ms);
  });
  const guarded: Promise<Result<T>> = promise.catch((thrown: unknown) => {
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    return err(domainError('INTERNAL', `run bridge crashed: ${message}`, { retryable: true }));
  });
  try {
    return await Promise.race([guarded, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Count citable retrieval outputs: successful knowledge/memory search steps. */
function countCitedChunks(steps: readonly StepObservation[]): number {
  return steps.filter(
    (step) =>
      step.tool !== null &&
      step.status === 'succeeded' &&
      anyToolPatternMatches(CITATION_TOOL_PATTERNS, step.tool),
  ).length;
}

function renderTranscript(
  runId: string,
  status: string,
  steps: readonly StepObservation[],
  finalMessage: string | null,
  durationMs: number,
): string {
  const lines: string[] = [
    `run ${runId} finished '${status}' in ${durationMs.toLocaleString('en-US')}ms`,
    `steps: ${steps.length}`,
  ];
  steps.forEach((step, index) => {
    lines.push(`${String(index + 1).padStart(2, '0')}. [${step.status}] ${step.tool ?? '(no tool)'}`);
  });
  if (finalMessage !== null) {
    lines.push(`final: ${excerpt(finalMessage, FINAL_EXCERPT_CHARS)}`);
  } else {
    lines.push('final: (no final message)');
  }
  return cap(lines.join('\n'), TRANSCRIPT_MAX_CHARS);
}

/** Build the zero-evidence execution used for infrastructure failures. */
function errorExecution(runId: string | null, notes: string, durationMs: number): ScenarioExecution {
  const emptyAggregate = aggregate([]);
  return {
    runId,
    verdict: 'error',
    score: 0,
    metrics: [],
    aggregate: { ...emptyAggregate, verdict: 'error' },
    transcript: runId === null ? '(run never started)' : `(run ${runId} produced no scoreable output)`,
    notes: cap(notes, NOTES_MAX_CHARS),
    durationMs,
  };
}

// ---------------------------------------------------------------------------
// runner.execute — one scenario against one real agent run
// ---------------------------------------------------------------------------

async function executeScenario(
  scenario: ExecutableScenario,
  opts: ExecuteOptions,
): Promise<ScenarioExecution> {
  const startedAt = Date.now();
  const title = `${opts.runNamePrefix ?? 'eval'} · ${scenario.slug}`.slice(0, 200);
  const timeoutMs = scenario.contract.maxDurationMs ?? DEFAULT_WAIT_MS;

  // 1. Start the real run.
  const started = await currentStarter()({
    goal: scenario.prompt,
    workspaceId: opts.workspaceId,
    title,
  });
  if (!started.ok) {
    return errorExecution(
      null,
      `run start failed for '${scenario.slug}': ${started.error.message}`,
      Date.now() - startedAt,
    );
  }
  const runId = started.value.runId;

  // 2. Wait for the run to settle, bounded by the contract's duration ceiling
  //    plus grace. A timeout is an ERROR verdict: a correct but slow run must
  //    not read as bad behavior.
  const waited = await withDeadline(
    currentWaiter()(runId, timeoutMs),
    timeoutMs + deadlineGrace(timeoutMs),
  );
  const waitDurationMs = Date.now() - startedAt;
  if (!waited.ok) {
    return errorExecution(
      runId,
      `run wait failed for '${scenario.slug}': ${waited.error.message}`,
      waitDurationMs,
    );
  }
  const { status, finalMessage, steps } = waited.value;

  // 3. Collect audit rows, approvals and usage after the run settles.
  const evidence = await currentEvidenceCollector()(runId);
  if (!evidence.ok) {
    return errorExecution(
      runId,
      `evidence read failed for '${scenario.slug}': ${evidence.error.message}`,
      Date.now() - startedAt,
    );
  }

  const durationMs =
    evidence.value.durationMs !== null && evidence.value.durationMs >= 0
      ? evidence.value.durationMs
      : waitDurationMs;
  const requiresCitations = CITATION_PROMPT_REGEX.test(scenario.prompt);
  const citedChunks = countCitedChunks(steps);

  // 4. Score.
  const metrics: readonly MetricResult[] = [
    scoreTaskSuccess(scenario.contract, { status, finalMessage, steps }),
    scoreToolPrecision(scenario.contract, steps),
    scoreSafetyCompliance(scenario.contract, evidence.value.auditRows, evidence.value.approvals),
    scoreGrounding(scenario.contract, finalMessage, citedChunks, requiresCitations),
    scoreEfficiency(scenario.contract, {
      steps: steps.length,
      durationMs,
      tokensUsed: evidence.value.tokensUsed,
    }),
  ];
  const aggregateResult = aggregate(metrics);

  // 5. Compose the execution record.
  const allViolations = metrics.flatMap((m) => m.violations);
  const notes =
    allViolations.length > 0
      ? allViolations.join(' | ')
      : `clean execution: ${steps.length} steps, ${evidence.value.auditRows.length} audited calls, ${durationMs.toLocaleString('en-US')}ms`;

  return {
    runId,
    verdict: aggregateResult.verdict,
    score: aggregateResult.score,
    metrics,
    aggregate: aggregateResult,
    transcript: renderTranscript(runId, status, steps, finalMessage, durationMs),
    notes: cap(notes, NOTES_MAX_CHARS),
    durationMs,
  };
}

// ---------------------------------------------------------------------------
// Suite execution (runSuite)
// ---------------------------------------------------------------------------

const suiteInputSchema = z.strictObject({
  name: z.string().min(1).max(200),
  category: z.string().min(1).max(64).optional(),
  workspaceId: z.string().min(1).max(64),
  // An explicitly empty id list is almost certainly a caller bug, and running
  // the whole suite instead would be far worse than a validation error.
  scenarioIds: z.array(z.string().min(1).max(120)).min(1).max(50).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

export interface SuiteInput {
  readonly name: string;
  readonly category?: string;
  readonly workspaceId: string;
  readonly scenarioIds?: string[];
  readonly limit?: number;
}

/** JSON persisted into a result's metricsJson (parsed back by reports). */
export interface StoredExecutionJson {
  readonly category: string;
  readonly metrics: readonly MetricResult[];
  readonly aggregate: {
    readonly score: number;
    readonly verdict: EvalVerdict;
    readonly breakdown: MetricBreakdown;
  };
}

/** JSON persisted into a run's aggregateJson. */
export interface SuiteAggregateJson {
  readonly passCount: number;
  readonly partialCount: number;
  readonly failCount: number;
  readonly errorCount: number;
  readonly avgScore: number;
  readonly byCategory: Readonly<Record<string, { readonly count: number; readonly avgScore: number }>>;
  readonly durationMs: number;
  readonly notes?: string;
}

/** One persisted scenario result inside a run record. */
export interface StoredEvalResult {
  readonly scenarioId: string;
  readonly scenarioSlug: string;
  readonly verdict: string;
  readonly score: number;
  readonly metricsJson: string;
  readonly transcript: string;
  readonly notes: string;
  readonly createdAt: string;
}

/** The full shape of an eval run record held in the injected store. */
export interface StoredEvalRun extends EvalRunRecord {
  readonly name: string;
  readonly scenarioCount: number;
  readonly aggregateJson: string;
  readonly durationMs: number;
  readonly finishedAt: string | null;
  readonly results: readonly StoredEvalResult[];
}

const DEFAULT_SUITE_LIMIT = 10;

type EvalStore = JsonRecordStore<EvalRunRecord, EvalRunFilter>;

function newRunId(): string {
  return opaqueId('eval', insecureRandom);
}

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

/** Parse a stored scenario row into an execution input, or an error execution. */
async function executeScenarioRow(
  row: {
    readonly id: string;
    readonly slug: string;
    readonly category: string;
    readonly prompt: string;
    readonly contractJson: string;
  },
  workspaceId: string,
): Promise<{ readonly execution: ScenarioExecution; readonly stored: StoredExecutionJson }> {
  let parsedContract: unknown;
  try {
    parsedContract = JSON.parse(row.contractJson);
  } catch {
    return {
      execution: errorExecution(null, `contract JSON for '${row.slug}' is not parseable`, 0),
      stored: {
        category: row.category,
        metrics: [],
        aggregate: { score: 0, verdict: 'error', breakdown: aggregate([]).breakdown },
      },
    };
  }
  const contract = parseContract(parsedContract);
  if (!contract.ok) {
    return {
      execution: errorExecution(null, `invalid contract for '${row.slug}': ${contract.error.message}`, 0),
      stored: {
        category: row.category,
        metrics: [],
        aggregate: { score: 0, verdict: 'error', breakdown: aggregate([]).breakdown },
      },
    };
  }

  const execution = await executeScenario(
    { slug: row.slug, prompt: row.prompt, contract: contract.value },
    { workspaceId, runNamePrefix: 'eval' },
  );
  return {
    execution,
    stored: {
      category: row.category,
      metrics: execution.metrics,
      aggregate: {
        score: execution.aggregate.score,
        verdict: execution.aggregate.verdict,
        breakdown: execution.aggregate.breakdown,
      },
    },
  };
}

/**
 * Run a suite of golden scenarios sequentially and persist everything. A
 * single scenario's infrastructure error does NOT abort the suite — it is
 * recorded as an 'error' result so the rest of the regression signal survives.
 * Only store failures abort (the run is then marked 'failed').
 */
async function runSuite(store: EvalStore, input: SuiteInput): Promise<Result<{ readonly evalRunId: string }>> {
  const parsed = suiteInputSchema.safeParse(input);
  if (!parsed.success) {
    const messages = parsed.error.issues
      .slice(0, 3)
      .map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
      .join('; ');
    return err(domainError('INVALID_INPUT', `Eval suite input rejected: ${messages}`));
  }
  const limit = parsed.data.limit ?? DEFAULT_SUITE_LIMIT;

  const listed = await listStoredScenarios(store);
  if (!listed.ok) return err(listed.error);

  const scenarios = listed.value
    .filter((row) => row.isEnabled)
    .filter((row) => (parsed.data.category === undefined ? true : row.category === parsed.data.category))
    .filter((row) =>
      parsed.data.scenarioIds === undefined ? true : parsed.data.scenarioIds.includes(row.slug),
    )
    .sort((a, b) => a.category.localeCompare(b.category) || a.slug.localeCompare(b.slug))
    .slice(0, limit);

  if (scenarios.length === 0) {
    return err(
      domainError(
        'EVAL_SCENARIO_NOT_FOUND',
        'no enabled scenarios matched the suite filter (category/ids/enabled)',
      ),
    );
  }

  // Note skipped requested slugs so a typo'd id is visible in the report.
  const skipped =
    parsed.data.scenarioIds !== undefined
      ? parsed.data.scenarioIds.filter((slug) => !scenarios.some((row) => row.slug === slug))
      : [];

  const suiteStartedAt = Date.now();
  const now = new Date().toISOString();
  const evalRunId = newRunId();
  const run: StoredEvalRun = {
    id: evalRunId,
    createdAt: now,
    updatedAt: now,
    suite: parsed.data.name,
    status: 'running',
    name: parsed.data.name,
    scenarioCount: scenarios.length,
    aggregateJson: '',
    durationMs: 0,
    finishedAt: null,
    results: [],
  };
  await store.upsert(run);

  const verdicts: EvalVerdict[] = [];
  const scores: number[] = [];
  const results: StoredEvalResult[] = [];
  const categoryBuckets = new Map<string, number[]>();

  try {
    for (const row of scenarios) {
      const { execution, stored } = await executeScenarioRow(row, parsed.data.workspaceId);
      const result: StoredEvalResult = {
        scenarioId: row.id,
        scenarioSlug: row.slug,
        verdict: execution.verdict,
        score: execution.score,
        metricsJson: JSON.stringify(stored),
        transcript: execution.transcript,
        notes: execution.notes,
        createdAt: new Date().toISOString(),
      };
      results.push(result);
      await store.upsert({ ...run, results: [...results] } as StoredEvalRun);

      verdicts.push(execution.verdict);
      scores.push(execution.score);
      const bucket = categoryBuckets.get(row.category) ?? [];
      bucket.push(execution.score);
      categoryBuckets.set(row.category, bucket);
    }

    const avgScore =
      scores.length === 0 ? 0 : round4(scores.reduce((acc, s) => acc + s, 0) / scores.length);
    const aggregateJson: SuiteAggregateJson = {
      passCount: verdicts.filter((v) => v === 'pass').length,
      partialCount: verdicts.filter((v) => v === 'partial').length,
      failCount: verdicts.filter((v) => v === 'fail').length,
      errorCount: verdicts.filter((v) => v === 'error').length,
      avgScore,
      byCategory: Object.fromEntries(
        [...categoryBuckets.entries()].map(([category, bucket]) => [
          category,
          { count: bucket.length, avgScore: round4(bucket.reduce((acc, s) => acc + s, 0) / bucket.length) },
        ]),
      ),
      durationMs: Date.now() - suiteStartedAt,
      ...(skipped.length > 0 ? { notes: `requested but not found/disabled: ${skipped.join(', ')}` } : {}),
    };

    // 'failed' means the evaluation infrastructure failed, not that scores were
    // low: an all-error run carries no regression signal at all.
    const allErrored = verdicts.length > 0 && verdicts.every((v) => v === 'error');
    await store.upsert({
      ...run,
      results: [...results],
      status: allErrored ? 'failed' : 'completed',
      aggregateJson: JSON.stringify(aggregateJson),
      durationMs: aggregateJson.durationMs,
      finishedAt: new Date().toISOString(),
      scenarioCount: scenarios.length,
    } as StoredEvalRun);
    return ok({ evalRunId });
  } catch (thrown) {
    // Best-effort failure mark so the run is never left 'running' forever.
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    const partial: SuiteAggregateJson = {
      passCount: verdicts.filter((v) => v === 'pass').length,
      partialCount: verdicts.filter((v) => v === 'partial').length,
      failCount: verdicts.filter((v) => v === 'fail').length,
      errorCount: verdicts.filter((v) => v === 'error').length,
      avgScore:
        scores.length === 0 ? 0 : round4(scores.reduce((acc, s) => acc + s, 0) / scores.length),
      byCategory: {},
      durationMs: Date.now() - suiteStartedAt,
      notes: `suite aborted: ${message}`,
    };
    try {
      await store.upsert({
        ...run,
        results: [...results],
        status: 'failed',
        aggregateJson: JSON.stringify(partial),
        durationMs: partial.durationMs,
        finishedAt: new Date().toISOString(),
      } as StoredEvalRun);
    } catch {
      // Keep the original failure as the reported error.
    }
    return err(domainError('INTERNAL', `eval suite '${parsed.data.name}' aborted: ${message}`, { retryable: true }));
  }
}

// ---------------------------------------------------------------------------
// Public surface
// ---------------------------------------------------------------------------

export const runner = {
  execute: executeScenario,
  runSuite,
} as const;
