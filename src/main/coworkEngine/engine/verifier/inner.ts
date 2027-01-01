/**
 * Inner verifier — horizon 1 of the Verifier Loop (Spec §5.4, table row 1).
 *
 * The inner horizon is synchronous, cheap and deterministic: acceptance
 * checks attached to each plan step are evaluated right after the tool call
 * (by the executor), and THIS file folds the resulting ledger events into
 * the summary shape that dashboards, the outer verifier's local pre-checks
 * and the meta miner all consume.
 *
 * Two event types are folded, in ledger order:
 * - `step.checks_evaluated` — per-step check results (`allPassed` verdict).
 * - `verifier.inner` — the executor's final per-step verdict with free-form
 *   failure notes; it wins over `allPassed` when both exist (it is emitted
 *   later and is the authoritative inner verdict).
 *
 * No model calls happen here — the inner horizon must stay free (Spec §5.4:
 * "checks are mostly deterministic; where judgment is needed, the small model
 * grades against a rubric" — that grading is the executor's job, its verdict
 * arrives as events).
 */

import { z } from "zod";
import { ValidationError } from "../shared/errors";
import type {
  InnerSummary,
  LedgerEventInput,
  StepCheckFold,
  StepCheckResultInput,
  StrictFailure,
  VerifierDeps,
  VerifierInnerPayload,
} from "./types";
import { orderedLedgerEvents } from "./types";

// ---------------------------------------------------------------------------
// Parse boundary — local mirrors of the catalog payload shapes
// ---------------------------------------------------------------------------
// SAFETY: ledger payloads arrive as `unknown` (they may come from another
// process's storage). These zod shapes mirror the catalog schemas in
// ../events/schema; events that fail to parse are skipped rather than
// trusted — a foreign or corrupt ledger degrades to "no data for this step".

/** Local mirror of `step.checks_evaluated`. */
export const ChecksEvaluatedShape = z.object({
  stepId: z.string().min(1),
  results: z.array(
    z.object({
      checkId: z.string().min(1),
      kind: z.string().min(1),
      passed: z.boolean(),
      strict: z.boolean(),
      detail: z.string().optional(),
    }),
  ),
  allPassed: z.boolean(),
});

/** Local mirror of `verifier.inner`. */
export const VerifierInnerShape = z.object({
  stepId: z.string().min(1),
  passed: z.boolean(),
  failures: z.array(z.string()),
});

// ---------------------------------------------------------------------------
// Folding
// ---------------------------------------------------------------------------

/**
 * Fold a run's ledger into per-step check state.
 *
 * Semantics (deterministic, documented):
 * - Events are ordered by `seq` first (see {@link orderedLedgerEvents}).
 * - Check results ACCUMULATE across attempts (the retry history stays
 *   visible to the outer horizon and the meta miner).
 * - `allPassed` / `innerVerdict` / `innerFailures` take the value of the
 *   LATEST event of their kind for the step (last write wins — the final
 *   attempt is the authoritative verdict).
 *
 * @param events - Ledger events in any order; sorted internally.
 * @returns Map keyed by stepId, insertion order = first-seen event order.
 */
export function foldStepChecks(events: readonly LedgerEventInput[]): Map<string, StepCheckFold> {
  const folds = new Map<string, StepCheckFold>();
  const ensure = (stepId: string): StepCheckFold => {
    const existing = folds.get(stepId);
    if (existing) return existing;
    const fresh: StepCheckFold = {
      stepId,
      checkResults: [],
      allPassed: null,
      innerVerdict: null,
      innerFailures: [],
    };
    folds.set(stepId, fresh);
    return fresh;
  };

  for (const ev of orderedLedgerEvents(events)) {
    if (ev.type === "step.checks_evaluated") {
      const parsed = ChecksEvaluatedShape.safeParse(ev.payload);
      if (!parsed.success) continue; // SAFETY: skip foreign/malformed payload
      const fold = ensure(parsed.data.stepId);
      for (const result of parsed.data.results) {
        const check: StepCheckResultInput = {
          checkId: result.checkId,
          kind: result.kind,
          passed: result.passed,
          strict: result.strict,
          detail: result.detail,
        };
        fold.checkResults.push(check);
      }
      fold.allPassed = parsed.data.allPassed;
    } else if (ev.type === "verifier.inner") {
      const parsed = VerifierInnerShape.safeParse(ev.payload);
      if (!parsed.success) continue; // SAFETY: skip foreign/malformed payload
      const fold = ensure(parsed.data.stepId);
      fold.innerVerdict = parsed.data.passed;
      fold.innerFailures = [...parsed.data.failures];
    }
  }
  return folds;
}

/**
 * Deterministic inner-horizon summary over a run's ledger events.
 *
 * Merge rules:
 * - `stepsChecked` counts distinct steps seen in either folded event type.
 * - A step passes when its latest `verifier.inner.passed` is `true`, else
 *   when its latest `checks_evaluated.allPassed` is `true`, else (results
 *   but no verdict field) when every STRICT check passed.
 * - Every failed check (strict or advisory) increments
 *   `failuresByCheckKind[kind]`. `verifier.inner` failure notes on a failed
 *   step are counted under the synthetic kind `"verifier.inner"` so the
 *   notes stay visible to the meta miner without inventing a catalog kind.
 * - `strictFailures` lists blocking failures in event order; inner-verdict
 *   notes appear with `checkId: "inner"` and `kind: "verifier.inner"`.
 *
 * @param events - The run's ledger events (any order; seq-sorted internally).
 * @returns The fold; empty arrays/maps when no check events exist.
 * @example
 * ```ts
 * const summary = summarizeInner(runEvents.map((e) => ({ type: e.type, seq: e.seq, payload: e.payload })));
 * if (!summary.strictFailures.length) stepOk();
 * ```
 */
export function summarizeInner(events: readonly LedgerEventInput[]): InnerSummary {
  const folds = foldStepChecks(events);
  const failuresByCheckKind: Record<string, number> = {};
  const strictFailures: StrictFailure[] = [];
  let stepsChecked = 0;
  let stepsPassed = 0;

  for (const fold of folds.values()) {
    const hasCheckData = fold.checkResults.length > 0;
    const hasInnerData = fold.innerVerdict !== null;
    if (!hasCheckData && !hasInnerData) continue;
    stepsChecked += 1;

    // Count every failed check by kind (advisory failures are signal too).
    for (const result of fold.checkResults) {
      if (result.passed) continue;
      failuresByCheckKind[result.kind] = (failuresByCheckKind[result.kind] ?? 0) + 1;
      if (result.strict) {
        strictFailures.push({
          stepId: fold.stepId,
          checkId: result.checkId,
          kind: result.kind,
          detail: result.detail?.trim() || `check ${result.checkId} (${result.kind}) failed`,
        });
      }
    }

    // Inner-verdict failure notes: only meaningful when the step failed.
    if (fold.innerVerdict === false) {
      for (const note of fold.innerFailures) {
        const detail = note.trim();
        if (!detail) continue;
        failuresByCheckKind["verifier.inner"] = (failuresByCheckKind["verifier.inner"] ?? 0) + 1;
        strictFailures.push({
          stepId: fold.stepId,
          checkId: "inner",
          kind: "verifier.inner",
          detail,
        });
      }
    }

    if (stepPassed(fold)) stepsPassed += 1;
  }

  return { stepsChecked, stepsPassed, failuresByCheckKind, strictFailures };
}

/**
 * The final verdict for one step fold: latest `verifier.inner` wins, then
 * `allPassed`, then a strict-only recomputation over accumulated results.
 */
function stepPassed(fold: StepCheckFold): boolean {
  if (fold.innerVerdict !== null) return fold.innerVerdict;
  if (fold.allPassed !== null) return fold.allPassed;
  if (fold.checkResults.length === 0) return false;
  return fold.checkResults.every((r) => r.passed || !r.strict);
}

/** The neutral summary used when no ledger events are available. */
export function emptyInnerSummary(): InnerSummary {
  return { stepsChecked: 0, stepsPassed: 0, failuresByCheckKind: {}, strictFailures: [] };
}

/**
 * Render strict failures as one-line evidence strings for prompts and events:
 * `s:<stepId> <checkId> <kind> FAILED: <detail>`.
 *
 * @param summary - Folded inner summary.
 * @param limit - Max lines (default 20); a final marker names the cut.
 */
export function strictFailureLines(summary: InnerSummary, limit = 20): string[] {
  const lines: string[] = [];
  for (const failure of summary.strictFailures) {
    lines.push(`s:${failure.stepId} ${failure.checkId} ${failure.kind} FAILED: ${failure.detail}`);
    if (lines.length >= limit) {
      lines.push(`[… ${summary.strictFailures.length - lines.length} more strict failures]`);
      break;
    }
  }
  return lines;
}

/**
 * Distinct check kinds with at least one failure, most-frequent first.
 * Used by the meta miner to pick check-proposal templates.
 */
export function failedCheckKinds(summary: InnerSummary): Array<{ kind: string; count: number }> {
  return Object.entries(summary.failuresByCheckKind)
    .map(([kind, count]) => ({ kind, count }))
    .sort((a, b) => b.count - a.count || (a.kind < b.kind ? -1 : 1));
}

/**
 * Whether a step earned a passing STRICT check: at least one strict check
 * passed AND no strict check failed (deny-by-default: advisory-only steps
 * never count as verified).
 *
 * @param fold - The step's fold, or `undefined` when the step produced no
 *               check events at all (caller decides what that means).
 * @returns `null` when there is no data at all; otherwise the verdict.
 */
export function strictCheckStatus(fold: StepCheckFold | undefined): boolean | null {
  if (!fold) return null;
  if (fold.checkResults.length === 0) return fold.innerVerdict ?? false;
  const anyStrictPassed = fold.checkResults.some((r) => r.strict && r.passed);
  const anyStrictFailed = fold.checkResults.some((r) => r.strict && !r.passed);
  if (anyStrictPassed && !anyStrictFailed) return true;
  if (fold.innerVerdict === true && !anyStrictFailed) return fold.innerVerdict;
  return false;
}

// ---------------------------------------------------------------------------
// InnerVerifier — the executor-facing surface
// ---------------------------------------------------------------------------

/**
 * The inner horizon as an object: folds ledgers into summaries and provides
 * the validated entry point the executor uses to record a per-step
 * `verifier.inner` event through the injected callbacks.
 */
export class InnerVerifier {
  private readonly deps: Pick<VerifierDeps, "events"> | undefined;

  /** @param deps - Optional deps; only the event callbacks are used. */
  constructor(deps?: VerifierDeps) {
    this.deps = deps;
  }

  /** Standalone-fold delegate (see {@link summarizeInner}). */
  summarize(events: readonly LedgerEventInput[]): InnerSummary {
    return summarizeInner(events);
  }

  /**
   * Build the exact `verifier.inner` payload for a step and emit it through
   * `deps.events.onInner`. The payload is validated against the local shape
   * mirror BEFORE forwarding so a malformed verdict can never reach (and be
   * rejected by) the ledger.
   *
   * @param stepId - The step the verdict belongs to.
   * @param passed - Final inner verdict for the step.
   * @param failures - Human/actionable failure notes (only when failed).
   * @returns The payload that was emitted.
   * @throws {ValidationError} When the assembled payload fails shape
   *         validation — a programmer error in the caller.
   */
  recordStep(stepId: string, passed: boolean, failures: readonly string[] = []): VerifierInnerPayload {
    const payload: VerifierInnerPayload = { stepId, passed, failures: [...failures] };
    const parsed = VerifierInnerShape.safeParse(payload);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      throw new ValidationError(
        "verifier.inner_payload_invalid",
        `Invalid verifier.inner payload for step ${stepId}: ${issues}`,
        { stepId, passed, failureCount: failures.length },
      );
    }
    this.deps?.events?.onInner?.(payload);
    return payload;
  }
}

// ---------------------------------------------------------------------------
// Dashboard helpers
// ---------------------------------------------------------------------------

/**
 * The inner-horizon pass rate: stepsPassed/stepsChecked rounded to 4
 * decimals, 0 when nothing was checked (dashboards render "—").
 *
 * @param summary - Folded inner summary.
 */
export function innerPassRate(summary: InnerSummary): number {
  if (summary.stepsChecked === 0) return 0;
  return Math.round((summary.stepsPassed / summary.stepsChecked) * 10_000) / 10_000;
}

/**
 * Distinct step ids carrying at least one strict failure, in first-seen
 * order — the "which steps need attention" list for the trace console and
 * the replanner's failure context (Spec §6.6: failures are kept in context).
 *
 * @param summary - Folded inner summary.
 */
export function stepIdsWithFailures(summary: InnerSummary): string[] {
  const ids: string[] = [];
  for (const failure of summary.strictFailures) {
    if (!ids.includes(failure.stepId)) ids.push(failure.stepId);
  }
  return ids;
}
