/**
 * Observation hygiene — compact tool results and masked tool surfaces
 * (Spec §3.3 / F3).
 *
 * Two rules from the research base:
 *
 * 1. **Pointer, not blob**: tool outputs enter the prompt as a
 *    compact one-liner — tool name, ok/fail, digest — with a `resultRef`
 *    pointer into the run store where the full output lives. A 40k-token
 *    build log costs ~30 prompt tokens, not the window.
 * 2. **Mask distractions**: the model sees the tools it may use
 *    NOW, not the entire registry — irrelevant tool modes are masked from
 *    the digest. Masking granularity should stay coarse (per plan phase,
 *    not per micro-step) so the tools section — part of the stable prefix —
 *    changes as rarely as possible; use `prefixStabilityIndex` to assert
 *    this in CI.
 */

import { stableStringify } from "../shared/json";
import { clipLines, oneLineDigest, stripAnsi, truncateMiddle } from "../shared/text";
import type { ToolDigestEntry, ToolResult } from "../shared/tool";
import { ValidationError } from "../shared/errors";

// ---------------------------------------------------------------------------
// Observation hygiene
// ---------------------------------------------------------------------------

/** Default token budget for one observation line. */
export const DEFAULT_OBSERVATION_BUDGET_TOKENS = 400;

/** Minimum characters an observation digest may use (never collapse to ""). */
export const MIN_OBSERVATION_CHARS = 40;

/** Maximum characters of the one-line digest suffix in the observation line. */
export const OBSERVATION_DIGEST_CHARS = 200;

/** Maximum lines kept when digesting an object result (log-roller clip). */
export const OBJECT_CLIP_LINES = 40;

/** Characters per token used to convert a token budget into a char budget. */
export const CHARS_PER_TOKEN = 4;

/**
 * The rendered observation: what the executor appends to history/events.
 *
 * `line` is the full compact line (tool + verdict + digest + pointer);
 * `digest` is just the content digest; `resultRef` the run-store pointer
 * (null when the tool did not provide one).
 */
export interface ObservationLine {
  /** Compact one-liner for the history projection. */
  line: string;
  /** Whitespace-collapsed digest of the result payload alone. */
  digest: string;
  /** True when any clipping (chars or lines) was applied. */
  truncated: boolean;
  /** Run-store pointer for the full output; null when unavailable. */
  resultRef: string | null;
}

/**
 * Convert a token budget into a character budget for observation bodies.
 *
 * Inverse of the ~4 chars/token heuristic in `estimateTokens`. Floored at
 * {@link MIN_OBSERVATION_CHARS} so tiny budgets still render something.
 *
 * @param budgetTokens - token budget (≥ 1).
 * @returns character budget.
 */
export function observationCharBudget(budgetTokens: number): number {
  if (!Number.isFinite(budgetTokens) || budgetTokens < 1) {
    throw new ValidationError("context.invalid_input", "budgetTokens must be a number ≥ 1", {
      budgetTokens,
    });
  }
  return Math.max(MIN_OBSERVATION_CHARS, Math.round(budgetTokens * CHARS_PER_TOKEN));
}

/**
 * Reduce an arbitrary result payload to a digestible single string.
 *
 * - strings: ANSI-stripped, middle-truncated to the char budget (heads
 *   carry declarations, tails carry exit codes and results);
 * - objects/arrays: stable-stringified (deterministic key order), rolled to
 *   {@link OBJECT_CLIP_LINES} lines, then middle-truncated;
 * - `undefined`/`null`: fixed placeholders.
 *
 * @param value - the raw result payload.
 * @param charBudget - maximum characters of the returned text.
 * @returns the digestible text plus whether clipping happened.
 */
export function digestObservationText(
  value: unknown,
  charBudget: number,
): { text: string; truncated: boolean } {
  if (typeof value === "string") {
    const cleaned = stripAnsi(value);
    const result = truncateMiddle(cleaned, charBudget);
    return { text: result.text, truncated: result.clipped };
  }
  if (value === undefined || value === null) {
    return { text: "(no output)", truncated: false };
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return { text: String(value), truncated: false };
  }
  // Objects and arrays: deterministic serialization, then a log-roll clip.
  const serialized = stableStringify(value);
  const rolled = clipLines(serialized, OBJECT_CLIP_LINES);
  const truncated = truncateMiddle(rolled.text, charBudget);
  return { text: truncated.text, truncated: rolled.clipped || truncated.clipped };
}

/**
 * Render the compact observation line for one tool result.
 *
 * Format (deterministic):
 *
 * ```
 * <tool> ok: <digest> [full: <resultRef>]
 * <tool> FAIL: <digest> [full: <resultRef>]
 * ```
 *
 * The pointer suffix ALWAYS appears when the tool provided a `fullOutputRef`
 * — even when nothing was truncated, because the pointer teaches the model
 * where to look for more. When clipping happened but no ref exists, the
 * line says so explicitly (`[no resultRef]`) — silence would hide a
 * contract violation.
 *
 * Error observations (`ok: false`) digest the structured error
 * (`code: message`) instead of the payload, because that is what the next
 * planning decision keys on.
 *
 * @param toolName - tool name (`family.action`).
 * @param result - the tool result envelope.
 * @param budgetTokens - token budget for the digest (default 400).
 * @returns the rendered observation.
 * @throws {ValidationError} on malformed tool name or budget.
 */
export function hyphenObservation(
  toolName: string,
  result: ToolResult<unknown>,
  budgetTokens: number = DEFAULT_OBSERVATION_BUDGET_TOKENS,
): ObservationLine {
  if (typeof toolName !== "string" || toolName.trim().length === 0) {
    throw new ValidationError("context.invalid_input", "toolName must be a non-empty string", {
      toolNameType: typeof toolName,
    });
  }
  if (result === null || typeof result !== "object" || typeof result.ok !== "boolean") {
    throw new ValidationError(
      "context.invalid_input",
      "result must be a ToolResult envelope with an ok boolean",
      { receivedType: typeof result },
    );
  }
  const charBudget = observationCharBudget(budgetTokens);
  const verdict = result.ok ? "ok" : "FAIL";

  let body: { text: string; truncated: boolean };
  if (!result.ok && result.error) {
    // WHY: failures drive replanning; the error identity matters more than
    // any partial payload returned alongside it.
    const errorText = stripAnsi(`${result.error.code}: ${result.error.message}`);
    body = digestObservationText(errorText, charBudget);
  } else {
    body = digestObservationText(result.result, charBudget);
  }
  const digest = oneLineDigest(body.text, OBSERVATION_DIGEST_CHARS);
  const resultRef = typeof result.meta?.fullOutputRef === "string" ? result.meta.fullOutputRef : null;

  let line = `${toolName} ${verdict}: ${digest}`;
  if (resultRef !== null) {
    line += ` [full: ${resultRef}]`;
  } else if (body.truncated) {
    line += " [no resultRef]";
  }
  return { line, digest, truncated: body.truncated, resultRef };
}

/**
 * Project an {@link ObservationLine} onto the `step.observation` event
 * payload fields (`digest`, `resultRef`, `truncated`).
 *
 * The executor emits the event with exactly these fields; this helper keeps
 * the mapping in one place so hygiene and events cannot drift apart.
 *
 * @param observation - a rendered observation line.
 */
export function toObservationEventFields(observation: ObservationLine): {
  digest: string;
  resultRef: string | null;
  truncated: boolean;
} {
  return { digest: observation.digest, resultRef: observation.resultRef, truncated: observation.truncated };
}

// ---------------------------------------------------------------------------
// Tool-surface masking
// ---------------------------------------------------------------------------

/** Description cap inside tool digest lines. */
export const TOOL_DESCRIPTION_CHARS = 100;

/**
 * Render one tool digest line: `- <name> v<version>: <description>`.
 *
 * @param entry - the registry digest entry.
 * @returns the single line (no trailing newline).
 */
export function toolDigestLine(entry: ToolDigestEntry): string {
  if (typeof entry.name !== "string" || entry.name.trim().length === 0) {
    throw new ValidationError("context.invalid_input", "ToolDigestEntry.name must be non-empty", {
      entry,
    });
  }
  const version = typeof entry.version === "string" && entry.version.length > 0 ? entry.version : "?";
  const description =
    typeof entry.description === "string" ? entry.description : "(no description)";
  return `- ${entry.name} v${version}: ${oneLineDigest(description, TOOL_DESCRIPTION_CHARS)}`;
}

/**
 * Render the FULL stable tool digest (every entry, registry order).
 *
 * This is what the runtime passes as `ContextInput.toolDigest` when no
 * masking applies — the tools section must stay byte-stable across turns.
 *
 * @param entries - registry digest entries.
 * @returns one line per tool; empty string when the registry is empty.
 */
export function toolDigestText(entries: readonly ToolDigestEntry[]): string {
  return entries.map((entry) => toolDigestLine(entry)).join("\n");
}

/**
 * Mask the tool surface down to the tools usable in the current step
 * (the model sees what it may use now, not everything).
 *
 * Only tools whose name appears in `currentStepTools` are listed, in
 * REGISTRY order (not request order) so repeated calls with the same set
 * produce byte-identical text — a cache-prefix requirement. Names that do
 * not resolve to registry entries are reported on a trailing
 * `# unavailable:` comment line: silently dropping them would hide planner
 * bugs, while rendering them would show the model tools that do not exist.
 *
 * Cache guidance: the tools section is part of the stable prefix. Mask at
 * plan-phase granularity (same surface across a phase's steps) and assert
 * with `prefixStabilityIndex` that consecutive prompts share their prefix
 * through the memory section.
 *
 * @param currentStepTools - tool names allowed for the current step.
 * @param allTools - the full registry digest.
 * @returns the filtered digest text.
 * @throws {ValidationError} on malformed inputs.
 */
export function maskIrrelevantTools(
  currentStepTools: readonly string[],
  allTools: readonly ToolDigestEntry[],
): string {
  if (!Array.isArray(currentStepTools) || !Array.isArray(allTools)) {
    throw new ValidationError(
      "context.invalid_input",
      "maskIrrelevantTools expects arrays (tool names, registry entries)",
      { currentType: typeof currentStepTools, registryType: typeof allTools },
    );
  }
  const requested = new Set<string>();
  for (const name of currentStepTools) {
    if (typeof name !== "string" || name.trim().length === 0) {
      throw new ValidationError(
        "context.invalid_input",
        "currentStepTools entries must be non-empty strings",
        { name },
      );
    }
    requested.add(name);
  }
  const lines: string[] = [];
  const known = new Set<string>();
  for (const entry of allTools) {
    known.add(entry.name);
    if (requested.has(entry.name)) {
      lines.push(toolDigestLine(entry));
    }
  }
  if (lines.length === 0) {
    lines.push("(no tools available for this step)");
  }
  const missing = [...requested].filter((name) => !known.has(name)).sort();
  if (missing.length > 0) {
    lines.push(`# unavailable: ${missing.join(", ")}`);
  }
  return lines.join("\n");
}

/**
 * Extract the set of tool names a masked digest still exposes — the inverse
 * of {@link maskIrrelevantTools} used by tests and the governance UI to
 * verify masking actually hid something.
 *
 * @param maskedDigest - text produced by `maskIrrelevantTools` or
 *   `toolDigestText`.
 * @returns tool names found on `- <name> v…` lines.
 */
export function toolsInDigest(maskedDigest: string): string[] {
  const names: string[] = [];
  for (const line of maskedDigest.split("\n")) {
    const match = /^- ([^ ]+) v/.exec(line);
    if (match && match[1]) names.push(match[1]);
  }
  return names;
}

// ---------------------------------------------------------------------------
// Error observations
// ---------------------------------------------------------------------------

/**
 * Convenience hygiene for a tool that failed before producing a result
 * envelope — wraps the error into a `ToolResult`-shaped object and digests
 * it with {@link hyphenObservation}.
 *
 * @param toolName - tool name (`family.action`).
 * @param error - the thrown/failure value (message via `String` for
 *   non-Errors; ANSI stripped downstream).
 * @param budgetTokens - token budget for the digest (default 400).
 * @returns the rendered observation.
 * @throws {ValidationError} on malformed tool name or budget.
 */
export function observationFromError(
  toolName: string,
  error: unknown,
  budgetTokens: number = DEFAULT_OBSERVATION_BUDGET_TOKENS,
): ObservationLine {
  const message = error instanceof Error ? error.message : String(error);
  return hyphenObservation(
    toolName,
    { ok: false, error: { code: "tool.threw", message } },
    budgetTokens,
  );
}

// ---------------------------------------------------------------------------
// Per-step tool surface derivation
// ---------------------------------------------------------------------------

/**
 * Derive the allowed tool names for a plan step from its action.
 *
 * Rules (deterministic):
 * - `llm.*` actions allow no tools (pure reasoning steps — the model sees
 *   "(no tools available for this step)" via the masker, which is correct:
 *   reasoning must not call tools);
 * - `skill.<name>` markers allow no direct tools either (the skill body
 *   carries its own tool list);
 * - otherwise the action itself is a tool name (`fs.read`, `mcp.github.*`)
 *   and becomes the single allowed entry — optionally broadened to the
 *   tool's whole FAMILY when the step's args contain a `$ref` placeholder
 *   (bindings may resolve to sibling tools' results; read-only family
 *   exploration is harmless, mutation stays gated).
 *
 * @param step - the plan step shape (`action`, optional `argsRaw` flag for
 *   family broadening; the executor knows whether args carry refs).
 * @param allTools - the registry digest (used to validate names exist).
 * @returns the allowed tool-name list (registry order).
 */
export function toolSurfaceForStep(
  step: { action: string; argsHaveRefs?: boolean },
  allTools: readonly ToolDigestEntry[],
): string[] {
  if (typeof step.action !== "string" || step.action.trim().length === 0) {
    throw new ValidationError("context.invalid_input", "step.action must be a non-empty string", {
      actionType: typeof step.action,
    });
  }
  const action = step.action.trim();
  if (action.startsWith("llm.") || action.startsWith("skill.")) {
    return [];
  }
  const known = new Set(allTools.map((entry) => entry.name));
  if (!known.has(action)) {
    // Unknown tool: surface it in the digest's unavailable note by passing
    // it through — the masker reports it instead of silently dropping it.
    return [action];
  }
  if (step.argsHaveRefs === true) {
    const family = action.split(".")[0] ?? action;
    return allTools.filter((entry) => entry.name.split(".")[0] === family).map((entry) => entry.name);
  }
  return [action];
}

// ---------------------------------------------------------------------------
// The per-run observation budget ledger
// ---------------------------------------------------------------------------

/**
 * Share of the context window a run's OBSERVATIONS may consume before the
 * ledger starts tightening per-observation budgets (observations are
 * the fastest-growing context poison).
 */
export const OBSERVATION_WINDOW_SHARE = 0.25;

/**
 * Rolling per-run observation budget tracker.
 *
 * The executor asks the ledger for each observation's budget; the ledger
 * starts at the configured default and TIGHTENS geometrically once the
 * run's cumulative observation spend crosses
 * {@link OBSERVATION_WINDOW_SHARE} of the context window — a chatty tool
 * run degrades to terser digests instead of eating the window. Determinism
 * note: budgets depend only on the accumulated spend, so replayed runs
 * tighten at the same points.
 */
export class ObservationBudgetLedger {
  private readonly defaultBudgetTokens: number;
  private readonly maxSpendTokens: number;
  private spentTokens = 0;
  private observations = 0;

  constructor(options: { defaultBudgetTokens?: number; contextWindowTokens?: number } = {}) {
    this.defaultBudgetTokens = options.defaultBudgetTokens ?? DEFAULT_OBSERVATION_BUDGET_TOKENS;
    const window = options.contextWindowTokens ?? 60_000;
    if (!Number.isInteger(window) || window <= 0) {
      throw new ValidationError(
        "context.invalid_input",
        "contextWindowTokens must be a positive integer",
        { contextWindowTokens: window },
      );
    }
    if (!Number.isInteger(this.defaultBudgetTokens) || this.defaultBudgetTokens < 1) {
      throw new ValidationError("context.invalid_input", "defaultBudgetTokens must be ≥ 1", {
        defaultBudgetTokens: this.defaultBudgetTokens,
      });
    }
    this.maxSpendTokens = Math.floor(window * OBSERVATION_WINDOW_SHARE);
  }

  /**
   * Budget for the NEXT observation.
   *
   * While cumulative spend is under the share cap: the full default. After
   * crossing it: the default scaled by the remaining headroom (halving at
   * 50% over cap, quartering at 75%), floored at 25 tokens so digests never
   * collapse to nothing.
   *
   * @returns the token budget for one observation digest.
   */
  nextBudget(): number {
    if (this.spentTokens <= this.maxSpendTokens) return this.defaultBudgetTokens;
    const overRatio = (this.spentTokens - this.maxSpendTokens) / Math.max(1, this.maxSpendTokens);
    const scale = overRatio >= 0.75 ? 0.25 : overRatio >= 0.5 ? 0.5 : 0.75;
    return Math.max(25, Math.floor(this.defaultBudgetTokens * scale));
  }

  /**
   * Record an observation's actual spend (called by the executor after
   * rendering, with the rendered line's token estimate).
   *
   * @param tokens - tokens the rendered observation consumed.
   */
  recordSpend(tokens: number): void {
    if (!Number.isInteger(tokens) || tokens < 0) {
      throw new ValidationError("context.invalid_input", "tokens must be a non-negative integer", {
        tokens,
      });
    }
    this.spentTokens += tokens;
    this.observations += 1;
  }

  /** Cumulative observation spend so far (diagnostics). */
  get spent(): number {
    return this.spentTokens;
  }

  /** Number of observations recorded (diagnostics). */
  get count(): number {
    return this.observations;
  }

  /** True when the ledger is in tightening mode (diagnostics/CI). */
  get tightening(): boolean {
    return this.spentTokens > this.maxSpendTokens;
  }
}
