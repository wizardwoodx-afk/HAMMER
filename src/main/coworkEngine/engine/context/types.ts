/**
 * Context Engine contracts — the F3 type surface (Spec §3.3).
 *
 * The context engine owns everything the model sees: the stable-prefix
 * assembly layout, the append-only history projection, compaction state, and
 * budget band tracking. This file centralizes the cross-file contracts so
 * `assembly`, `history`, `compaction`, `budget` and `createContextEngine`
 * share one vocabulary; it also carries the defensive validation every
 * entry point runs before touching model-visible bytes.
 *
 * Design invariants (Spec §3.3, binding for every file in this module):
 * - The section order is fixed: system → tools → skills → memory →
 *   conversation → todo. Never place timestamps or per-turn variables at the
 *   head of the prompt; they invalidate provider KV-caches from byte one.
 * - History is append-only. Corrections are new lines that reference old
 *   ones; nothing is ever edited in place.
 * - Everything serialized into a prompt is deterministic: the same input
 *   produces byte-identical output on every machine (replay depends on it).
 */

import { ValidationError } from "../shared/errors";
import type { IGateway } from "../shared/gateway";
import type { RunConfig } from "../shared/run";
import type { EventPayloadMap } from "../events/schema";
import type { HistoryLine } from "./history";

// ---------------------------------------------------------------------------
// Clock
// ---------------------------------------------------------------------------

/**
 * Injectable time source returning ISO-8601 UTC strings.
 *
 * CONVENTIONS §5: the engine never calls `Date.now()` directly; the
 * composition shell injects `host.time.nowIso` (or a fixed clock in replay
 * and tests). The context engine uses the clock ONLY for non-prompt
 * bookkeeping (event emission context, diagnostics) — never inside the
 * assembled prompt text, which must stay byte-deterministic.
 */
export type Clock = () => string;

// ---------------------------------------------------------------------------
// Event callbacks (payload shapes match src/events/schema.ts exactly)
// ---------------------------------------------------------------------------

/**
 * Sink callbacks for the three context.* events.
 *
 * Each callback receives the EXACT payload shape declared in the event
 * catalog (`ContextAssembledPayload`, `ContextCompactedPayload`,
 * `ContextBudgetWarningPayload`). The runtime binds these to
 * `EventLedger.append("context.assembled", payload)` and friends; the
 * context engine itself never touches the ledger directly, keeping the
 * module pure and replay-safe.
 */
export interface ContextEvents {
  /**
   * Emitted after every successful assembly with the per-section token
   * breakdown, the cache group, and the prompt digest.
   */
  assembled?: (payload: EventPayloadMap["context.assembled"]) => void;
  /** Emitted after a successful compaction with digest + cutoff metrics. */
  compacted?: (payload: EventPayloadMap["context.compacted"]) => void;
  /** Emitted once per crossed budget band per run (0.75 / 0.85 / 0.95). */
  budget_warning?: (payload: EventPayloadMap["context.budget_warning"]) => void;
}

// ---------------------------------------------------------------------------
// Dependency bundle
// ---------------------------------------------------------------------------

/**
 * Everything the context engine needs from its environment.
 *
 * `gateway` is used exclusively by the Compactor for the small-model
 * summarization call; `clock` for bookkeeping timestamps; `events` for the
 * context.* callbacks. There is deliberately no storage dependency — the
 * runtime owns persistence and hands the engine already-projected history.
 */
export interface ContextDeps {
  /** Model gateway port (Spec §4.1). Used for compaction summaries only. */
  gateway: IGateway;
  /** Injectable clock (see {@link Clock}). */
  clock: Clock;
  /** Optional event sink callbacks; absent means "silent" (tests, dry runs). */
  events?: ContextEvents;
}

// ---------------------------------------------------------------------------
// Prompt sections
// ---------------------------------------------------------------------------

/**
 * Canonical section names, in fixed layout order (Spec §3.3).
 *
 * The order IS the contract: immutable head first (system), stable config
 * next (tools, skills), slow-changing memory after that, the append-only
 * conversation in the middle, and the recited todo.md at the tail. The
 * assembler renders exactly these sections in exactly this order — CI
 * asserts per-turn diffs never touch anything before `conversation`.
 */
export type ContextSectionName = "system" | "tools" | "skills" | "memory" | "conversation" | "todo";

/** One rendered prompt section: its text, its token estimate, its name. */
export interface ContextSection {
  /** Section identity; one of the fixed layout names. */
  name: ContextSectionName;
  /** Token estimate for the rendered section (banner + body). */
  tokens: number;
  /** The rendered bytes of this section, banner included. */
  text: string;
}

/**
 * The assembled prompt — the single object the runtime hands to the gateway.
 *
 * `text` is byte-deterministic for a given input: no timestamps, no random
 * ids, no map-order leakage. `promptDigest` is a cheap content fingerprint
 * over that text, used for cache-prefix assertions and event payloads.
 */
export interface AssembledPrompt {
  /** Full prompt text: sections joined with fixed separators. */
  text: string;
  /**
   * Token estimate for the full text. May differ from the section sum —
   * token estimation is not additive; both numbers are deterministic.
   */
  tokens: number;
  /** Sections in layout order, each with its own token estimate. */
  sections: ContextSection[];
  /** Stable prefix identity: `"run:<runId>"` — all calls of one run share it. */
  cacheGroup: string;
  /** Cheap deterministic digest of the prompt text (13 hex chars). */
  promptDigest: string;
  /** Highest ledger event seq included in this assembly (audit pointer). */
  includedEventSeq: number;
}

// ---------------------------------------------------------------------------
// Assembly input
// ---------------------------------------------------------------------------

/**
 * Per-turn input for one assembly.
 *
 * The runtime builds this from the run state: the system prompt and tool
 * digest are (ideally) identical every turn; `memoryBlock`/`skillsBlock`
 * change rarely; `history` grows append-only; `todoMd` is recited fresh
 * every turn. `seq` is the ledger seq of the newest event reflected in the
 * input — it lands in {@link AssembledPrompt.includedEventSeq} so the trace
 * can pin every model call to an exact event-log position.
 */
export interface ContextInput {
  /** Immutable system prompt. Must be byte-identical across a run's turns. */
  systemPrompt: string;
  /** Rendered tool digest (see context/hygiene.ts `toolDigestText`). */
  toolDigest: string;
  /** Memory block text (see memory/retrieval.ts `renderMemoryBlock`). Empty string when no memories matched. */
  memoryBlock: string;
  /** Skills block text. Empty string when no skills are loaded. */
  skillsBlock: string;
  /** Append-only history projection (ledger lines, possibly post-compaction). */
  history: HistoryLine[];
  /** Current todo.md contents — recited verbatim at the prompt tail. */
  todoMd: string;
  /** Run configuration (context window, compaction thresholds). */
  runConfig: RunConfig;
  /** Run identity; feeds `cacheGroup`. */
  runId: string;
  /** Ledger seq of the newest event included in this input (≥ 0). */
  seq: number;
}

// ---------------------------------------------------------------------------
// Budget usage
// ---------------------------------------------------------------------------

/** Prompt-token usage against the configured context window. */
export interface ContextUsage {
  /** Estimated tokens in the assembled prompt. */
  spentTokens: number;
  /** Configured window (`runConfig.contextWindowTokens`). */
  maxTokens: number;
  /** `spentTokens / maxTokens`, rounded to 4 decimals. */
  ratio: number;
}

/** Input shape for `ContextBudgetWatcher.check` (see budget.ts). */
export interface ContextUsageInput {
  /** Run identity for once-per-band emission tracking. */
  runId: string;
  /** Estimated prompt tokens this turn. */
  spentTokens: number;
  /** Context window in tokens (must be > 0). */
  maxTokens: number;
  /**
   * Warn threshold ratio; defaults to {@link DEFAULT_WARN_RATIO} and is
   * clamped to [0.1, 1]. Bands are derived from it (see budget.ts).
   */
  warnAtRatio?: number;
}

/** Default budget warn ratio — matches `BudgetSchema.warnAtRatio` (§4.1). */
export const DEFAULT_WARN_RATIO = 0.75;

// ---------------------------------------------------------------------------
// Compaction contracts
// ---------------------------------------------------------------------------

/**
 * Compaction trigger state, computed by the engine tick from the assembled
 * prompt. `usage.ratio` is the post-assembly fill ratio of the context
 * window; `compactionAttempts` is the run-wide attempt counter persisted by
 * the runtime across ticks (the anti-thrash budget).
 */
export interface CompactionState {
  /** Run identity. */
  runId: string;
  /** Fill ratio that triggered the compaction check. */
  usage: { ratio: number };
  /** Attempts already spent this run (0 on the first try). */
  compactionAttempts: number;
  /** Run config: threshold ratio + max attempts. */
  config: RunConfig;
}

/**
 * Why a compaction outcome happened — every branch of `maybeCompact` sets
 * one, so the trace explains itself without guessing from booleans.
 */
export type CompactionReason =
  | "below_threshold"
  | "attempts_exhausted"
  | "nothing_to_summarize"
  | "futile"
  | "dry_run"
  | "summary_failed"
  | "compacted";

/** Result of one `maybeCompact` evaluation. */
export interface CompactionOutcome {
  /** True when a summary was produced and history was re-projected. */
  compacted: boolean;
  /**
   * True when compaction cannot help (attempts exhausted or nothing left to
   * summarize). The caller MUST surface this via `raiseThrash` — the
   * Work anti-thrash rule: stop and ask, never loop silently.
   */
  thrash: boolean;
  /** Machine-readable branch explanation (see {@link CompactionReason}). */
  reason: CompactionReason;
  /** Digest of the summary (present when `compacted`). */
  summaryDigest?: string;
  /** Highest summarized event seq — the cutoff (present when `compacted`). */
  cutoffEventSeq?: number;
  /** Lowest kept event seq (present when `compacted`). */
  keptFromSeq?: number;
  /** Number of lines in the working set (present when `compacted`). */
  keptEvents?: number;
  /** Estimated tokens freed (present when `compacted`). */
  savedTokensEstimate?: number;
  /** The compaction history line to append (present when `compacted`). */
  summaryLine?: HistoryLine;
  /**
   * The next history projection: `[summaryLine, ...workingSet]` sorted
   * ascending by seq (the renderer hoists the compaction line to the head
   * of the conversation block). The runtime replaces its in-memory
   * projection with this and persists the ledger event; the full log stays
   * append-only — only the VIEW is re-projected.
   */
  nextHistory?: HistoryLine[];
  /** Structured failure detail when `reason === "summary_failed"`. */
  failure?: { kind: string; message: string };
  /** Gateway-reported usage of the summarization call (audit). */
  usage?: { inputTokens: number; outputTokens: number; costUsd: number };
  /** True when a dry run decided a real tick WOULD compact (dry runs only). */
  wouldCompact?: boolean;
}

// ---------------------------------------------------------------------------
// Engine tick contracts
// ---------------------------------------------------------------------------

/**
 * Per-run mutable state the engine tick needs from the runtime.
 *
 * Only the compaction attempt counter is engine-visible; everything else
 * (history projection, ledger seq) travels inside {@link ContextInput}. The
 * runtime derives attempts from the event log (`context.compacted` count)
 * so replay reconstructs it exactly.
 */
export interface ContextEngineState {
  /** Compaction attempts already spent this run. */
  compactionAttempts: number;
}

/** Options for one engine tick. */
export interface ContextTickOptions {
  /** Cooperative cancellation — checked before the summarization call. */
  signal?: AbortSignal;
  /**
   * Dry run: evaluate the compaction decision WITHOUT calling the model —
   * the outcome carries the simulation (`reason` reflects the branch the
   * real tick would take; `compacted` stays false). Used by dashboards,
   * CI and the economics governor's pre-flight checks.
   */
  dryRun?: boolean;
}

/** Per-section stability of two consecutive prompts (cache accounting). */
export interface PromptSectionStability {
  /** Section name. */
  name: ContextSectionName;
  /** True when the section bytes are identical between the two prompts. */
  stable: boolean;
  /** Token estimate of this section in the next prompt. */
  tokens: number;
}

/**
 * A cache plan: which sections of the next prompt a provider KV-cache can
 * serve from the previous turn, and the estimated cached input fraction —
 * the number the Economics Governor optimizes (Spec §5.5 U5: cached tokens
 * cost ~1/10 of uncached).
 */
export interface PromptCachePlan {
  /** Per-section stability, in layout order. */
  sections: PromptSectionStability[];
  /** Estimated tokens reusable from the previous prompt (prefix rule). */
  cachedTokensEstimate: number;
  /** Total tokens of the next prompt. */
  totalTokens: number;
  /** `cachedTokensEstimate / totalTokens` (0 when no previous prompt). */
  cacheableRatio: number;
}

/** One actionable degradation step the economics governor may take. */
export interface DegradationHint {
  /** Stable machine id for the action (e.g. `reduce_memory_k`). */
  action: string;
  /** Human explanation shown in the trace/UI. */
  reason: string;
  /** Estimated token recovery when applied. */
  savedTokensEstimate: number;
}

/** Result of one engine tick — the object the runtime acts on per model call. */
export interface ContextTickResult {
  /** The final assembled prompt (post-compaction when compaction fired). */
  prompt: AssembledPrompt;
  /** True when this tick performed a compaction + re-assembly. */
  compacted: boolean;
  /** Final fill ratio of the context window (4-decimal rounding). */
  ratio: number;
  /** True when the final ratio is at/above the warn threshold. */
  warned: boolean;
  /** Updated attempt counter (persist this back into run state). */
  nextAttempts: number;
  /** Post-compaction history projection (present when `compacted`). */
  nextHistory?: HistoryLine[];
  /** The raw compaction outcome for tracing (present when checked). */
  compaction?: CompactionOutcome;
}

// ---------------------------------------------------------------------------
// Section budget allocation
// ---------------------------------------------------------------------------

/**
 * Soft token budgets per section, as FRACTIONS of the context window.
 *
 * Guidance (not hard enforcement — compaction is the hard mechanism): the
 * immutable/stable sections are small by construction, memory stays around
 * the ~500-token top-k block the spec prescribes, and the conversation is
 * expected to fill the remainder. Fractions sum to < 1 deliberately: the
 * slack is the model's OUTPUT budget for the turn.
 */
export interface SectionBudgetAllocation {
  /** Fraction for the system prompt. */
  system: number;
  /** Fraction for the tool digest. */
  tools: number;
  /** Fraction for the skills block. */
  skills: number;
  /** Fraction for the memory block (~500 tokens at a 60k window ≈ 0.008). */
  memory: number;
  /** Fraction for the conversation history. */
  conversation: number;
  /** Fraction for the recited todo.md. */
  todo: number;
}

/** Default allocation for a standard 60k window (see {@link SectionBudgetAllocation}). */
export const DEFAULT_SECTION_BUDGETS: SectionBudgetAllocation = {
  system: 0.05,
  tools: 0.1,
  skills: 0.05,
  memory: 0.01,
  conversation: 0.63,
  todo: 0.01,
};

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** Minimum accepted ledger seq (0 = "no events yet", seqs otherwise ≥ 1). */
const MIN_SEQ = 0;

/** Maximum accepted ledger seq (sanity bound — protects against typos). */
const MAX_SEQ = 10_000_000;

/**
 * Validate a {@link ContextInput} at the trust boundary.
 *
 * Programmer errors (wrong shapes, missing system prompt, non-monotonic
 * history) throw `ValidationError` with code `context.invalid_input` —
 * better to fail loudly before bytes reach a provider than to debug a
 * silently corrupted prompt. Internal callers may trust types; this runs at
 * the runtime boundary and in tests.
 *
 * @param input - the assembly input to check.
 * @throws {ValidationError} when any field is malformed.
 */
export function validateContextInput(input: ContextInput): void {
  if (input === null || typeof input !== "object") {
    throw new ValidationError("context.invalid_input", "ContextInput must be an object", {
      received: String(input),
    });
  }
  if (typeof input.systemPrompt !== "string" || input.systemPrompt.trim().length === 0) {
    throw new ValidationError(
      "context.invalid_input",
      "systemPrompt must be a non-empty string (the immutable prompt head)",
      { systemPromptType: typeof input.systemPrompt },
    );
  }
  for (const field of ["toolDigest", "memoryBlock", "skillsBlock", "todoMd"] as const) {
    const value: unknown = input[field];
    if (typeof value !== "string") {
      throw new ValidationError(
        "context.invalid_input",
        `ContextInput.${field} must be a string (empty is allowed, non-string is not)`,
        { field, receivedType: typeof value },
      );
    }
  }
  if (!Array.isArray(input.history)) {
    throw new ValidationError("context.invalid_input", "history must be an array of HistoryLine", {
      receivedType: typeof input.history,
    });
  }
  for (let i = 0; i < input.history.length; i++) {
    const line = input.history[i]!;
    if (line === null || typeof line !== "object") {
      throw new ValidationError("context.invalid_input", `history[${i}] must be a HistoryLine object`, {
        index: i,
      });
    }
    if (!Number.isInteger(line.seq) || line.seq < MIN_SEQ || line.seq > MAX_SEQ) {
      throw new ValidationError(
        "context.invalid_input",
        `history[${i}].seq must be an integer in [${MIN_SEQ}, ${MAX_SEQ}]`,
        { index: i, seq: line.seq },
      );
    }
    if (typeof line.text !== "string") {
      throw new ValidationError("context.invalid_input", `history[${i}].text must be a string`, {
        index: i,
      });
    }
    if (!Number.isInteger(line.tokens) || line.tokens < 0) {
      throw new ValidationError(
        "context.invalid_input",
        `history[${i}].tokens must be a non-negative integer`,
        { index: i, tokens: line.tokens },
      );
    }
  }
  const ascending = input.history.every((line, i, arr) => i === 0 || arr[i - 1]!.seq < line.seq);
  if (!ascending) {
    throw new ValidationError(
      "context.invalid_input",
      "history must be strictly ascending by seq (append-only invariant)",
      { lines: input.history.length },
    );
  }
  if (typeof input.runId !== "string" || input.runId.trim().length === 0) {
    throw new ValidationError("context.invalid_input", "runId must be a non-empty string", {
      runIdType: typeof input.runId,
    });
  }
  if (!Number.isInteger(input.seq) || input.seq < MIN_SEQ || input.seq > MAX_SEQ) {
    throw new ValidationError(
      "context.invalid_input",
      `seq must be an integer in [${MIN_SEQ}, ${MAX_SEQ}]`,
      { seq: input.seq },
    );
  }
  validateRunConfigForContext(input.runConfig);
}

/**
 * Validate the context-relevant slice of a RunConfig.
 *
 * Full zod validation happened at run creation; this re-checks only the
 * fields the context engine divides by or compares against, so a corrupted
 * projection fails fast instead of producing a divide-by-zero ratio.
 *
 * @param config - run config to check.
 * @throws {ValidationError} when the context fields are out of range.
 */
export function validateRunConfigForContext(config: RunConfig): void {
  if (config === null || typeof config !== "object") {
    throw new ValidationError("context.invalid_input", "runConfig must be a RunConfig object", {
      receivedType: typeof config,
    });
  }
  if (!Number.isInteger(config.contextWindowTokens) || config.contextWindowTokens <= 0) {
    throw new ValidationError(
      "context.invalid_input",
      "runConfig.contextWindowTokens must be a positive integer",
      { contextWindowTokens: config.contextWindowTokens },
    );
  }
  const threshold = config.compactionThresholdRatio;
  if (typeof threshold !== "number" || !Number.isFinite(threshold) || threshold <= 0.5 || threshold > 0.95) {
    // Mirrors RunConfigSchema bounds (0.5–0.95) with a strict lower guard:
    // a threshold at/below 0.5 would compact almost every turn.
    throw new ValidationError(
      "context.invalid_input",
      "runConfig.compactionThresholdRatio must be a number in (0.5, 0.95]",
      { compactionThresholdRatio: threshold },
    );
  }
  if (!Number.isInteger(config.maxCompactionAttempts) || config.maxCompactionAttempts < 1) {
    throw new ValidationError(
      "context.invalid_input",
      "runConfig.maxCompactionAttempts must be an integer ≥ 1",
      { maxCompactionAttempts: config.maxCompactionAttempts },
    );
  }
  const warn = config.budget?.warnAtRatio;
  if (warn !== undefined && (typeof warn !== "number" || warn < 0.1 || warn > 1)) {
    throw new ValidationError(
      "context.invalid_input",
      "runConfig.budget.warnAtRatio must be a number in [0.1, 1] when present",
      { warnAtRatio: warn },
    );
  }
}

/**
 * Validate a {@link CompactionState} before the compactor acts on it.
 *
 * @param state - compaction trigger state.
 * @throws {ValidationError} when the state is malformed (negative attempts,
 *   non-finite ratio, missing run id).
 */
export function validateCompactionState(state: CompactionState): void {
  if (typeof state.runId !== "string" || state.runId.trim().length === 0) {
    throw new ValidationError("context.invalid_input", "CompactionState.runId must be non-empty", {
      runIdType: typeof state.runId,
    });
  }
  const ratio = state.usage?.ratio;
  if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio < 0) {
    throw new ValidationError(
      "context.invalid_input",
      "CompactionState.usage.ratio must be a finite number ≥ 0",
      { ratio },
    );
  }
  if (!Number.isInteger(state.compactionAttempts) || state.compactionAttempts < 0) {
    throw new ValidationError(
      "context.invalid_input",
      "CompactionState.compactionAttempts must be an integer ≥ 0",
      { compactionAttempts: state.compactionAttempts },
    );
  }
  validateRunConfigForContext(state.config);
}

/**
 * Validate a {@link ContextEngineState}.
 *
 * @param state - engine tick state.
 * @throws {ValidationError} when attempts is not a non-negative integer.
 */
export function validateContextEngineState(state: ContextEngineState): void {
  if (state === null || typeof state !== "object") {
    throw new ValidationError(
      "context.invalid_input",
      "ContextEngineState must be an object with compactionAttempts",
      { receivedType: typeof state },
    );
  }
  if (!Number.isInteger(state.compactionAttempts) || state.compactionAttempts < 0) {
    throw new ValidationError(
      "context.invalid_input",
      "ContextEngineState.compactionAttempts must be an integer ≥ 0",
      { compactionAttempts: state.compactionAttempts },
    );
  }
}

/**
 * Round a fill ratio to 4 decimals for stable comparisons and event
 * payloads (floating-point noise must never flip a threshold decision).
 *
 * @param ratio - raw ratio.
 * @returns ratio rounded to 4 decimal places; 0 for non-finite input.
 */
export function roundRatio(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio < 0) return 0;
  return Math.round(ratio * 10_000) / 10_000;
}
