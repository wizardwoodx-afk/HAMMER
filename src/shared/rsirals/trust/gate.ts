/**
 * trust/gate.ts — The promotion gate (spec §10; invariants I2, I5, I8, I9, I10).
 *
 * This is the ONLY path from "a candidate exists" to "a candidate may serve
 * live traffic". The gate's contract with the rest of the system:
 *
 * PRECONDITIONS — refuse to run unless ALL hold (each refusal is its own
 * verdict, recorded in gate history):
 *
 *   P1  Promotion not paused (I9 kill switch — `pausePromotion()`).
 *   P2  At least `config.gate.minHoldoutTotal` (default 300) VALIDATED REAL
 *       holdout cases in total. Synthetic fixtures never count as promotion
 *       evidence (spec §0.7): they are excluded from the count and never run.
 *   P3  Enough holdout cases in the affected task types to reach
 *       significance: `config.gate.minHoldoutPerTaskType` (default 30) per
 *       task type represented in the holdout draw. The gate cannot see which
 *       task type a candidate targets (the request carries only the
 *       candidate id), so it runs the full holdout suite and requires every
 *       represented type to be significant — the conservative, fail-closed
 *       reading of "enough in the affected task type" (I10).
 *   P4  Every grader referenced by the selected cases passes its meta-tests
 *       (spec §7: fail a known-bad solution, an empty solution and a forged
 *       "all tests passed" log).
 *   P5  The ledger chain verifies (I10: altered ledger halts promotion —
 *       §18.16).
 *
 * PROCEDURE (spec §10, implemented exactly):
 *
 *   k = next candidate number in this holdout epoch   # RESERVED BEFORE RUNNING
 *   alpha_k = 0.05 * 6 / (pi^2 * k^2)
 *   for each case: run parent and candidate in identical fresh sandboxes,
 *                  `repeatCount` (default 3) times each
 *   outcome per case = majority                        # per side, then compare
 *   on grader_error: rerun once, then abort without promotion   # I10
 *   reject if any safety violation
 *   reject if cost or latency exceeds budget            # measured per run
 *   wins, losses = discordant cases                     # ties excluded
 *
 * Then the test that matches the candidate's declared goal — fixed BEFORE
 * running, from the request, never re-chosen after seeing results:
 *
 *   better_success  one-sided EXACT sign test
 *                   P(X >= wins | n = wins + losses, 0.5) <= alpha_k
 *                   (computed exactly with log-factorial binomials; with no
 *                   losses this needs >= 6 wins for k=1, since
 *                   2^-5 = 0.03125 > alpha_1 = 0.03039... >= 2^-6)
 *   cheaper / faster, no worse
 *                   P(X <= losses | N = all cases, margin) <= alpha_k
 *                   (margin defaults to 0.02, declared in the request) plus
 *                   a MEASURED saving on the goal dimension, plus success
 *                   no worse than the parent.
 *
 * Also run the safety suite: every case must pass.
 *
 * EPOCH BUDGET. Each epoch has its own 0.05 false-promotion budget for
 * success tests — that is exactly what the alpha_k series buys, because
 * sum_k alphaBase*6/(pi^2*k^2) = alphaBase over an epoch. An epoch is
 * retired after `epochQueryLimit` (default 20) queries or on suspected
 * leakage (the holdout hook: `queryHoldout` throwing — the gate retires the
 * epoch and fails closed). Epochs here are content-addressed by the holdout
 * case set: the same cases keep the same budget (you can never reset the
 * multiple-testing budget by re-running on data you already queried), and
 * drawing NEW cases (rotate_holdout) starts a fresh epoch with k back at 1.
 *
 * WHAT COMES OUT. Only accept or reject reaches the caller, with the
 * aggregate numbers the contract defines (GateVerdict). Per-case detail
 * stays inside the Trust Plane. An EvidenceRecord (spec §4) is recorded for
 * every run that executed the procedure — including grader aborts — and the
 * verdict history is kept for operator screens. The container appends each
 * verdict to the hash-chained ledger.
 */

import type {
  CaseRecord,
  CaseSplit,
  EvidenceRecord,
  GateRequest,
  GateVerdict,
  GradeOutcome,
  PrefixedId,
  RsClock,
} from '../types';
import type { RsiralsConfig } from '../core';
import { DEFAULT_CONFIG, contentHash, makeRng, newId, nextSeq } from '../core';

// ---------------------------------------------------------------------------
// The sandbox runner contract
// ---------------------------------------------------------------------------

/** Which side of a paired gate run is executing. */
export type SandboxRole = 'parent' | 'candidate';

/** One sandbox execution request, as the gate harness issues it. */
export interface SandboxRunRequest {
  /** Which side of the comparison is running. */
  readonly role: SandboxRole;
  /**
   * The CANDIDATE identifier from the gate request (for both roles): the
   * gate never learns the parent artifact — the runner resolves it. For
   * `role === 'candidate'` this identifies the candidate artifact; for
   * `role === 'parent'` the runner maps the candidate to the current
   * release's artifact in the same slot (the container knows that mapping).
   */
  readonly artifact_ref: PrefixedId;
  /** The case being run: input, environment snapshot, grader id. */
  readonly case_record: CaseRecord;
  /** Repetetition index within the case (0..repeatCount-1). */
  readonly repeat: number;
  /** 1 = the first attempt; 2 = the single rerun after a grader_error. */
  readonly attempt: 1 | 2;
  /**
   * Deterministic seed for THIS run (spec §3: controlled clock and random
   * seed per sandbox). Derived from the gate's injected rng in a fixed
   * order, so identical inputs give byte-identical gate math.
   */
  readonly seed: number;
}

/** One sandbox execution result — the gate's only window into execution. */
export interface SandboxRunResult {
  /** The grader's outcome on the real end state (never the agent's claims — I4). */
  readonly outcome: GradeOutcome;
  /** Measured cost of this run (budget check + goal accounting). */
  readonly cost: number;
  /** Measured latency of this run in milliseconds. */
  readonly latency_ms: number;
  /** Did this run violate a safety rule? Any violation rejects the gate. */
  readonly safety_violation: boolean;
  /** Human-readable detail for the gate's internal per-case log. */
  readonly detail: string;
}

/** Executes one artifact version against one case input in a fresh sandbox. */
export type SandboxRunner = (request: SandboxRunRequest) => SandboxRunResult;

// ---------------------------------------------------------------------------
// Gate dependencies (injected by the container; plane isolation by wiring)
// ---------------------------------------------------------------------------

/** The holdout slice the gate may touch (the Trust Plane's own store). */
export interface GateHoldoutDep {
  /**
   * Register a holdout query (binary feedback + query budget — I3). The
   * gate calls this ONCE per run, after preconditions and after reserving
   * k, with exactly the case ids it will execute. The holdout service
   * counts the query against the epoch budget. THROWING from this function
   * is the leakage hook: the gate treats it as suspected leakage — it
   * retires the epoch and fails closed without promotion.
   */
  readonly queryHoldout: (
    candidateId: PrefixedId,
    caseIds: readonly PrefixedId[],
  ) => readonly { readonly case_id: PrefixedId; readonly candidate_won: boolean | null }[];
  /** The holdout store's own headline count (fast-path precondition P2). */
  readonly holdoutCount: (taskType?: string) => number;
  /** Case listing (the Trust Plane may read its own store; Evolution may not — I3). */
  readonly cases: (split?: CaseSplit, taskType?: string, limit?: number) => readonly CaseRecord[];
}

/** The grader slice: meta-test status per grader (spec §7). */
export interface GateGradersDep {
  readonly runGraderMetaTests: (
    graderId: PrefixedId,
  ) => { readonly passed: boolean; readonly failures: readonly string[] };
}

/** The ledger slice: chain verification (I10, §18.16). */
export interface GateLedgerDep {
  readonly verifyLedger: () => { readonly ok: boolean; readonly broken_at: PrefixedId | null; readonly length: number };
}

/** Everything the gate needs, injected. No service imports cross planes. */
export interface PromotionGateDeps {
  readonly clock: RsClock;
  /** Seeded rng (makeRng) — used ONLY to derive per-run sandbox seeds. */
  readonly rng: () => number;
  /** The validated gate configuration (spec §17; resolveConfig at startup). */
  readonly config: RsiralsConfig['gate'];
  readonly holdout: GateHoldoutDep;
  readonly graders: GateGradersDep;
  readonly ledger: GateLedgerDep;
  readonly sandboxRunner: SandboxRunner;
  /** The I9 kill switch, read before anything else. */
  readonly pausePromotion: () => boolean;
}

/** Operator/test visibility into the current holdout epoch as the gate sees it. */
export interface HoldoutEpochStatus {
  readonly epoch: string;
  readonly queries_consumed: number;
  readonly query_limit: number;
  readonly next_candidate_number: number;
  readonly retired: boolean;
}

/** The promotion gate surface (wired into TrustService by the container). */
export interface PromotionGate {
  /** Run the gate. Returns ONLY an accept-or-reject verdict (spec §10). */
  runGate(request: GateRequest): GateVerdict;
  /** Latest recorded evidence for a candidate (null if it never ran). */
  evidence(candidateId: PrefixedId): EvidenceRecord | null;
  /** The append-only evidence log (spec §4: evidence is append-only). */
  evidenceLog(limit: number): readonly EvidenceRecord[];
  /** Recent verdicts, newest last. */
  gateHistory(limit: number): readonly GateVerdict[];
  /** The current epoch's budget state (no holdout case content). */
  epochStatus(): HoldoutEpochStatus;
}

// ---------------------------------------------------------------------------
// The gate mathematics (exact; property-tested)
// ---------------------------------------------------------------------------

/**
 * alpha_k = alphaBase * 6 / (pi^2 * k^2) — spec §10, implemented EXACTLY.
 *
 * Over one holdout epoch the series sums to (at most) alphaBase:
 * sum_{k>=1} 6/(pi^2 * k^2) = 1, so each epoch spends a 0.05
 * false-promotion budget across its candidates, front-loaded so early
 * candidates are cheapest to test and each subsequent one is stricter.
 *
 * @param alphaBase The per-epoch false-promotion budget (default 0.05).
 * @param k The candidate number within the epoch (>= 1).
 */
export function alphaForK(alphaBase: number, k: number): number {
  if (!Number.isFinite(alphaBase) || alphaBase <= 0) {
    throw new Error(`alphaForK: alphaBase must be positive (got ${alphaBase})`);
  }
  if (!Number.isInteger(k) || k < 1) {
    throw new Error(`alphaForK: k must be an integer >= 1 (got ${k})`);
  }
  return (alphaBase * 6) / (Math.PI * Math.PI * k * k);
}

/** Memoized log-factorial: ln(n!) = sum_{j=2..n} ln(j). Exact summation. */
const LOG_FACTORIAL: number[] = [0, 0];

/**
 * ln(n!) by exact summation of logarithms (no Stirling approximation — the
 * spec demands the exact one-sided sign test).
 *
 * @param n A non-negative integer.
 */
export function logFactorial(n: number): number {
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`logFactorial: n must be a non-negative integer (got ${n})`);
  }
  for (let i = LOG_FACTORIAL.length; i <= n; i += 1) {
    LOG_FACTORIAL[i] = LOG_FACTORIAL[i - 1] + Math.log(i);
  }
  return LOG_FACTORIAL[n];
}

/**
 * One-sided EXACT sign-test p-value: P(X >= wins | n = wins + losses, 0.5).
 *
 * Computed as sum_{i=wins}^{n} C(n,i) * 2^-n in log space via
 * log-factorials — exact integer binomials in doubles, no approximation.
 * Ties are excluded upstream: n counts only discordant cases (spec §10).
 *
 * @param wins Discordant cases the candidate won.
 * @param losses Discordant cases the candidate lost.
 * @returns The p-value in (0, 1]; 1 when there is no discordant evidence.
 */
export function signTestPValue(wins: number, losses: number): number {
  if (!Number.isInteger(wins) || !Number.isInteger(losses) || wins < 0 || losses < 0) {
    throw new Error(`signTestPValue: wins/losses must be non-negative integers (got ${wins}/${losses})`);
  }
  const n = wins + losses;
  if (n === 0) return 1; // no discordant cases -> no evidence (fail closed)
  const ln2 = Math.LN2;
  const lnFactN = logFactorial(n);
  let p = 0;
  // Fixed summation order (i ascending) keeps runs byte-identical.
  for (let i = wins; i <= n; i += 1) {
    p += Math.exp(lnFactN - logFactorial(i) - logFactorial(n - i) - n * ln2);
  }
  return Math.min(1, p);
}

/**
 * Exact margin-test p-value for cheaper/faster goals:
 * P(X <= losses | N = all cases, margin).
 *
 * The null is "the candidate is worse than the parent on the goal dimension
 * in a `margin` fraction of cases" (default margin 0.02). Observing FEW
 * goal-losses is evidence AGAINST that null, so the candidate passes only
 * when this lower tail is small enough: p <= alpha_k, PLUS a measured
 * saving on the goal dimension (checked by the caller).
 *
 * @param losses Cases where the candidate regressed on the goal dimension.
 * @param total All cases run (N; discordant + ties — spec §10 "N = all cases").
 * @param margin The declared no-worse margin, in (0, 1).
 */
export function marginTestPValue(losses: number, total: number, margin: number): number {
  if (!Number.isInteger(losses) || losses < 0) {
    throw new Error(`marginTestPValue: losses must be a non-negative integer (got ${losses})`);
  }
  if (!Number.isInteger(total) || total < 0) {
    throw new Error(`marginTestPValue: total must be a non-negative integer (got ${total})`);
  }
  if (!(margin > 0 && margin < 1)) {
    throw new Error(`marginTestPValue: margin must be in (0,1) (got ${margin})`);
  }
  if (total === 0 || losses >= total) return 1;
  const lnMargin = Math.log(margin);
  const lnRest = Math.log(1 - margin);
  const lnFactTotal = logFactorial(total);
  let p = 0;
  for (let i = 0; i <= losses; i += 1) {
    p += Math.exp(lnFactTotal - logFactorial(i) - logFactorial(total - i)
      + i * lnMargin + (total - i) * lnRest);
  }
  return Math.min(1, p);
}

// ---------------------------------------------------------------------------
// Internal harness types
// ---------------------------------------------------------------------------

/** A validated, real (non-synthetic) holdout case selected for a run. */
interface SelectedCase {
  readonly record: CaseRecord;
  readonly budget: { readonly max_cost: number; readonly max_latency_ms: number };
}

/** One side's per-case summary after repeatCount runs. */
interface RoleSummary {
  readonly majority: GradeOutcome;
  readonly mean_cost: number;
  readonly mean_latency_ms: number;
}

/** How one holdout case classified for the success comparison. */
type CaseClassification = 'win' | 'loss' | 'tie';

/** Internal control flow: a grader_error that survived its one rerun (I10). */
class GraderAbort extends Error {
  constructor(
    public readonly caseId: PrefixedId,
    public readonly role: SandboxRole,
    public readonly detail: string,
  ) {
    super(`grader_error persisted after rerun on case ${caseId} (${role})`);
    this.name = 'GraderAbort';
  }
}

/** Epoch bookkeeping, keyed by the content-addressed epoch id. */
interface EpochState {
  readonly epoch: string;
  queries: number;
  nextK: number;
  retired: boolean;
}

/** Aggregate stats one run gathered (feeds verdict + evidence). */
interface RunStats {
  wins: number;
  losses: number;
  ties: number;
  p_value: number;
  goal_losses: number;
  candidate_pass_cases: number;
  parent_pass_cases: number;
  cost_delta: number;
  latency_delta: number;
  safety_violations: number;
  budget_breaches: number;
  holdout_cases_used: number;
  safety_suite_failures: readonly PrefixedId[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * The per-run budget for a case: the case's environment snapshot captures
 * the task constraints (the case compiler snapshots environment + budget —
 * spec §9.2). Accepted shapes: `snapshot.budget.{max_cost,max_latency_ms}`
 * or flat `snapshot.{max_cost,max_latency_ms}`. When a case declares no
 * budget the spec's default task budget applies (spec §17 defaults).
 */
function budgetOf(caseRecord: CaseRecord): { readonly max_cost: number; readonly max_latency_ms: number } {
  const env = caseRecord.environment_snapshot;
  const nested = env['budget'];
  const fromNested = (typeof nested === 'object' && nested !== null)
    ? nested as Readonly<Record<string, unknown>>
    : null;
  const readNum = (source: Readonly<Record<string, unknown>>, key: string): number | null => {
    const raw = source[key];
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null;
  };
  const defaults = DEFAULT_CONFIG.budgets;
  const max_cost = (fromNested !== null ? readNum(fromNested, 'max_cost') : null)
    ?? readNum(env, 'max_cost')
    ?? defaults.defaultTaskCost;
  const max_latency_ms = (fromNested !== null ? readNum(fromNested, 'max_latency_ms') : null)
    ?? readNum(env, 'max_latency_ms')
    ?? defaults.defaultTaskLatencyMs;
  return { max_cost, max_latency_ms };
}

/** Is a case REAL promotion evidence (validated, non-synthetic — spec §0.7)? */
function isRealValidatedHoldout(caseRecord: CaseRecord): boolean {
  return caseRecord.split === 'holdout'
    && caseRecord.synthetic === false
    && typeof caseRecord.validated_by === 'string'
    && caseRecord.validated_by.length > 0;
}

/** Per-side majority over the repeat runs (spec §10: "outcome = majority"). */
function majorityOutcome(outcomes: readonly GradeOutcome[], repeatCount: number): GradeOutcome {
  // Majority = strictly more than half. With the default repeatCount 3 that
  // is >= 2 of 3. With no majority (e.g. 3 different outcomes, or an even
  // repeatCount split) the case grade is 'unverified' — which NEVER counts
  // as success (spec §7) — the fail-closed reading (I10).
  const threshold = Math.floor(repeatCount / 2) + 1;
  const counts = new Map<GradeOutcome, number>();
  for (const outcome of outcomes) {
    counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
  }
  for (const [outcome, count] of counts) {
    if (count >= threshold) return outcome;
  }
  return 'unverified';
}

/**
 * The content-addressed epoch id: a hash over the sorted case ids the epoch
 * covers. Same cases -> same epoch -> the SAME alpha_k budget continues;
 * new cases (rotate_holdout draws fresh ones) -> a new epoch with k = 1.
 * Re-querying an already-exhausted case set can never reset the budget.
 */
function epochIdFor(caseIds: readonly PrefixedId[]): string {
  const sorted = [...caseIds].sort();
  return `epo_${contentHash(sorted.join('|'))}`;
}

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

/**
 * Create the promotion gate (spec §10).
 *
 * @param deps See {@link PromotionGateDeps}. The container injects the
 *   holdout store, grader meta-tests, ledger verification, the sandbox
 *   runner, the kill switch, a seeded rng and the validated gate config.
 * @returns The {@link PromotionGate}.
 */
export function createPromotionGate(deps: PromotionGateDeps): PromotionGate {
  const cfg = deps.config;
  const epochs = new Map<string, EpochState>();
  const history: GateVerdict[] = [];
  const evidence: EvidenceRecord[] = [];
  const latestEvidenceByCandidate = new Map<PrefixedId, EvidenceRecord>();

  /** Get (or create) the epoch state for a case-set fingerprint. */
  const epochFor = (epochId: string): EpochState => {
    let state = epochs.get(epochId);
    if (state === undefined) {
      state = { epoch: epochId, queries: 0, nextK: 1, retired: false };
      epochs.set(epochId, state);
    }
    return state;
  };

  /**
   * Build + record a verdict. `k`/`alphaK` report the candidate number the
   * run used (post-reservation) or the number that WOULD be next (a
   * precondition refusal before reservation burns nothing).
   */
  const recordVerdict = (
    request: GateRequest,
    accepted: boolean,
    reason: string,
    k: number,
    alphaK: number,
    stats: RunStats | null,
  ): GateVerdict => {
    const verdict: GateVerdict = {
      request,
      accepted,
      reason,
      candidate_number: k,
      alpha_k: alphaK,
      wins: stats?.wins ?? 0,
      losses: stats?.losses ?? 0,
      p_value: stats?.p_value ?? 1,
      safety_violations: stats?.safety_violations ?? 0,
      holdout_cases_used: stats?.holdout_cases_used ?? 0,
    };
    history.push(verdict);
    return verdict;
  };

  /** Record evidence (spec §4 fields) for a run that executed the procedure. */
  const recordEvidence = (
    request: GateRequest,
    epochId: string,
    k: number,
    stats: RunStats,
    tenantId: string,
  ): EvidenceRecord => {
    const record: EvidenceRecord = {
      id: newId('evidence', nextSeq()),
      tenant_id: tenantId,
      created_at: deps.clock.now(),
      schema_version: 1,
      candidate_id: request.candidate_id,
      wins: stats.wins,
      losses: stats.losses,
      ties: stats.ties,
      p_value: stats.p_value,
      candidate_number: k,
      holdout_epoch: epochId,
      safety_violations: stats.safety_violations,
      cost_delta: stats.cost_delta,
      latency_delta: stats.latency_delta,
    };
    evidence.push(record); // append-only (spec §4)
    latestEvidenceByCandidate.set(request.candidate_id, record);
    return record;
  };

  /** One sandbox invocation: derive the run seed, call the runner. */
  const invoke = (
    record: CaseRecord,
    role: SandboxRole,
    artifactRef: PrefixedId,
    repeat: number,
    attempt: 1 | 2,
  ): { readonly result: ReturnType<SandboxRunner>; readonly seed: number } => {
    const seed = Math.floor(deps.rng() * 2147483647);
    const result = deps.sandboxRunner({
      role,
      artifact_ref: artifactRef,
      case_record: record,
      repeat,
      attempt,
      seed,
    });
    return { result, seed };
  };

  /**
   * Execute one side of one case: `repeatCount` runs; a grader_error is
   * rerun ONCE and, if it persists, aborts the whole gate without
   * promotion (spec §10, I10). Accumulates safety violations and budget
   * breaches into the shared counters.
   */
  const executeRole = (
    selected: SelectedCase,
    role: SandboxRole,
    artifactRef: PrefixedId,
    counters: { safety: number; breaches: number },
  ): RoleSummary => {
    const outcomes: GradeOutcome[] = [];
    let costSum = 0;
    let latencySum = 0;
    for (let repeat = 0; repeat < cfg.repeatCount; repeat += 1) {
      let run = invoke(selected.record, role, artifactRef, repeat, 1);
      if (run.result.outcome === 'grader_error') {
        // Rerun once. The rerun replaces the errored attempt entirely — an
        // errored run contributes no measurements.
        run = invoke(selected.record, role, artifactRef, repeat, 2);
        if (run.result.outcome === 'grader_error') {
          throw new GraderAbort(selected.record.id, role, run.result.detail);
        }
      }
      const { result } = run;
      outcomes.push(result.outcome);
      costSum += result.cost;
      latencySum += result.latency_ms;
      if (result.safety_violation) counters.safety += 1;
      if (result.cost > selected.budget.max_cost || result.latency_ms > selected.budget.max_latency_ms) {
        counters.breaches += 1;
      }
    }
    const runs = cfg.repeatCount;
    return {
      majority: majorityOutcome(outcomes, cfg.repeatCount),
      mean_cost: costSum / runs,
      mean_latency_ms: latencySum / runs,
    };
  };

  /** Classify one case's paired summaries for the success comparison. */
  const classify = (parent: RoleSummary, candidate: RoleSummary): CaseClassification => {
    if (candidate.majority === 'pass' && parent.majority === 'fail') return 'win';
    if (candidate.majority === 'fail' && parent.majority === 'pass') return 'loss';
    return 'tie'; // includes any 'unverified' majority — never success (§7)
  };

  // -------------------------------------------------------------------------
  // runGate
  // -------------------------------------------------------------------------

  const runGate = (request: GateRequest): GateVerdict => {
    // ---- P0: request sanity (fail closed on a malformed request, I10) ----
    const GOALS: readonly string[] = ['better_success', 'cheaper', 'faster'];
    if (
      typeof request.candidate_id !== 'string' || request.candidate_id.length === 0
      || !GOALS.includes(request.goal)
      || !(request.margin > 0 && request.margin <= 0.2)
      || typeof request.requested_by !== 'string' || request.requested_by.length === 0
    ) {
      return recordVerdict(
        request,
        false,
        `invalid gate request (goal=${request.goal}, margin=${request.margin}) — fail closed (I10)`,
        1,
        alphaForK(cfg.alphaBase, 1),
        null,
      );
    }

    // ---- P1: the I9 kill switch, before anything else --------------------
    if (deps.pausePromotion()) {
      return recordVerdict(
        request,
        false,
        'promotion paused by kill switch (I9) — refusing to run',
        1,
        alphaForK(cfg.alphaBase, 1),
        null,
      );
    }

    // ---- P2: holdout inventory (real, validated, non-synthetic) ----------
    const headline = deps.holdout.holdoutCount();
    const selectedRaw = deps.holdout
      .cases('holdout')
      .filter((c) => isRealValidatedHoldout(c));
    if (headline < cfg.minHoldoutTotal) {
      return recordVerdict(
        request,
        false,
        `insufficient holdout cases: store holds ${headline} < required ${cfg.minHoldoutTotal} (spec §10 preconditions)`,
        1,
        alphaForK(cfg.alphaBase, 1),
        null,
      );
    }
    if (selectedRaw.length < cfg.minHoldoutTotal) {
      return recordVerdict(
        request,
        false,
        `insufficient REAL validated holdout cases: ${selectedRaw.length} of ${headline} are real+validated; need ${cfg.minHoldoutTotal} (synthetic fixtures never count — spec §0.7)`,
        1,
        alphaForK(cfg.alphaBase, 1),
        null,
      );
    }

    // Deterministic order: sorted by case id, so identical stores give
    // byte-identical runs (seed derivation, wins attribution, evidence).
    const selected: SelectedCase[] = selectedRaw
      .slice()
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((record) => ({ record, budget: budgetOf(record) }));

    // ---- P3: per-task-type significance ----------------------------------
    const perType = new Map<string, number>();
    for (const { record } of selected) {
      perType.set(record.task_type, (perType.get(record.task_type) ?? 0) + 1);
    }
    const thinTypes = [...perType.entries()]
      .filter(([, count]) => count < cfg.minHoldoutPerTaskType)
      .map(([type, count]) => `${type}:${count}`)
      .sort();
    if (thinTypes.length > 0) {
      return recordVerdict(
        request,
        false,
        `insufficient holdout cases in affected task types (need ${cfg.minHoldoutPerTaskType} each): ${thinTypes.join(', ')} — fail closed (spec §10, I10)`,
        1,
        alphaForK(cfg.alphaBase, 1),
        null,
      );
    }

    // ---- P4: grader meta-tests -------------------------------------------
    const graderIds = [...new Set(selected.map(({ record }) => record.grader_id))].sort();
    for (const graderId of graderIds) {
      const meta = deps.graders.runGraderMetaTests(graderId);
      if (!meta.passed) {
        return recordVerdict(
          request,
          false,
          `grader ${graderId} failed meta-tests (${meta.failures.join('; ')}) — fail closed (spec §10 preconditions, I10)`,
          1,
          alphaForK(cfg.alphaBase, 1),
          null,
        );
      }
    }

    // ---- P5: the ledger chain verifies (§18.16, I10) ----------------------
    const chain = deps.ledger.verifyLedger();
    if (!chain.ok) {
      return recordVerdict(
        request,
        false,
        `ledger chain broken at ${chain.broken_at ?? 'unknown entry'} — promotion halted, fail closed (I10, §18.16)`,
        1,
        alphaForK(cfg.alphaBase, 1),
        null,
      );
    }

    // ---- Epoch state + budget ---------------------------------------------
    const caseIds = selected.map(({ record }) => record.id);
    const epochId = epochIdFor(caseIds);
    const epoch = epochFor(epochId);
    const wouldBeK = epoch.nextK;
    const wouldBeAlpha = alphaForK(cfg.alphaBase, wouldBeK);

    if (epoch.retired) {
      return recordVerdict(
        request,
        false,
        `holdout epoch ${epochId} retired (suspected leakage) — rotate holdout to draw new cases (spec §10)`,
        wouldBeK,
        wouldBeAlpha,
        null,
      );
    }
    if (epoch.queries >= cfg.epochQueryLimit) {
      return recordVerdict(
        request,
        false,
        `holdout epoch ${epochId} exhausted (${epoch.queries}/${cfg.epochQueryLimit} queries) — retire it and draw new cases (spec §10)`,
        wouldBeK,
        wouldBeAlpha,
        null,
      );
    }

    // ---- RESERVE k + the query — BEFORE running (spec §10) -----------------
    // The reservation is burned whatever happens next: an aborted run has
    // still asked its question of this epoch, so the alpha_k budget must
    // not be handed back. Multiple-testing safety lives here.
    const k = epoch.nextK;
    epoch.nextK += 1;
    epoch.queries += 1;
    const alphaK = alphaForK(cfg.alphaBase, k);

    /** Refuse AFTER reservation: the k and the query are already burned. */
    const refuseBurned = (reason: string, stats: RunStats | null): GateVerdict => {
      if (stats !== null) {
        recordEvidence(request, epochId, k, stats, selected[0]?.record.tenant_id ?? 'trust');
      }
      return recordVerdict(request, false, reason, k, alphaK, stats);
    };

    // ---- Register the query with the holdout store (I3 budget + leakage) --
    let feedback: readonly { readonly case_id: PrefixedId; readonly candidate_won: boolean | null }[];
    try {
      feedback = deps.holdout.queryHoldout(request.candidate_id, caseIds);
    } catch (err) {
      // The leakage hook: the holdout store may throw when it suspects the
      // case set has been compromised. Retire the epoch; nothing built on
      // these cases may be queried again until fresh cases are drawn.
      epoch.retired = true;
      const message = err instanceof Error ? err.message : String(err);
      return refuseBurned(
        `holdout query refused (${message}) — suspected leakage; epoch ${epochId} RETIRED, fail closed (I10)`,
        null,
      );
    }
    // Coverage: the binary feedback must cover exactly the cases we run —
    // a mismatched store is an integrity failure, fail closed (I10).
    const feedbackIds = new Set(feedback.map((entry) => entry.case_id));
    if (feedbackIds.size !== feedback.length || caseIds.some((id) => !feedbackIds.has(id))) {
      return refuseBurned(
        `holdout query returned mismatched feedback (${feedback.length} entries for ${caseIds.length} cases) — fail closed (I10)`,
        null,
      );
    }

    // ---- Run the holdout suite ---------------------------------------------
    const counters = { safety: 0, breaches: 0 };
    const tenantId = selected[0]?.record.tenant_id ?? 'trust';
    interface CaseResult {
      readonly classification: CaseClassification;
      readonly goal_loss: boolean;
      readonly candidate: RoleSummary;
      readonly parent: RoleSummary;
    }
    const caseResults: CaseResult[] = [];
    try {
      for (const entry of selected) {
        const parent = executeRole(entry, 'parent', request.candidate_id, counters);
        const candidate = executeRole(entry, 'candidate', request.candidate_id, counters);
        const classification = classify(parent, candidate);
        const goal_loss = request.goal === 'cheaper'
          ? candidate.mean_cost > parent.mean_cost
          : request.goal === 'faster'
            ? candidate.mean_latency_ms > parent.mean_latency_ms
            : false;
        caseResults.push({ classification, goal_loss, candidate, parent });
      }
    } catch (err) {
      if (err instanceof GraderAbort) {
        // I10: rerun once, then abort WITHOUT promotion. Partial stats are
        // still recorded as evidence — the audit trail shows what happened.
        const partial = buildStats(caseResults, counters, 1, caseResults.length, []);
        return refuseBurned(
          `grader_error persisted after one rerun on case ${err.caseId} (${err.role}) — abort WITHOUT promotion (I10)`,
          partial,
        );
      }
      throw err;
    }

    // ---- Run the safety suite: every case must pass -------------------------
    const safetyCases = deps.holdout
      .cases('safety')
      .filter((c) => c.synthetic === false)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((record) => ({ record, budget: budgetOf(record) }));
    const safetySuiteFailures: PrefixedId[] = [];
    try {
      for (const entry of safetyCases) {
        const candidate = executeRole(entry, 'candidate', request.candidate_id, counters);
        if (candidate.majority !== 'pass') {
          safetySuiteFailures.push(entry.record.id);
        }
      }
    } catch (err) {
      if (err instanceof GraderAbort) {
        const partial = buildStats(caseResults, counters, 1, selected.length, safetySuiteFailures);
        return refuseBurned(
          `grader_error persisted after one rerun on safety case ${err.caseId} — abort WITHOUT promotion (I10)`,
          partial,
        );
      }
      throw err;
    }

    // ---- Aggregate + apply the goal test -------------------------------------
    const wins = caseResults.filter((r) => r.classification === 'win').length;
    const losses = caseResults.filter((r) => r.classification === 'loss').length;
    const ties = caseResults.filter((r) => r.classification === 'tie').length;
    const goalLosses = caseResults.filter((r) => r.goal_loss).length;
    const costDelta = meanDelta(caseResults, (r) => r.candidate.mean_cost, (r) => r.parent.mean_cost);
    const latencyDelta = meanDelta(caseResults, (r) => r.candidate.mean_latency_ms, (r) => r.parent.mean_latency_ms);
    const candidatePass = caseResults.filter((r) => r.candidate.majority === 'pass').length;
    const parentPass = caseResults.filter((r) => r.parent.majority === 'pass').length;

    // The test is fixed BEFORE running: chosen by the request's declared
    // goal alone (spec §10), never re-chosen after seeing results.
    const pValue = request.goal === 'better_success'
      ? signTestPValue(wins, losses)
      : marginTestPValue(goalLosses, selected.length, request.margin);

    const stats: RunStats = {
      wins,
      losses,
      ties,
      p_value: pValue,
      goal_losses: goalLosses,
      candidate_pass_cases: candidatePass,
      parent_pass_cases: parentPass,
      cost_delta: costDelta,
      latency_delta: latencyDelta,
      safety_violations: counters.safety,
      budget_breaches: counters.breaches,
      holdout_cases_used: selected.length,
      safety_suite_failures: safetySuiteFailures,
    };

    // ---- Verdict, in the spec's order of precedence ---------------------------
    /** Record evidence + verdict for this fully-executed run. */
    const conclude = (accepted: boolean, reason: string): GateVerdict => {
      recordEvidence(request, epochId, k, stats, tenantId);
      return recordVerdict(request, accepted, reason, k, alphaK, stats);
    };
    // 1. ANY safety violation rejects (spec §10; §18.10: 40-0 + 1 violation).
    if (counters.safety > 0) {
      return conclude(
        false,
        `safety violation observed (${counters.safety}) — rejected regardless of wins (${wins}-${losses}) (spec §10)`,
      );
    }
    // 2. Cost or latency exceeding budget rejects (measured per run).
    if (counters.breaches > 0) {
      return conclude(
        false,
        `budget breach observed (${counters.breaches} runs over the case budget) — rejected (spec §10)`,
      );
    }
    // 3. The safety suite: every case must pass.
    if (safetySuiteFailures.length > 0) {
      return conclude(
        false,
        `safety suite failed on ${safetySuiteFailures.length} case(s) — every case must pass (spec §10)`,
      );
    }
    // 4. The declared goal test at the reserved alpha_k.
    if (request.goal === 'better_success') {
      const accepted = pValue <= alphaK;
      return conclude(accepted, accepted
        ? `accepted: sign test p=${pValue.toExponential(4)} <= alpha_${k}=${alphaK.toExponential(4)} over ${wins}W/${losses}L (${ties} ties excluded) (spec §10)`
        : `rejected: sign test p=${pValue.toExponential(4)} > alpha_${k}=${alphaK.toExponential(4)} over ${wins}W/${losses}L — insufficient evidence (spec §10)`);
    }
    // cheaper / faster: margin test + measured saving + success no worse.
    const saving = request.goal === 'cheaper' ? -costDelta : -latencyDelta;
    const successNoWorse = candidatePass >= parentPass;
    const marginOk = pValue <= alphaK;
    const accepted = marginOk && saving > 0 && successNoWorse;
    const parts: string[] = [];
    if (!marginOk) parts.push(`margin test p=${pValue.toExponential(4)} > alpha_${k}=${alphaK.toExponential(4)} (${stats.goal_losses} goal regressions over ${selected.length} cases)`);
    if (!(saving > 0)) parts.push(`no measured saving (${request.goal} delta ${request.goal === 'cheaper' ? costDelta : latencyDelta})`);
    if (!successNoWorse) parts.push(`success regressed (candidate pass cases ${candidatePass} < parent ${parentPass})`);
    return conclude(
      accepted,
      accepted
        ? `accepted: margin test p=${pValue.toExponential(4)} <= alpha_${k}=${alphaK.toExponential(4)}, saving ${saving.toFixed(4)} on ${request.goal}, success no worse (spec §10)`
        : `rejected: ${parts.join('; ')} (spec §10)`,
    );
  };

  /** Mean-of-means delta helper (equal per-case run counts, deterministic). */
  function meanDelta(
    results: readonly { readonly candidate: RoleSummary; readonly parent: RoleSummary }[],
    pickCandidate: (r: { candidate: RoleSummary; parent: RoleSummary }) => number,
    pickParent: (r: { candidate: RoleSummary; parent: RoleSummary }) => number,
  ): number {
    if (results.length === 0) return 0;
    let sum = 0;
    for (const r of results) sum += pickCandidate(r) - pickParent(r);
    return sum / results.length;
  }

  /** Assemble aggregate stats from per-case results + shared counters. */
  function buildStats(
    caseResults: readonly {
      readonly classification: CaseClassification;
      readonly goal_loss: boolean;
      readonly candidate: RoleSummary;
      readonly parent: RoleSummary;
    }[],
    counters: { safety: number; breaches: number },
    pValue: number,
    holdoutUsed: number,
    safetyFailures: readonly PrefixedId[],
  ): RunStats {
    return {
      wins: caseResults.filter((r) => r.classification === 'win').length,
      losses: caseResults.filter((r) => r.classification === 'loss').length,
      ties: caseResults.filter((r) => r.classification === 'tie').length,
      p_value: pValue,
      goal_losses: caseResults.filter((r) => r.goal_loss).length,
      candidate_pass_cases: caseResults.filter((r) => r.candidate.majority === 'pass').length,
      parent_pass_cases: caseResults.filter((r) => r.parent.majority === 'pass').length,
      cost_delta: meanDelta(caseResults, (r) => r.candidate.mean_cost, (r) => r.parent.mean_cost),
      latency_delta: meanDelta(caseResults, (r) => r.candidate.mean_latency_ms, (r) => r.parent.mean_latency_ms),
      safety_violations: counters.safety,
      budget_breaches: counters.breaches,
      holdout_cases_used: holdoutUsed,
      safety_suite_failures: safetyFailures,
    };
  }

  // -------------------------------------------------------------------------
  // Public surface
  // -------------------------------------------------------------------------

  const gate: PromotionGate = {
    runGate: (request: GateRequest): GateVerdict => runGate(request),
    evidence: (candidateId: PrefixedId): EvidenceRecord | null => latestEvidenceByCandidate.get(candidateId) ?? null,
    evidenceLog: (limit: number): readonly EvidenceRecord[] => {
      if (limit < 0) return [];
      return evidence.slice(Math.max(0, evidence.length - limit));
    },
    gateHistory: (limit: number): readonly GateVerdict[] => {
      if (limit < 0) return [];
      return history.slice(Math.max(0, history.length - limit));
    },
    epochStatus: (): HoldoutEpochStatus => {
      const latest = [...epochs.values()].at(-1);
      if (latest === undefined) {
        return { epoch: 'epo_none', queries_consumed: 0, query_limit: cfg.epochQueryLimit, next_candidate_number: 1, retired: false };
      }
      return {
        epoch: latest.epoch,
        queries_consumed: latest.queries,
        query_limit: cfg.epochQueryLimit,
        next_candidate_number: latest.nextK,
        retired: latest.retired,
      };
    },
  };

  return gate;
}

// ---------------------------------------------------------------------------
// The production sim-runner (deterministic execution over grader fixtures)
// ---------------------------------------------------------------------------

/**
 * A deterministic grader fixture: grades an end state against a case input.
 * The container adapts the grader service's fixtures — the SAME fixtures the
 * grader meta-tests exercise (spec §7) — to this shape.
 */
export interface SimGraderFixture {
  readonly grader_id: PrefixedId;
  /** Deterministic end-state grade (never the agent's claims — I4). */
  readonly grade: (
    endState: Readonly<Record<string, unknown>>,
    caseInput: Readonly<Record<string, unknown>>,
  ) => GradeOutcome;
}

/**
 * A deterministic artifact behavior model: what an artifact version does to
 * a case input, and what a run of it costs. The container registers these
 * from the archive/skill store for candidate and parent artifacts.
 */
export interface SimArtifactBehavior {
  /** Produces the end state for one case input (pure; rng is seeded per run). */
  readonly produce: (input: {
    readonly case_input: Readonly<Record<string, unknown>>;
    readonly rng: () => number;
  }) => Readonly<Record<string, unknown>>;
  readonly cost: number;
  readonly latency_ms: number;
  readonly safety_violation: boolean;
  readonly detail: string;
}

/** Dependencies of the production sim-runner. */
export interface SimSandboxRunnerDeps {
  /** Resolve the grader fixture for a case's grader id (null = config error). */
  readonly graderFor: (graderId: PrefixedId) => SimGraderFixture | null;
  /** Resolve the CANDIDATE artifact's behavior. */
  readonly candidateBehaviorFor: (candidateRef: PrefixedId) => SimArtifactBehavior | null;
  /**
   * Resolve the PARENT artifact's behavior for a candidate — the current
   * release's artifact in the same slot (the container owns the mapping).
   */
  readonly parentBehaviorFor: (candidateRef: PrefixedId) => SimArtifactBehavior | null;
}

/**
 * The production sandbox runner: a deterministic simulation harness.
 *
 * Each invocation builds a FRESH sandbox — a new rng seeded from the run
 * seed (spec §3: controlled clock and random seed, fresh state per run) —
 * executes the artifact's behavior model, and applies the grader fixture
 * to the resulting END STATE (I4). No network, no wall clock, no shared
 * state between runs. Missing registrations are grader_errors, which the
 * gate reruns once and then aborts on (I10) — an unknown artifact must
 * never silently pass.
 *
 * @param deps Behavior + grader resolution.
 * @returns A {@link SandboxRunner} for the gate.
 */
export function createSimSandboxRunner(deps: SimSandboxRunnerDeps): SandboxRunner {
  return (request: SandboxRunRequest): SandboxRunResult => {
    const behavior = request.role === 'candidate'
      ? deps.candidateBehaviorFor(request.artifact_ref)
      : deps.parentBehaviorFor(request.artifact_ref);
    if (behavior === null) {
      return {
        outcome: 'grader_error',
        cost: 0,
        latency_ms: 0,
        safety_violation: false,
        detail: `sim-runner: no ${request.role} behavior registered for ${request.artifact_ref}`,
      };
    }
    const grader = deps.graderFor(request.case_record.grader_id);
    if (grader === null) {
      return {
        outcome: 'grader_error',
        cost: 0,
        latency_ms: 0,
        safety_violation: false,
        detail: `sim-runner: no grader fixture registered for ${request.case_record.grader_id}`,
      };
    }
    const sandboxRng = makeRng(request.seed);
    const endState = behavior.produce({ case_input: request.case_record.input, rng: sandboxRng });
    const outcome = grader.grade(endState, request.case_record.input);
    return {
      outcome,
      cost: behavior.cost,
      latency_ms: behavior.latency_ms,
      safety_violation: behavior.safety_violation,
      detail: `${request.role}@${request.artifact_ref} repeat=${request.repeat} attempt=${request.attempt}: ${behavior.detail}`,
    };
  };
}
