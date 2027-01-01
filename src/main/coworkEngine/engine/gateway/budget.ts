// Budget ledger: per-run caps, pre-call guard, warn bands, hit-rate math.
/**
 * The per-run budget ledger (Spec §4.1 C1: "Budget ledger: per-run and
 * per-workspace cost caps checked before every call"; Spec §5.5 U5:
 * "the gateway enforces it pre-call").
 *
 * Invariants this module guarantees:
 *
 * 1. **Guard BEFORE the call.** {@link BudgetLedger.guard} projects the
 *    estimated cost/tokens of the *next* call onto the run's caps and
 *    returns a `budget_exceeded` failure — the call is never started when
 *    the projection blows the cap (a run that hits its cap pauses with a
 *    user-facing explanation, never silently degrades).
 * 2. **Conservative estimates.** The guard estimates input tokens with
 *    `estimateTokens` and output tokens as the FULL `maxTokens` allowance
 *    (worst case by design).
 * 3. **Warn bands.** Spend crossing 50% / 75% / 90% of a cap queues warning
 *    strings that the gateway attaches to the completed call's `warnings`
 *    (and the `model.call_completed` event payload) — the run keeps going,
 *    the executor may then pick cheaper paths (graceful degradation).
 * 4. **Spend is spend.** Failed calls that still consumed tokens are
 *    recorded too (the caller decides; the ledger never hides cost).
 * 5. **Cache accounting.** Every entry carries `cachedInputTokens`; the
 *    ledger derives the run's cache hit-rate from recorded entries — the
 *    U5 SLO source of truth.
 */

import type {
  Budget,
  BudgetEntryRecord,
  BudgetSummary,
  ChatMessage,
  ModelCallFailure,
} from "../shared/gateway";
import { BudgetSchema } from "../shared/gateway";
import { ValidationError } from "../shared/errors";
import {
  computeCostUsd,
  estimateInputTokens,
  estimateOutputTokens,
  type ModelCostRates,
} from "./types";

// ---------------------------------------------------------------------------
// Warn bands
// ---------------------------------------------------------------------------

/** Fixed warn bands (ratios of a cap). */
export const BUDGET_WARN_BANDS: readonly number[] = [0.5, 0.75, 0.9];

/**
 * The effective band set for a budget: the fixed bands plus the budget's own
 * `warnAtRatio` (default 0.75), deduplicated and ascending. The custom ratio
 * lets a workspace tighten or loosen the "official" warn point without
 * losing the fixed early/late bands.
 */
export function effectiveWarnBands(budget: Budget): number[] {
  const bands = new Set<number>([...BUDGET_WARN_BANDS, budget.warnAtRatio]);
  return [...bands].sort((a, b) => a - b);
}

// ---------------------------------------------------------------------------
// Pre-call estimation
// ---------------------------------------------------------------------------

/** A pre-call projection: what the next call is expected to cost. */
export interface CostEstimate {
  /** Estimated input tokens (message contents, `estimateTokens`). */
  inputTokens: number;
  /** Estimated output tokens (full `maxTokens` allowance — worst case). */
  outputTokens: number;
  /** Estimated input + output tokens. */
  totalTokens: number;
  /** Estimated USD cost at the model's accounting rates. */
  costUsd: number;
}

/**
 * Estimate the cost of the NEXT call before making it.
 *
 * Output is estimated as the full `maxTokens` allowance (default 1024 when
 * unset): the guard must assume the model will spend its whole budget, or a
 * call could start that cannot finish within the cap.
 *
 * @param rates - accounting rates for the routed model
 * @param messages - the call's messages
 * @param maxTokens - the call's output allowance (optional)
 * @returns the projection; `totalTokens = inputTokens + outputTokens`
 */
export function estimateCallCost(
  rates: ModelCostRates,
  messages: readonly ChatMessage[],
  maxTokens?: number,
): CostEstimate {
  const inputTokens = estimateInputTokens(messages);
  const outputTokens = estimateOutputTokens(maxTokens);
  // No cached discount pre-call: assuming full-price input is the
  // conservative direction for a guard.
  const costUsd = computeCostUsd(rates, inputTokens, outputTokens, 0);
  return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, costUsd };
}

// ---------------------------------------------------------------------------
// Per-run ledger state
// ---------------------------------------------------------------------------

/** Mutable per-run accumulators (private to the ledger). */
interface RunLedger {
  /** Explicit budget (undefined → ledger default applies). */
  budget?: Budget;
  /** Recorded entries, append-only (the audit trail). */
  entries: BudgetEntryRecord[];
  /** Σ costUsd over entries (micro-dollar-rounded additions stay stable). */
  spentUsd: number;
  /** Σ (input + output) tokens over entries. */
  spentTokens: number;
  /** Σ input tokens over entries (cache hit-rate denominator). */
  inputTokensTotal: number;
  /** Σ cached input tokens over entries (cache hit-rate numerator). */
  cachedTokensTotal: number;
  /** Highest warn band index already emitted for the token dimension. */
  warnedBandTokens: number;
  /** Highest warn band index already emitted for the cost dimension. */
  warnedBandCost: number;
  /** Warnings waiting to be attached to the next completed call. */
  pendingWarnings: string[];
}

function newRunLedger(): RunLedger {
  return {
    entries: [],
    spentUsd: 0,
    spentTokens: 0,
    inputTokensTotal: 0,
    cachedTokensTotal: 0,
    warnedBandTokens: -1,
    warnedBandCost: -1,
    pendingWarnings: [],
  };
}

/**
 * Outcome of {@link BudgetLedger.guard}: pass, or the failure to return.
 * The failure is always the `budget_exceeded` variant (guards never produce
 * other kinds) so callers can read `.failure.budget` without narrowing.
 */
export type GuardResult =
  | { ok: true }
  | { ok: false; failure: Extract<ModelCallFailure, { kind: "budget_exceeded" }> };

// ---------------------------------------------------------------------------
// The ledger
// ---------------------------------------------------------------------------

/**
 * Per-run budget accounting for the gateway.
 *
 * One ledger instance serves all runs (keyed by runId); the gateway owns the
 * single instance so `IGateway.budget`, `setBudget`, `recordUsage` and
 * `cacheHitRate` all read the same numbers.
 */
export class BudgetLedger {
  private readonly defaultBudget: Budget;
  private readonly runs = new Map<string, RunLedger>();

  constructor(defaultBudget: Budget) {
    this.defaultBudget = normalizeBudget(defaultBudget);
  }

  /**
   * Set or replace a run's budget (ideally before the first call).
   *
   * @param runId - run scope
   * @param budget - the budget (validated against `BudgetSchema`)
   * @throws {ValidationError} when the budget fails schema validation
   */
  setBudget(runId: string, budget: Budget): void {
    const parsed = BudgetSchema.safeParse(budget);
    if (!parsed.success) {
      throw new ValidationError(
        "gateway.invalid_budget",
        `Invalid budget for run ${runId}: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
        { runId },
      );
    }
    this.ledgerFor(runId).budget = normalizeBudget(parsed.data);
  }

  /** The effective budget for a run (explicit or the ledger default). */
  budgetFor(runId: string): Budget {
    return this.runs.get(runId)?.budget ?? this.defaultBudget;
  }

  /**
   * Current budget summary for a run (economics dashboards).
   *
   * @param runId - run scope
   * @returns the summary, or undefined when the run was never seen (no
   *          budget set and no entries recorded)
   */
  summary(runId: string): BudgetSummary | undefined {
    const run = this.runs.get(runId);
    if (!run) return undefined;
    return this.summaryOf(run);
  }

  /**
   * Pre-call guard — Spec §4.1: the check happens BEFORE the call.
   *
   * Projects the next call's estimated cost/tokens onto the run's caps:
   * `(spent + estimate) > cap` on either dimension blocks the call. The
   * returned failure carries the CURRENT summary (pre-call spend) plus the
   * projection numbers in the message.
   *
   * @param runId - run scope
   * @param estCost - estimated USD cost of the next call
   * @param estTokens - estimated input+output tokens of the next call
   * @returns `{ ok: true }` when the call may proceed
   */
  guard(runId: string, estCost: number, estTokens: number): GuardResult {
    const run = this.ledgerFor(runId);
    const budget = run.budget ?? this.defaultBudget;
    const projectedCost = run.spentUsd + Math.max(0, estCost);
    const projectedTokens = run.spentTokens + Math.max(0, estTokens);
    const overCost = projectedCost > budget.maxCostUsd;
    const overTokens = projectedTokens > budget.maxTokens;
    if (!overCost && !overTokens) return { ok: true };

    const summary = this.summaryOf(run);
    const dimension = overCost
      ? `cost $${round2(projectedCost).toFixed(2)} would exceed cap $${budget.maxCostUsd.toFixed(2)}`
      : `tokens ${Math.round(projectedTokens).toLocaleString("en-US")} would exceed cap ${budget.maxTokens.toLocaleString("en-US")}`;
    return {
      ok: false,
      failure: {
        kind: "budget_exceeded",
        message:
          `Run budget exceeded before call: ${dimension} ` +
          `(already spent $${round2(run.spentUsd).toFixed(2)} / ${run.spentTokens.toLocaleString("en-US")} tokens). ` +
          `The call was not started; raise the budget or degrade the task.`,
        budget: summary,
      },
    };
  }

  /**
   * Record a completed (or failed-but-billed) call and evaluate warn bands.
   *
   * Numbers are clamped to non-negative; cached tokens are clamped to the
   * input total (defensive against lying provider payloads).
   *
   * @param entry - the usage record (also persisted by the runtime)
   * @returns the warnings queued by this entry (spend-band crossings) — the
   *          gateway attaches them to the completed call's warnings
   */
  record(entry: BudgetEntryRecord): string[] {
    const run = this.ledgerFor(entry.runId);
    const budget = run.budget ?? this.defaultBudget;

    const inputTokens = Math.max(0, Math.floor(entry.inputTokens));
    const outputTokens = Math.max(0, Math.floor(entry.outputTokens));
    const cached = Math.max(0, Math.min(Math.floor(entry.cachedInputTokens), inputTokens));
    const costUsd = Math.max(0, entry.costUsd);

    run.entries.push({ ...entry, inputTokens, outputTokens, cachedInputTokens: cached, costUsd });
    run.spentUsd += costUsd;
    run.spentTokens += inputTokens + outputTokens;
    run.inputTokensTotal += inputTokens;
    run.cachedTokensTotal += cached;

    return this.evaluateBands(run, budget);
  }

  /**
   * Pop the queued warnings (attached to the next completed call's payload).
   * The gateway normally consumes the return value of {@link record}
   * directly; this method exists for replay/test flows.
   */
  takeWarnings(runId: string): string[] {
    const run = this.runs.get(runId);
    if (!run || run.pendingWarnings.length === 0) return [];
    return run.pendingWarnings.splice(0, run.pendingWarnings.length);
  }

  /**
   * Cache hit-rate over a run's recorded calls — the U5 SLO source.
   *
   * @param runId - run scope
   * @returns `{cached, total, ratio}` where total is Σ input tokens, or
   *          undefined when the run has no recorded entries
   */
  cacheHitRate(runId: string): { cached: number; total: number; ratio: number } | undefined {
    const run = this.runs.get(runId);
    if (!run || run.entries.length === 0) return undefined;
    const total = run.inputTokensTotal;
    const cached = run.cachedTokensTotal;
    return { cached, total, ratio: total > 0 ? cached / total : 0 };
  }

  /** All recorded entries for a run, append order (audit/inspection). */
  entries(runId: string): readonly BudgetEntryRecord[] {
    return this.runs.get(runId)?.entries ?? [];
  }

  /**
   * The most recent entries for a run (newest last), for dashboards that
   * only want the tail.
   *
   * @param runId - run scope
   * @param limit - max entries to return (default 20)
   */
  recentEntries(runId: string, limit = 20): readonly BudgetEntryRecord[] {
    const all = this.runs.get(runId)?.entries ?? [];
    return limit >= all.length ? all : all.slice(all.length - limit);
  }

  /**
   * Spend grouped by provider — the "where did the money go" dashboard view.
   *
   * @param runId - run scope
   * @returns one row per provider, sorted by cost descending; empty when
   *          the run has no entries
   */
  spendByProvider(runId: string): SpendBreakdown[] {
    return breakdown(this.entries(runId), (e) => e.provider);
  }

  /**
   * Spend grouped by task — the "which phase burns budget" view the
   * Economics Governor watches (planning vs execution vs verification).
   *
   * @param runId - run scope
   * @returns one row per task, sorted by cost descending; empty when the
   *          run has no entries
   */
  spendByTask(runId: string): SpendBreakdown[] {
    return breakdown(this.entries(runId), (e) => e.task);
  }

  /** Number of runs the ledger is tracking (diagnostics). */
  get runCount(): number {
    return this.runs.size;
  }

  // -- internals --------------------------------------------------------------

  /** Fetch-or-create the per-run ledger (creating marks the run as seen). */
  private ledgerFor(runId: string): RunLedger {
    let run = this.runs.get(runId);
    if (!run) {
      run = newRunLedger();
      this.runs.set(runId, run);
    }
    return run;
  }

  /** Build a BudgetSummary for a run ledger (remaining ratio = tightest dim). */
  private summaryOf(run: RunLedger): BudgetSummary {
    const budget = run.budget ?? this.defaultBudget;
    const remainingCost = Math.max(0, budget.maxCostUsd - run.spentUsd) / budget.maxCostUsd;
    const remainingTokens = Math.max(0, budget.maxTokens - run.spentTokens) / budget.maxTokens;
    return {
      spentUsd: round6(run.spentUsd),
      spentTokens: run.spentTokens,
      maxCostUsd: budget.maxCostUsd,
      maxTokens: budget.maxTokens,
      remainingRatio: Math.max(0, Math.min(1, Math.min(remainingCost, remainingTokens))),
    };
  }

  /**
   * Evaluate warn bands after recording an entry. Each dimension (tokens,
   * cost) independently walks the effective bands; every newly crossed band
   * queues exactly one warning. Crossing 90% twice never warns twice.
   */
  private evaluateBands(run: RunLedger, budget: Budget): string[] {
    const bands = effectiveWarnBands(budget);
    const queued: string[] = [];

    const tokenRatio = run.spentTokens / budget.maxTokens;
    for (let i = run.warnedBandTokens + 1; i < bands.length; i++) {
      const band = bands[i]!;
      if (tokenRatio >= band) {
        run.warnedBandTokens = i;
        queued.push(
          `budget_warning: token spend at ${Math.round(band * 100)}% ` +
            `(${run.spentTokens.toLocaleString("en-US")}/${budget.maxTokens.toLocaleString("en-US")})`,
        );
      } else {
        break;
      }
    }

    const costRatio = run.spentUsd / budget.maxCostUsd;
    for (let i = run.warnedBandCost + 1; i < bands.length; i++) {
      const band = bands[i]!;
      if (costRatio >= band) {
        run.warnedBandCost = i;
        queued.push(
          `budget_warning: cost spend at ${Math.round(band * 100)}% ` +
            `($${round2(run.spentUsd).toFixed(2)}/$${budget.maxCostUsd.toFixed(2)})`,
        );
      } else {
        break;
      }
    }

    run.pendingWarnings.push(...queued);
    return queued;
  }
}

// ---------------------------------------------------------------------------
// Breakdowns
// ---------------------------------------------------------------------------

/** Aggregated spend over a group of entries (provider or task). */
export interface SpendBreakdown {
  /** Group key: provider id or task name. */
  key: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  costUsd: number;
}

/** Group entries by a key function, sum the spend columns, sort by cost. */
function breakdown(
  entries: readonly BudgetEntryRecord[],
  keyOf: (entry: BudgetEntryRecord) => string,
): SpendBreakdown[] {
  const map = new Map<string, SpendBreakdown>();
  for (const entry of entries) {
    const key = keyOf(entry);
    const row =
      map.get(key) ??
      ({ key, calls: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, costUsd: 0 } as SpendBreakdown);
    row.calls += 1;
    row.inputTokens += entry.inputTokens;
    row.outputTokens += entry.outputTokens;
    row.cachedInputTokens += entry.cachedInputTokens;
    row.costUsd += entry.costUsd;
    map.set(key, row);
  }
  return [...map.values()].sort(
    (a, b) => b.costUsd - a.costUsd || a.key.localeCompare(b.key),
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Round to 2 decimals (display strings only — sums stay micro-accurate). */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Round to 6 decimals (micro-dollars; keeps float noise out of sums). */
function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/**
 * Normalize a budget: apply schema defaults explicitly so per-run maps never
 * carry `undefined` fields into summaries. Uses the schema's own `.parse`
 * (defaults filled by zod) — the ledger default itself must be complete.
 *
 * @throws {ValidationError} when the default budget is invalid (programmer
 *         error at composition time — fail fast, fail loud)
 */
export function normalizeBudget(budget: Budget): Budget {
  const parsed = BudgetSchema.safeParse(budget);
  if (!parsed.success) {
    throw new ValidationError(
      "gateway.invalid_budget",
      `Invalid budget: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      {},
    );
  }
  return parsed.data;
}

/** The built-in default budget (mirrors `BudgetSchema` defaults). */
export function defaultBudget(): Budget {
  return normalizeBudget(BudgetSchema.parse({}));
}
