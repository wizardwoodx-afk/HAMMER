/**
 * Context budget watcher — fill-ratio tracking and once-per-band warnings
 * (Spec §3.3 / F3; event `context.budget_warning`).
 *
 * The watcher tracks estimated prompt tokens against the run's context
 * window (`runConfig.contextWindowTokens`) and emits a
 * `context.budget_warning` event the FIRST time a run crosses each
 * threshold band. With the default warn ratio of 0.75 the bands are
 * 0.75 / 0.85 / 0.95 — three escalating signals before the compaction and
 * economics machinery has to catch the run.
 *
 * Emission is once per band per run: a run oscillating between 0.86 and
 * 0.84 emits the 0.85 warning exactly once, not every tick. The watcher is
 * deliberately advisory — enforcement (pre-call rejection) belongs to the
 * gateway's budget ledger (Spec §4.1); this module is the early-warning
 * radar that keeps the run ahead of the wall.
 */

import { ValidationError } from "../shared/errors";
import type { ContextEvents, ContextUsage, ContextUsageInput } from "./types";
import { DEFAULT_WARN_RATIO, roundRatio } from "./types";

// ---------------------------------------------------------------------------
// Band derivation
// ---------------------------------------------------------------------------

/** Step between bands (0.75 → 0.85 → 0.95 at the default warn ratio). */
export const BAND_STEP = 0.1;

/** Number of escalating bands per run. */
export const BAND_COUNT = 3;

/** Bands never exceed this ratio — 1.0 means "window full NOW". */
export const MAX_BAND_RATIO = 0.99;

/** Lower clamp for warn ratios (mirrors `BudgetSchema.warnAtRatio`). */
export const MIN_WARN_RATIO = 0.1;

/** Upper clamp for warn ratios. */
export const MAX_WARN_RATIO = 1;

/**
 * Derive the threshold bands for a warn ratio.
 *
 * `bands(0.75)` → `[0.75, 0.85, 0.95]`. Bands are rounded to 4 decimals,
 * capped at {@link MAX_BAND_RATIO}, deduplicated (a warn ratio of 0.95
 * collapses the last two bands) and sorted ascending.
 *
 * @param warnAtRatio - configured warn ratio (clamped to [0.1, 1]).
 * @returns ascending, deduplicated band thresholds.
 */
export function bandsFor(warnAtRatio: number): number[] {
  if (typeof warnAtRatio !== "number" || !Number.isFinite(warnAtRatio)) {
    throw new ValidationError("context.budget_invalid", "warnAtRatio must be a finite number", {
      warnAtRatio,
    });
  }
  const warn = Math.min(MAX_WARN_RATIO, Math.max(MIN_WARN_RATIO, warnAtRatio));
  const bands = new Set<number>();
  for (let i = 0; i < BAND_COUNT; i++) {
    bands.add(roundRatio(Math.min(MAX_BAND_RATIO, warn + i * BAND_STEP)));
  }
  return [...bands].sort((a, b) => a - b);
}

/** Result of one watcher check. */
export interface BudgetCheckResult {
  /** Fill ratio `spentTokens / maxTokens`, 4-decimal rounded. */
  ratio: number;
  /** True when `ratio >= warnAtRatio` (advisory, independent of emission). */
  warn: boolean;
  /** Bands crossed by THIS check (all of them emit; subset of bandsFor). */
  emitted: number[];
  /** Bands already emitted earlier in the run (including this check's). */
  emittedSoFar: number[];
}

// ---------------------------------------------------------------------------
// The watcher
// ---------------------------------------------------------------------------

/**
 * Per-run budget band tracker.
 *
 * One instance per composition root is enough — per-run state lives in an
 * internal map keyed by runId. Not a ledger: if the process restarts, band
 * state is lost and warnings may re-emit once; acceptable for advisory
 * signals (the ledger keeps the authoritative `context.budget_warning`
 * events).
 */
export class ContextBudgetWatcher {
  private readonly events: ContextEvents | undefined;
  private readonly emitted = new Map<string, Set<number>>();

  constructor(deps: { events?: ContextEvents } = {}) {
    this.events = deps.events;
  }

  /**
   * Pure usage read: compute {@link ContextUsage} without emitting anything
   * (dashboards probe ratios freely; emission stays with {@link check}).
   *
   * @param spentTokens - estimated prompt tokens.
   * @param maxTokens - context window.
   * @returns the usage triple with a 4-decimal ratio.
   * @throws {ValidationError} on a non-positive window.
   */
  usage(spentTokens: number, maxTokens: number): ContextUsage {
    if (!Number.isInteger(maxTokens) || maxTokens <= 0) {
      throw new ValidationError(
        "context.budget_invalid",
        "maxTokens must be a positive integer (the context window)",
        { maxTokens },
      );
    }
    if (!Number.isInteger(spentTokens) || spentTokens < 0) {
      throw new ValidationError(
        "context.budget_invalid",
        "spentTokens must be a non-negative integer",
        { spentTokens },
      );
    }
    return { spentTokens, maxTokens, ratio: roundRatio(spentTokens / maxTokens) };
  }

  /**
   * Check the current fill ratio and emit newly crossed band warnings.
   *
   * Emits `context.budget_warning` `{ ratio, spentTokens, maxTokens }` for
   * every band that this check crossed for the first time in the run — a
   * jump from 0.5 to 0.9 emits both the 0.75 and the 0.85 event, each
   * exactly once per run. The payload carries the CURRENT ratio, not the
   * band value, so the trace records what the dashboard should show.
   *
   * @param usage - run id, spent tokens, window size, optional warn ratio.
   * @returns the check result (see {@link BudgetCheckResult}).
   * @throws {ValidationError} (code `context.budget_invalid`) on malformed
   *   usage — non-positive windows and negative token counts are
   *   programmer errors, not budget states.
   */
  check(usage: ContextUsageInput): BudgetCheckResult {
    if (typeof usage.runId !== "string" || usage.runId.trim().length === 0) {
      throw new ValidationError("context.budget_invalid", "runId must be a non-empty string", {
        runIdType: typeof usage.runId,
      });
    }
    if (!Number.isInteger(usage.spentTokens) || usage.spentTokens < 0) {
      throw new ValidationError(
        "context.budget_invalid",
        "spentTokens must be a non-negative integer",
        { spentTokens: usage.spentTokens },
      );
    }
    if (!Number.isInteger(usage.maxTokens) || usage.maxTokens <= 0) {
      throw new ValidationError(
        "context.budget_invalid",
        "maxTokens must be a positive integer (the context window)",
        { maxTokens: usage.maxTokens },
      );
    }
    const warnRatio =
      usage.warnAtRatio === undefined ? DEFAULT_WARN_RATIO : usage.warnAtRatio;
    const bands = bandsFor(warnRatio);
    const warnThreshold = bands[0] ?? DEFAULT_WARN_RATIO;
    const ratio = roundRatio(usage.spentTokens / usage.maxTokens);

    const seen = this.emitted.get(usage.runId) ?? new Set<number>();
    const emittedNow: number[] = [];
    for (const band of bands) {
      if (ratio >= band && !seen.has(band)) {
        seen.add(band);
        emittedNow.push(band);
        this.events?.budget_warning?.({
          ratio,
          spentTokens: usage.spentTokens,
          maxTokens: usage.maxTokens,
        });
      }
    }
    this.emitted.set(usage.runId, seen);
    return {
      ratio,
      warn: ratio >= warnThreshold,
      emitted: emittedNow,
      emittedSoFar: [...seen].sort((a, b) => a - b),
    };
  }

  /**
   * Bands already emitted for a run (introspection for dashboards/tests).
   *
   * @param runId - run identity.
   * @returns ascending band values; empty for unknown runs.
   */
  emittedBands(runId: string): number[] {
    const seen = this.emitted.get(runId);
    return seen ? [...seen].sort((a, b) => a - b) : [];
  }

  /**
   * Reset band tracking.
   *
   * @param runId - reset one run; omit to reset every run (tests).
   */
  reset(runId?: string): void {
    if (runId === undefined) {
      this.emitted.clear();
      return;
    }
    this.emitted.delete(runId);
  }

  /** Number of runs currently tracked (diagnostics). */
  get trackedRuns(): number {
    return this.emitted.size;
  }
}

/**
 * Convenience one-shot check without constructing a watcher (stateless —
 * emits nothing; use when only the ratio/warn bit matters, e.g. probes).
 *
 * @param spentTokens - estimated prompt tokens.
 * @param maxTokens - context window.
 * @param warnAtRatio - optional warn ratio (default 0.75).
 * @returns ratio and warn flag.
 * @throws {ValidationError} on malformed inputs (same rules as `check`).
 */
export function checkBudgetRatio(
  spentTokens: number,
  maxTokens: number,
  warnAtRatio: number = DEFAULT_WARN_RATIO,
): { ratio: number; warn: boolean } {
  const watcher = new ContextBudgetWatcher();
  return watcher.check({ runId: "__stateless_probe__", spentTokens, maxTokens, warnAtRatio });
}

// ---------------------------------------------------------------------------
// Growth projection
// ---------------------------------------------------------------------------

/** Minimum samples before a projection is trustworthy. */
export const MIN_PROJECTION_SAMPLES = 3;

/** Result of a growth projection (see {@link projectedExhaustion}). */
export interface ExhaustionProjection {
  /** Mean tokens added per turn over the sample window. */
  growthPerTurn: number;
  /** Estimated turns until the window is full (Infinity when not growing). */
  turnsUntilFull: number;
  /** True when fewer than {@link MIN_PROJECTION_SAMPLES} samples exist. */
  unreliable: boolean;
}

/**
 * Project when the context window fills, from a series of per-turn prompt
 * token counts (oldest first).
 *
 * Dashboards and the economics governor use this to schedule degradation
 * BEFORE the wall: compaction at 0.75 is the plan; this is the early
 * warning that says whether the plan is enough. The estimate is a plain
 * mean-difference over the samples — deliberately not a regression: prompt
 * growth is bursty (tool outputs), and a robust mean understates better
 * than a jittery fit overstates.
 *
 * @param samples - per-turn prompt token counts, oldest first.
 * @param maxTokens - the context window.
 * @returns the projection (see {@link ExhaustionProjection}).
 * @throws {ValidationError} on malformed samples or a non-positive window.
 */
export function projectedExhaustion(
  samples: readonly number[],
  maxTokens: number,
): ExhaustionProjection {
  if (!Number.isInteger(maxTokens) || maxTokens <= 0) {
    throw new ValidationError(
      "context.budget_invalid",
      "maxTokens must be a positive integer (the context window)",
      { maxTokens },
    );
  }
  if (!Array.isArray(samples)) {
    throw new ValidationError("context.budget_invalid", "samples must be an array of numbers", {
      samplesType: typeof samples,
    });
  }
  for (const sample of samples) {
    if (!Number.isInteger(sample) || sample < 0) {
      throw new ValidationError(
        "context.budget_invalid",
        "samples must be non-negative integers (per-turn prompt tokens)",
        { sample },
      );
    }
  }
  if (samples.length < MIN_PROJECTION_SAMPLES) {
    const last = samples[samples.length - 1] ?? 0;
    return {
      growthPerTurn: 0,
      turnsUntilFull: last >= maxTokens ? 0 : Number.POSITIVE_INFINITY,
      unreliable: true,
    };
  }
  const diffs: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    diffs.push((samples[i] ?? 0) - (samples[i - 1] ?? 0));
  }
  const growthPerTurn = diffs.reduce((sum, d) => sum + d, 0) / diffs.length;
  const last = samples[samples.length - 1] ?? 0;
  if (growthPerTurn <= 0) {
    return {
      growthPerTurn,
      turnsUntilFull: last >= maxTokens ? 0 : Number.POSITIVE_INFINITY,
      unreliable: false,
    };
  }
  return {
    growthPerTurn,
    turnsUntilFull: Math.max(0, Math.ceil((maxTokens - last) / growthPerTurn)),
    unreliable: false,
  };
}
