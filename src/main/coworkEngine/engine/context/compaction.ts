/**
 * Compaction — summarize the past, keep the working set (Spec §3.3 / F3).
 *
 * When the assembled prompt crosses `runConfig.compactionThresholdRatio`
 * (default 0.75) of the context window, the engine compresses older
 * history into a summary line and keeps a working set:
 *
 * - the last 12 history lines (recency),
 * - everything after the last compaction cutoff (freshness),
 * - failure notes and corrections, ALWAYS (the "keep failures" rule).
 *
 * The summary is produced by the SMALL model class through the gateway
 * (U5 economics: cheap compression, expensive attention). The next
 * assembly then renders `[stable prefix] [summary line] [working set]
 * [todo.md]`.
 *
 * Anti-thrash (the Work lesson): compaction is attempted at most
 * `maxCompactionAttempts` (default 3) times per run. Past that — or when
 * there is nothing left to summarize — `maybeCompact` returns
 * `{ compacted: false, thrash: true }` and the caller MUST surface it via
 * {@link raiseThrash}: the run pauses and asks the user to narrow scope
 * rather than looping silently between compact and overflow.
 *
 * Compaction is an EVENT like any other: the runtime appends
 * `context.compacted` to the ledger, and the history projection handed to
 * the next assembly is `[summaryLine, ...workingSet]`. The ledger itself
 * stays append-only and complete — only the prompt-facing VIEW shrinks.
 */

import { z } from "zod";
import { CompactionThrashError, ValidationError } from "../shared/errors";
import { contentFingerprint } from "../shared/json";
import type { ModelCallResponse } from "../shared/gateway";
import type { RunConfig } from "../shared/run";
import {
  type HistoryLine,
  type HistoryRenderer,
  DEFAULT_HISTORY_RENDERER,
  historyLine,
  historyTokens,
  selectWorkingSet,
  sortHistory,
  WORKING_SET_RECENT_LINES,
} from "./history";
import type {
  AssembledPrompt,
  CompactionOutcome,
  CompactionState,
  ContextDeps,
  ContextInput,
  DegradationHint,
} from "./types";
import { validateCompactionState, validateContextInput, validateRunConfigForContext } from "./types";
import { cacheGroupFor } from "./assembly";

// ---------------------------------------------------------------------------
// Tunables (documented constants — the runtime never mutates these)
// ---------------------------------------------------------------------------

/** Maximum characters of the summary text produced by the small model. */
export const SUMMARY_MAX_CHARS = 1200;

/** Maximum number of key facts extracted alongside the summary. */
export const KEY_FACTS_MAX = 8;

/** Maximum characters per key fact (atomic, retrieval-friendly). */
export const KEY_FACT_CHARS = 240;

/** Token budget for the summarization call (output side). */
export const SUMMARY_MAX_TOKENS = 800;

/** Temperature for the summarization call — 0 for reproducible replay. */
export const SUMMARY_TEMPERATURE = 0;

/**
 * Structured-output contract for the summarization call.
 *
 * The gateway validates (and repairs once) against this schema; the
 * compactor additionally clamps defensively AFTER the call so a misbehaving
 * provider can never push oversized bytes into the prompt.
 */
export const CompactionSummarySchema = z.object({
  summary: z
    .string()
    .min(1)
    .max(SUMMARY_MAX_CHARS)
    .describe("Concise prose summary of the compressed history (≤ 1200 chars)"),
  keyFacts: z
    .array(z.string().min(1).max(KEY_FACT_CHARS))
    .max(KEY_FACTS_MAX)
    .default([])
    .describe("Up to 8 short atomic facts worth keeping verbatim"),
});

/** Inferred shape of {@link CompactionSummarySchema}. */
export type CompactionSummary = z.infer<typeof CompactionSummarySchema>;

/**
 * System prompt for the summarization call.
 *
 * Mirrors the spec task text ("Compress agent history into key facts,
 * decisions, and open items") with explicit keep/drop guidance and the
 * keep-failure emphasis.
 */
export const COMPACTION_SUMMARY_SYSTEM_PROMPT = [
  "You are the context compactor for an autonomous agent run.",
  "Compress the given agent history (oldest first) into a concise summary the agent can continue from.",
  "Preserve: the user's goal, decisions made and why, open items and pending steps, failure causes, and correction instructions.",
  "Drop: verbose tool output, redundant intermediate steps, and resolved details that no longer matter.",
  `Output JSON: { "summary": string (max ${SUMMARY_MAX_CHARS} chars, plain prose), "keyFacts": string[] (max ${KEY_FACTS_MAX} short atomic facts) }.`,
  "Never invent facts that are not in the history.",
].join(" ");

// ---------------------------------------------------------------------------
// Outcome helpers
// ---------------------------------------------------------------------------

/**
 * Build the history-line text for a compaction summary: the prose summary
 * plus, when present, the key facts appended as one `Key facts:` clause.
 *
 * The renderer gives compaction lines an expanded digest budget (see
 * history.ts `SUMMARY_LINE_CHARS`) so this text is what the model actually
 * sees — the key facts ride along in the same line, keeping the projection
 * one-event-per-line.
 *
 * @param summary - prose summary (already clamped).
 * @param keyFacts - clamped key facts.
 * @returns the single-line summary text.
 */
export function buildSummaryText(summary: string, keyFacts: readonly string[]): string {
  const trimmed = summary.trim();
  if (keyFacts.length === 0) return trimmed;
  return `${trimmed} Key facts: ${keyFacts.join("; ")}.`;
}

/**
 * Clamp a raw model summary defensively.
 *
 * The gateway already validated against {@link CompactionSummarySchema};
 * this second line of defense guards against gateway misconfiguration
 * (e.g. a provider adapter that skips validation) — oversized summaries
 * would silently blow the very budget compaction is trying to save.
 *
 * @param raw - the model output.
 * @returns a clamped, non-empty summary + key facts.
 */
export function clampSummary(raw: CompactionSummary): CompactionSummary {
  const summary = raw.summary.trim().slice(0, SUMMARY_MAX_CHARS);
  const keyFacts = raw.keyFacts
    .map((fact) => fact.trim().slice(0, KEY_FACT_CHARS))
    .filter((fact) => fact.length > 0)
    .slice(0, KEY_FACTS_MAX);
  return { summary: summary.length > 0 ? summary : "(empty summary)", keyFacts };
}

/** Internal result of the gateway summarization call. */
type SummaryCallResult =
  | { ok: true; summary: CompactionSummary; usage: { inputTokens: number; outputTokens: number; costUsd: number } }
  | { ok: false; failure: { kind: string; message: string } };

// ---------------------------------------------------------------------------
// Pre-flight simulation
// ---------------------------------------------------------------------------

/**
 * Assumed token cost of the summary line the small model will produce
 * (defense-bound estimate: the schema caps prose at 1200 chars ≈ 300
 * tokens, key facts add ~150 — 450 bounds it safely).
 */
export const ESTIMATED_SUMMARY_LINE_TOKENS = 450;

/** A compaction is "futile" when it would recover less than this fraction of the overage. */
export const FUTILITY_FLOOR_RATIO = 0.1;

/** Result of a token-level compaction simulation (no model call). */
export interface CompactionSimulation {
  /** Lines that would be summarized away. */
  summarizable: HistoryLine[];
  /** Lines that would survive in the working set. */
  workingSet: HistoryLine[];
  /** Highest summarized seq (the future cutoff). */
  cutoffEventSeq: number;
  /** Estimated tokens freed = summarizable tokens − summary line cost. */
  savedTokensEstimate: number;
  /** Estimated conversation tokens after compaction. */
  projectedConversationTokens: number;
  /** True when even a perfect summary cannot meaningfully shrink the view. */
  futile: boolean;
}

/**
 * Simulate a compaction at the token level — NO model call.
 *
 * Used by `maybeCompact` as a pre-flight guard (skip provably pointless
 * summarization — every avoided small-model call is real money and real
 * latency), by the engine tick's dry-run mode, and by dashboards that
 * preview "what compaction would do".
 *
 * Futile = the estimated savings recover less than
 * {@link FUTILITY_FLOOR_RATIO} of the amount the prompt is OVER the
 * threshold target (threshold × window). A futile compaction would burn
 * an attempt without bringing the run under the line — surfacing it early
 * (thrash) is strictly better than three wasted calls.
 *
 * @param history - the current history projection.
 * @param config - run config (window + threshold).
 * @param promptTokens - current full-prompt token estimate (the overage is
 *   computed against the threshold share of the window).
 * @param options - `recentCount` override (tests).
 * @returns the simulation.
 * @throws {ValidationError} on malformed config.
 */
export function simulateCompaction(
  history: readonly HistoryLine[],
  config: RunConfig,
  promptTokens: number,
  options: { recentCount?: number } = {},
): CompactionSimulation {
  validateRunConfigForContext(config);
  if (!Number.isInteger(promptTokens) || promptTokens < 0) {
    throw new ValidationError("context.invalid_input", "promptTokens must be a non-negative integer", {
      promptTokens,
    });
  }
  const sorted = sortHistory(history);
  const workingSet = selectWorkingSet(sorted, {
    recentCount: options.recentCount ?? WORKING_SET_RECENT_LINES,
  });
  const keptSeqs = new Set(workingSet.map((line) => line.seq));
  const summarizable = sorted.filter((line) => !keptSeqs.has(line.seq));
  const cutoffEventSeq = summarizable.length > 0 ? summarizable[summarizable.length - 1]!.seq : 0;
  const savedTokensEstimate = Math.max(
    0,
    historyTokens(summarizable) - ESTIMATED_SUMMARY_LINE_TOKENS,
  );
  const projectedConversationTokens = historyTokens(workingSet) + ESTIMATED_SUMMARY_LINE_TOKENS;
  const target = config.contextWindowTokens * config.compactionThresholdRatio;
  const overage = Math.max(0, promptTokens - target);
  const futile =
    summarizable.length === 0 ||
    (overage > 0 && savedTokensEstimate < overage * FUTILITY_FLOOR_RATIO);
  return {
    summarizable,
    workingSet,
    cutoffEventSeq,
    savedTokensEstimate,
    projectedConversationTokens,
    futile,
  };
}

// ---------------------------------------------------------------------------
// The compactor
// ---------------------------------------------------------------------------

/**
 * The compaction engine for one composition root.
 *
 * Stateless across runs (all per-run data arrives in the arguments), so a
 * single instance serves the whole process. The summarization call goes
 * through the injected gateway with `modelClass: "small"`, `task:
 * "summarize"`, temperature 0 and a deterministic idempotency key — a
 * replayed run re-uses the recorded output and never re-bills.
 */
export class Compactor {
  private readonly deps: ContextDeps;
  private readonly renderer: HistoryRenderer;

  constructor(deps: ContextDeps, options: { renderer?: HistoryRenderer } = {}) {
    this.deps = deps;
    this.renderer = options.renderer ?? DEFAULT_HISTORY_RENDERER;
  }

  /**
   * Evaluate and (when warranted) perform one compaction.
   *
   * Decision tree, in order:
   * 1. **Below threshold** — `ratio < config.compactionThresholdRatio`:
   *    return `{ compacted: false, reason: "below_threshold" }`. No model
   *    call, no event.
   * 2. **Anti-thrash** — `compactionAttempts >= config.maxCompactionAttempts`:
   *    return `{ compacted: false, thrash: true, reason: "attempts_exhausted" }`.
   *    The caller MUST raise via {@link raiseThrash}.
   * 3. **Pre-flight simulation** (token-level, no model): when nothing is
   *    summarizable → `{ thrash: true, reason: "nothing_to_summarize" }`;
   *    when the projected savings cannot recover a meaningful share of the
   *    overage → `{ thrash: true, reason: "futile" }` (skip the pointless
   *    small-model call — economics U5).
   * 4. **Dry run** (when `options.dryRun`) — stop here and return
   *    `{ compacted: false, reason: "dry_run", wouldCompact: true }` with
   *    the simulation attached; no model call, no event.
   * 5. **Summarize** — one small-model call (Spec §3.3). On operational
   *    failure return `{ compacted: false, reason: "summary_failed",
   *    failure }` (expected failure as a value — the caller retries the
   *    tick or degrades; it does NOT throw).
   * 6. **Commit** — build the summary line (seq = `input.seq + 1`, which
   *    the runtime MUST use when appending the `context.compacted` ledger
   *    event), return the next projection `[summaryLine, ...workingSet]`
   *    sorted ascending by seq (the renderer hoists the summary line to
   *    the head of the conversation block — `[summary] [working set]`),
   *    plus metrics, and emit `context.compacted`.
   *
   * @param state - trigger state (ratio, attempts, config).
   * @param input - the assembly input whose history is being compacted.
   * @param options - `signal` (cooperative cancellation of the summary
   *   call), `dryRun` (decision-only evaluation).
   * @returns the outcome; never throws for operational failures.
   * @throws {ValidationError} on malformed state/input or runId mismatch.
   */
  async maybeCompact(
    state: CompactionState,
    input: ContextInput,
    options: { signal?: AbortSignal; dryRun?: boolean } = {},
  ): Promise<CompactionOutcome> {
    validateCompactionState(state);
    validateContextInput(input);
    if (state.runId !== input.runId) {
      throw new ValidationError(
        "context.invalid_input",
        "CompactionState.runId must match ContextInput.runId (one run per compaction)",
        { stateRunId: state.runId, inputRunId: input.runId },
      );
    }

    // (1) Threshold gate.
    if (state.usage.ratio < state.config.compactionThresholdRatio) {
      return {
        compacted: false,
        thrash: false,
        reason: "below_threshold",
      };
    }

    // (2) Anti-thrash gate (Work rule: stop, surface, ask).
    if (state.compactionAttempts >= state.config.maxCompactionAttempts) {
      return {
        compacted: false,
        thrash: true,
        reason: "attempts_exhausted",
      };
    }

    // (3) Pre-flight simulation (token-level; also selects the working set).
    const promptTokens = Math.round(state.usage.ratio * state.config.contextWindowTokens);
    const simulation = simulateCompaction(input.history, state.config, promptTokens, {
      recentCount: WORKING_SET_RECENT_LINES,
    });
    if (simulation.summarizable.length === 0) {
      return {
        compacted: false,
        thrash: true,
        reason: "nothing_to_summarize",
        keptEvents: simulation.workingSet.length,
        savedTokensEstimate: 0,
      };
    }
    if (simulation.futile) {
      // Even a perfect summary cannot recover a meaningful share of the
      // overage — the bloat lives outside the conversation (huge system
      // prompt, always-kept failure notes, oversized memory block). Burn no
      // model calls on it; surface as thrash with degradation hints.
      return {
        compacted: false,
        thrash: true,
        reason: "futile",
        cutoffEventSeq: simulation.cutoffEventSeq,
        keptEvents: simulation.workingSet.length,
        savedTokensEstimate: simulation.savedTokensEstimate,
      };
    }

    // (4) Dry run: the decision is made; report it without executing.
    if (options.dryRun) {
      return {
        compacted: false,
        thrash: false,
        reason: "dry_run",
        wouldCompact: true,
        cutoffEventSeq: simulation.cutoffEventSeq,
        keptEvents: simulation.workingSet.length,
        savedTokensEstimate: simulation.savedTokensEstimate,
      };
    }

    const workingSet = simulation.workingSet;
    const toSummarize = simulation.summarizable;
    const cutoffEventSeq = simulation.cutoffEventSeq;

    // (5) Summarize through the small model.
    const call = await this.summarize(state, input, toSummarize, cutoffEventSeq, options.signal);
    if (!call.ok) {
      return {
        compacted: false,
        thrash: false,
        reason: "summary_failed",
        failure: call.failure,
      };
    }

    // (6) Commit: summary line + next projection + metrics + event.
    const summaryText = buildSummaryText(call.summary.summary, call.summary.keyFacts);
    const summaryLine = historyLine({
      // WHY input.seq + 1: the runtime appends the context.compacted event
      // as the very next ledger entry after the seq this input reflects.
      seq: input.seq + 1,
      kind: "compaction",
      text: summaryText,
      refSeq: cutoffEventSeq,
    });
    const nextHistory = sortHistory([summaryLine, ...workingSet]);
    const summaryDigest = contentFingerprint({
      summary: call.summary.summary,
      keyFacts: call.summary.keyFacts,
    });
    const savedTokensEstimate = Math.max(0, historyTokens(toSummarize) - summaryLine.tokens);
    const outcome: CompactionOutcome = {
      compacted: true,
      thrash: false,
      reason: "compacted",
      summaryDigest,
      cutoffEventSeq,
      keptFromSeq: workingSet.length > 0 ? workingSet[0]!.seq : cutoffEventSeq,
      keptEvents: workingSet.length,
      savedTokensEstimate,
      summaryLine,
      nextHistory,
      usage: call.usage,
    };
    this.deps.events?.compacted?.({
      summaryDigest,
      cutoffEventSeq,
      keptEvents: workingSet.length,
      savedTokensEstimate,
    });
    return outcome;
  }

  /**
   * Perform the small-model summarization call.
   *
   * Deterministic idempotency key (`compact:<runId>:<cutoff>:<attempts>`)
   * makes retries safe and replay free. Failure kinds mirror the gateway's
   * `ModelCallFailure` discriminated union.
   *
   * @param state - trigger state (for keys + audit).
   * @param input - assembly input (for the cache group).
   * @param lines - the lines to compress.
   * @param cutoff - the cutoff seq (for the idempotency key).
   * @returns parsed summary + usage, or the structured failure.
   */
  private async summarize(
    state: CompactionState,
    input: ContextInput,
    lines: readonly HistoryLine[],
    cutoff: number,
    signal?: AbortSignal,
  ): Promise<SummaryCallResult> {
    const serialized = this.renderer.serializeForSummary(lines);
    const result = await this.deps.gateway.call({
      modelClass: "small",
      task: "summarize",
      messages: [
        { role: "system", content: COMPACTION_SUMMARY_SYSTEM_PROMPT },
        { role: "user", content: serialized },
      ],
      schema: CompactionSummarySchema,
      maxTokens: SUMMARY_MAX_TOKENS,
      temperature: SUMMARY_TEMPERATURE,
      cacheGroup: `${cacheGroupFor(input.runId)}:compact`,
      idempotencyKey: `compact:${input.runId}:${cutoff}:${state.compactionAttempts}`,
      note: "context compaction summary (Spec §3.3)",
      signal,
    });
    if (!result.ok) {
      return { ok: false, failure: { kind: result.failure.kind, message: result.failure.message } };
    }
    const response: ModelCallResponse<CompactionSummary> = result.response;
    return {
      ok: true,
      summary: clampSummary(response.output),
      usage: {
        inputTokens: response.usage.inputTokens,
        outputTokens: response.usage.outputTokens,
        costUsd: response.usage.costUsd,
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Thrash surfacing
// ---------------------------------------------------------------------------

/** Context passed to {@link raiseThrash} for a structured error. */
export interface ThrashContext {
  /** Run identity. */
  runId: string;
  /** Attempts already spent (including the refused one). */
  attempts: number;
  /** Configured attempt budget. */
  maxAttempts: number;
  /** Fill ratio that triggered the check. */
  ratio: number;
  /** Configured compaction threshold. */
  threshold: number;
}

/**
 * Raise {@link CompactionThrashError} for a thrashing compaction outcome.
 *
 * The anti-thrash contract (Spec §3.3): when compaction cannot keep the run
 * under the context window, the engine does NOT loop — it throws, the
 * runtime transitions the run to `paused`/`failed` and asks the user to
 * narrow scope. The economics governor may intercept this error for
 * graceful degradation (smaller memory block, earlier summarization)
 * before it reaches the user.
 *
 * @param outcome - the thrashing outcome (`thrash === true`).
 * @param context - run-level context for the error details.
 * @throws {CompactionThrashError} always (return type `never`).
 */
export function raiseThrash(outcome: CompactionOutcome, context: ThrashContext): never {
  if (!outcome.thrash) {
    throw new ValidationError(
      "context.invalid_input",
      "raiseThrash called with a non-thrashing outcome",
      { reason: outcome.reason },
    );
  }
  throw new CompactionThrashError(
    `Context compaction cannot keep run "${context.runId}" under the context window ` +
      `(reason: ${outcome.reason}; attempts ${context.attempts}/${context.maxAttempts}; ` +
      `fill ratio ${context.ratio} ≥ threshold ${context.threshold})`,
    {
      runId: context.runId,
      reason: outcome.reason,
      attempts: context.attempts,
      maxAttempts: context.maxAttempts,
      ratio: context.ratio,
      threshold: context.threshold,
    },
  );
}

/**
 * Standalone one-shot compaction (transient Compactor).
 *
 * Prefer a shared {@link Compactor} in the runtime; this exists for tests
 * and for tooling that needs a single decision without wiring.
 *
 * @param deps - dependencies (gateway, clock, optional events).
 * @param state - trigger state.
 * @param input - assembly input.
 * @param options - `signal`, `dryRun` (see {@link Compactor.maybeCompact}).
 */
export async function maybeCompact(
  deps: ContextDeps,
  state: CompactionState,
  input: ContextInput,
  options: { signal?: AbortSignal; dryRun?: boolean } = {},
): Promise<CompactionOutcome> {
  return new Compactor(deps).maybeCompact(state, input, options);
}

// ---------------------------------------------------------------------------
// Degradation hints (economics-governor integration)
// ---------------------------------------------------------------------------

/**
 * Suggest degradation steps for a thrashing or oversized prompt.
 *
 * Ordered cheapest-first (deterministic): shrink the memory block, slim the
 * tool surface, drop the skills block, then pause-and-ask. The economics
 * governor (U5 graceful degradation) consumes these BEFORE surfacing the
 * error to the user; each hint's estimate is rough on purpose — the
 * governor re-measures after applying one.
 *
 * @param prompt - the current assembled prompt (section sizes drive the
 *   estimates).
 * @returns ordered hints; empty when the prompt fits comfortably.
 */
export function degradationHints(prompt: AssembledPrompt): DegradationHint[] {
  const hints: DegradationHint[] = [];
  const byName = new Map(prompt.sections.map((section) => [section.name, section]));
  const memory = byName.get("memory");
  if (memory && memory.tokens > 0) {
    hints.push({
      action: "reduce_memory_k",
      reason: "retrieve fewer memory records per turn (smaller k) or skip memory this turn",
      savedTokensEstimate: Math.floor(memory.tokens / 2),
    });
  }
  const tools = byName.get("tools");
  if (tools && tools.tokens > 400) {
    hints.push({
      action: "mask_tool_surface",
      reason: "mask the tool digest to the current step's tools",
      savedTokensEstimate: Math.floor(tools.tokens / 2),
    });
  }
  const skills = byName.get("skills");
  if (skills && skills.tokens > 0) {
    hints.push({
      action: "drop_skills_block",
      reason: "skip the skills block this turn (skills re-load on demand)",
      savedTokensEstimate: skills.tokens,
    });
  }
  hints.push({
    action: "pause_and_ask",
    reason: "pause the run and ask the user to narrow scope (Work anti-thrash endpoint)",
    savedTokensEstimate: 0,
  });
  return hints;
}

/**
 * Estimate the post-compaction token footprint of a projection — used by
 * the engine tick to decide whether ONE re-assembly suffices or the next
 * tick will fire again (and by dashboards to show compaction savings).
 *
 * @param summaryLine - the compaction summary line.
 * @param workingSet - the kept lines.
 * @returns token estimate of `[summaryLine, ...workingSet]`.
 */
export function estimateProjectionTokens(
  summaryLine: HistoryLine,
  workingSet: readonly HistoryLine[],
): number {
  return summaryLine.tokens + historyTokens(workingSet);
}

/**
 * Sanity-check helper used after compaction in tests/CI: the re-assembled
 * prompt must be strictly smaller in history tokens than the pre-compaction
 * one, otherwise compaction is a no-op pessimization.
 *
 * @param beforeTokens - history tokens before compaction.
 * @param afterTokens - history tokens after compaction.
 * @returns true when compaction actually saved tokens.
 */
export function compactionSavedTokens(beforeTokens: number, afterTokens: number): boolean {
  return afterTokens < beforeTokens;
}

/** Re-exported for convenience of the barrel surface (see history.ts). */
export { WORKING_SET_RECENT_LINES } from "./history";
