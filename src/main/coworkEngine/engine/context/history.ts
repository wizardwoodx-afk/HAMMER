/**
 * History lines and the HistoryRenderer — the append-only conversation
 * projection of a run (Spec §3.3 / F3).
 *
 * The ledger is the source of truth; history lines are its prompt-facing
 * projection. Rules enforced here:
 *
 * - **Append-only.** Lines are never edited. Corrections are NEW lines that
 *   reference the seq of the line they correct. Compaction does not delete
 *   ledger events — it re-projects the view (see compaction.ts).
 * - **Compact form.** Each line renders to exactly one prompt line
 *   `#<seq> <kind>: <digest>` with a 160-char digest cap, so the
 *   conversation section grows linearly and cheaply per turn.
 * - **Failure notes survive everything** (the "keep failures" rule): lines
 *   marked `FAILURE:` and corrections are always part of the compaction
 *   working set. A run that forgets its failures repeats them.
 */

import { ValidationError } from "../shared/errors";
import { estimateTokens, oneLineDigest, truncateMiddle } from "../shared/text";

// ---------------------------------------------------------------------------
// Kinds
// ---------------------------------------------------------------------------

/**
 * The kinds of history lines the engine produces.
 *
 * - `user_goal` — the original goal text (seq 1 in most runs).
 * - `note` — user or system notes appended mid-run.
 * - `step` — plan step transitions (dispatch/outcome one-liners).
 * - `observation` — tool results in hygiene form (pointer, not blob).
 * - `correction` — a NEW line correcting a referenced older line.
 * - `compaction` — the summary line inserted by compaction; references the
 *   cutoff seq it summarizes through (`refSeq`).
 * - `summary` — any other summary line (outer verifier notes, hand-offs).
 */
export type HistoryKind =
  | "user_goal"
  | "note"
  | "step"
  | "observation"
  | "correction"
  | "compaction"
  | "summary";

/** Closed set of history kinds — use for validation and exhaustive switches. */
export const HISTORY_KINDS: readonly HistoryKind[] = [
  "user_goal",
  "note",
  "step",
  "observation",
  "correction",
  "compaction",
  "summary",
];

/** Maximum accepted seq value (ledger sanity bound). */
const MAX_SEQ = 10_000_000;

// ---------------------------------------------------------------------------
// The line record
// ---------------------------------------------------------------------------

/**
 * One line of the run's history projection.
 *
 * `tokens` is derived from `text` at construction time (see
 * {@link historyLine}) and kept as a denormalized field so budget math never
 * re-estimates mid-render. `refSeq` is only meaningful for `correction`
 * (the seq being corrected) and `compaction` (the cutoff seq summarized
 * through); it is ignored elsewhere.
 */
export interface HistoryLine {
  /** Ledger seq this line mirrors. Strictly ascending within a projection. */
  seq: number;
  /** Line kind; drives rendering and compaction keep-rules. */
  kind: HistoryKind;
  /** The full line text (the renderer digests it down for the prompt). */
  text: string;
  /** Token estimate of `text` (denormalized, set by the factory). */
  tokens: number;
  /** Referenced seq for corrections (corrected line) and compaction (cutoff). */
  refSeq?: number;
}

/**
 * Construct a validated {@link HistoryLine}, computing `tokens`.
 *
 * The single sanctioned way to create lines — guarantees the `tokens`
 * denormalization stays in sync with `text` and that kinds/refs are
 * consistent (corrections and compaction lines may carry `refSeq`; other
 * kinds may not).
 *
 * @param input - seq, kind, text and (for correction/compaction) refSeq.
 * @returns the immutable line record.
 * @throws {ValidationError} with code `history.invalid_line` on bad input.
 */
export function historyLine(input: {
  seq: number;
  kind: HistoryKind;
  text: string;
  refSeq?: number;
}): HistoryLine {
  const { seq, kind, text, refSeq } = input;
  if (!Number.isInteger(seq) || seq < 0 || seq > MAX_SEQ) {
    throw new ValidationError("history.invalid_line", "seq must be an integer in [0, 10_000_000]", {
      seq,
    });
  }
  if (!HISTORY_KINDS.includes(kind)) {
    throw new ValidationError("history.invalid_line", `unknown history kind "${String(kind)}"`, {
      kind: String(kind),
      known: HISTORY_KINDS,
    });
  }
  if (typeof text !== "string" || text.trim().length === 0) {
    throw new ValidationError("history.invalid_line", "text must be a non-empty string", {
      seq,
      kind,
      textType: typeof text,
    });
  }
  const refAllowed = kind === "correction" || kind === "compaction";
  if (refSeq !== undefined) {
    if (!refAllowed) {
      throw new ValidationError(
        "history.invalid_line",
        `refSeq is only valid for kinds "correction" and "compaction", not "${kind}"`,
        { seq, kind, refSeq },
      );
    }
    if (!Number.isInteger(refSeq) || refSeq < 0 || refSeq > MAX_SEQ) {
      throw new ValidationError(
        "history.invalid_line",
        "refSeq must be an integer in [0, 10_000_000]",
        { seq, kind, refSeq },
      );
    }
  }
  return { seq, kind, text, tokens: estimateTokens(text), ...(refSeq !== undefined ? { refSeq } : {}) };
}

/**
 * Immutably append a line to a projection, enforcing the append-only
 * invariant (strictly ascending seq).
 *
 * @param lines - current projection (not mutated).
 * @param line - the line to append.
 * @returns a new array with `line` at the end.
 * @throws {ValidationError} when `line.seq` is not greater than the last
 *   line's seq — appending out of order would break replay determinism.
 */
export function appendHistoryLine(lines: readonly HistoryLine[], line: HistoryLine): HistoryLine[] {
  const last = lines[lines.length - 1];
  if (last && line.seq <= last.seq) {
    throw new ValidationError(
      "history.invalid_line",
      `append-only violation: new seq ${line.seq} must be greater than last seq ${last.seq}`,
      { lastSeq: last.seq, newSeq: line.seq },
    );
  }
  return [...lines, line];
}

/**
 * Return the lines sorted ascending by seq (stable for equal seqs).
 *
 * Callers normally keep projections sorted; this is the defensive normalizer
 * used before rendering and working-set selection.
 *
 * @param lines - any order.
 * @returns a new, sorted array.
 */
export function sortHistory(lines: readonly HistoryLine[]): HistoryLine[] {
  return [...lines].sort((a, b) => a.seq - b.seq);
}

// ---------------------------------------------------------------------------
// Keep-rules (compaction working set)
// ---------------------------------------------------------------------------

/**
 * Marker that marks a history line as a failure note (the executor writes
 * failure outcomes with this prefix). Failure notes are NEVER compacted
 * away — the "keep failures" rule: the agent must remember what broke
 * so it does not repeat the attempt.
 */
export const FAILURE_NOTE_MARKER = "FAILURE:";

/**
 * True when the line is a failure note (text starts with the
 * {@link FAILURE_NOTE_MARKER} marker).
 *
 * @param line - line to test.
 */
export function isFailureNote(line: HistoryLine): boolean {
  return line.text.startsWith(FAILURE_NOTE_MARKER);
}

/**
 * True when a line must survive every compaction working-set selection.
 *
 * Two families:
 * - failure notes ({@link isFailureNote}) — keep-failure rule;
 * - corrections — a correction is a standing instruction referencing an
 *   older event; dropping it silently un-corrects the run. (Compaction
 *   summaries and ordinary lines MAY be re-summarized; these may not.)
 *
 * @param line - line to test.
 */
export function isAlwaysKept(line: HistoryLine): boolean {
  return isFailureNote(line) || line.kind === "correction";
}

/**
 * The seq of the last compaction cutoff in a projection, or 0 when no
 * compaction has happened yet.
 *
 * The cutoff is the `refSeq` of the newest `compaction` line — every line
 * with `seq <= cutoff` predates the last compaction and is already covered
 * by its summary.
 *
 * @param lines - history projection (any order).
 * @returns the cutoff seq, or 0.
 */
export function lastCompactionCutoff(lines: readonly HistoryLine[]): number {
  let cutoff = 0;
  for (const line of lines) {
    if (line.kind === "compaction" && typeof line.refSeq === "number" && line.refSeq > cutoff) {
      cutoff = line.refSeq;
    }
  }
  return cutoff;
}

/**
 * The seq of the last compaction EVENT line in a projection, or 0 when no
 * compaction has happened yet.
 *
 * This is the freshness boundary for working-set selection: lines with
 * `seq > lastCompactionSeq` arrived AFTER the last compaction and are
 * force-kept (never re-summarized). Lines at or before it — including the
 * previous summary line itself — may be re-summarized into the next
 * summary (compression of compression, the Cognition pattern).
 *
 * Distinct from {@link lastCompactionCutoff}, which is the COVERED-THROUGH
 * pointer (what the summary summarized) used for display and audit.
 *
 * @param lines - history projection (any order).
 * @returns the last compaction line's seq, or 0.
 */
export function lastCompactionSeq(lines: readonly HistoryLine[]): number {
  let last = 0;
  for (const line of lines) {
    if (line.kind === "compaction" && line.seq > last) last = line.seq;
  }
  return last;
}

/** Default number of recent lines always included in the working set. */
export const WORKING_SET_RECENT_LINES = 12;

/**
 * Select the compaction working set (Spec §3.3: "recent K events + open
 * todos + failure notes").
 *
 * A line is kept when ANY of:
 * - it is among the last {@link WORKING_SET_RECENT_LINES} lines (recency);
 * - it arrived after the last compaction event (`seq >
 *   lastCompactionSeq`, when a compaction exists) — freshness: never
 *   re-summarize what a previous summary does not already cover;
 * - it is always-kept ({@link isAlwaysKept}: failure notes, corrections).
 *
 * The result is sorted ascending. Note that prior compaction lines are NOT
 * force-kept: when they fall out of the working set they are re-summarized
 * into the new summary (summaries of summaries — the Cognition compression
 * pattern), which is what keeps century-long runs bounded.
 *
 * @param lines - history projection (full log or post-compaction view).
 * @param options - `recentCount` overrides the recency window (tests).
 * @returns the kept lines, ascending by seq.
 */
export function selectWorkingSet(
  lines: readonly HistoryLine[],
  options: { recentCount?: number } = {},
): HistoryLine[] {
  const recentCount = options.recentCount ?? WORKING_SET_RECENT_LINES;
  if (!Number.isInteger(recentCount) || recentCount < 1) {
    throw new ValidationError("history.invalid_line", "recentCount must be an integer ≥ 1", {
      recentCount,
    });
  }
  const sorted = sortHistory(lines);
  if (sorted.length === 0) return [];
  const compactionSeq = lastCompactionSeq(sorted);
  const kept = new Set<number>();
  // Freshness: lines appended after the last compaction event are not yet
  // covered by any summary. Only applies once a compaction exists — before
  // the first compaction there is no summary to duplicate.
  if (compactionSeq > 0) {
    for (const line of sorted) {
      if (line.seq > compactionSeq) kept.add(line.seq);
    }
  }
  for (const line of sorted) {
    if (isAlwaysKept(line)) kept.add(line.seq);
  }
  for (const line of sorted.slice(Math.max(0, sorted.length - recentCount))) {
    kept.add(line.seq);
  }
  return sorted.filter((line) => kept.has(line.seq));
}

/**
 * Total token estimate of a set of lines (sum of the denormalized `tokens`).
 *
 * @param lines - lines to sum.
 */
export function historyTokens(lines: readonly HistoryLine[]): number {
  return lines.reduce((sum, line) => sum + line.tokens, 0);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/** Digest cap for ordinary history lines (compact form). */
export const HISTORY_DIGEST_CHARS = 160;

/**
 * Digest cap for compaction/summary lines. These lines ARE the compressed
 * context — clipping them to 160 chars would discard the very information
 * compaction exists to preserve, so they get an expanded budget.
 */
export const SUMMARY_LINE_CHARS = 2400;

/** Placeholder body when a projection has no lines yet. */
export const EMPTY_HISTORY_PLACEHOLDER = "(no history yet)";

/**
 * Render one history line to its compact prompt form.
 *
 * Formats (deterministic, one physical line each):
 * - ordinary kinds — `#<seq> <kind>: <digest>`
 * - correction — `#<seq> CORRECTION(ref #<refSeq>): <digest>` (append-only
 *   correction form; when `refSeq` is missing it degrades to the ordinary
 *   form so rendering never throws mid-assembly)
 * - compaction — `#<seq> summary(ref #<cutoffSeq>): <digest>` with the
 *   expanded {@link SUMMARY_LINE_CHARS} cap
 * - summary — `#<seq> summary: <digest>` with the expanded cap
 *
 * @param line - the line to render.
 * @param digestChars - override the digest cap for ordinary lines (tests).
 * @returns the single-line rendering, whitespace-collapsed.
 */
export function renderHistoryLine(line: HistoryLine, digestChars = HISTORY_DIGEST_CHARS): string {
  const label = `#${line.seq}`;
  if (line.kind === "correction" && typeof line.refSeq === "number") {
    const digest = oneLineDigest(line.text, SUMMARY_LINE_CHARS);
    return `${label} CORRECTION(ref #${line.refSeq}): ${digest}`;
  }
  if (line.kind === "compaction") {
    const ref = typeof line.refSeq === "number" ? `(ref #${line.refSeq})` : "";
    const digest = oneLineDigest(line.text, SUMMARY_LINE_CHARS);
    return `${label} summary${ref}: ${digest}`;
  }
  if (line.kind === "summary") {
    const digest = oneLineDigest(line.text, SUMMARY_LINE_CHARS);
    return `${label} summary: ${digest}`;
  }
  const digest = oneLineDigest(line.text, digestChars);
  return `${label} ${line.kind}: ${digest}`;
}

/** Marker line inserted when the renderer's safety-net trim drops lines. */
export function historyTrimMarker(dropped: number): string {
  return `[… ${dropped} older line(s) omitted by renderer budget; full log in ledger …]`;
}

/**
 * The prompt render order: compaction lines first (they ARE the compressed
 * past — Spec §3.3 layout `[summary] [working set]`), then every other
 * line ascending by seq. Compaction lines among themselves render in seq
 * order. Purely deterministic.
 *
 * @param lines - history projection (any order).
 * @returns lines in prompt render order.
 */
export function renderOrder(lines: readonly HistoryLine[]): HistoryLine[] {
  const sorted = sortHistory(lines);
  const summaries = sorted.filter((line) => line.kind === "compaction");
  const rest = sorted.filter((line) => line.kind !== "compaction");
  return [...summaries, ...rest];
}

/**
 * Render a full history projection into the conversation section body.
 *
 * One prompt line per event: compaction summary lines first (the compressed
 * past, Spec §3.3 `[summary] [working set]` layout), then the remaining
 * lines oldest-first, each in compact form. When `budgetTokens` is provided
 * and the rendered block would exceed it, the renderer drops the OLDEST
 * droppable lines first (never failure notes or corrections while
 * alternatives remain, never the newest line) and marks the cut with
 * {@link historyTrimMarker}. This trim is a SAFETY NET — proper context
 * management is compaction's job; the trim exists so a runaway projection
 * degrades instead of blowing the window.
 *
 * @param lines - history projection (any order; rendered deterministically).
 * @param budgetTokens - optional token budget for the whole block.
 * @returns the section body; {@link EMPTY_HISTORY_PLACEHOLDER} when empty.
 */
export function renderHistory(lines: readonly HistoryLine[], budgetTokens?: number): string {
  const ordered = renderOrder(lines);
  if (ordered.length === 0) return EMPTY_HISTORY_PLACEHOLDER;
  if (budgetTokens === undefined) {
    return ordered.map((line) => renderHistoryLine(line)).join("\n");
  }
  if (!Number.isFinite(budgetTokens) || budgetTokens <= 0) {
    throw new ValidationError("history.invalid_line", "budgetTokens must be a positive number", {
      budgetTokens,
    });
  }
  const keep = new Set<number>(ordered.map((line) => line.seq));
  let dropped = 0;
  const blockTokens = (seqs: Set<number>): number => {
    let sum = estimateTokens(historyTrimMarker(dropped));
    for (const line of ordered) {
      if (seqs.has(line.seq)) sum += estimateTokens(renderHistoryLine(line));
    }
    return sum;
  };
  // Pass 1: drop the oldest NON-essential lines (chronological order among
  // non-compaction lines) until within budget. Compaction summary lines are
  // treated as essential in pass 1: they are the cheapest tokens per fact.
  for (const line of [...ordered].reverse()) {
    if (blockTokens(keep) <= budgetTokens) break;
    if (keep.size <= 1) break;
    if (isAlwaysKept(line) || line.kind === "compaction") continue;
    keep.delete(line.seq);
    dropped += 1;
  }
  // Pass 2: still over budget — drop oldest lines of any kind, keeping at
  // least one line so the block never renders empty.
  for (const line of [...ordered].reverse()) {
    if (blockTokens(keep) <= budgetTokens) break;
    if (keep.size <= 1) break;
    if (!keep.has(line.seq)) continue;
    keep.delete(line.seq);
    dropped += 1;
  }
  const rendered = ordered.filter((line) => keep.has(line.seq)).map((line) => renderHistoryLine(line));
  if (dropped === 0) return rendered.join("\n");
  return [historyTrimMarker(dropped), ...rendered].join("\n");
}

/** Default per-line character cap in the summarization serialization. */
export const SUMMARY_SERIALIZE_CHARS = 600;

/**
 * Serialize history lines into the fuller text handed to the compaction
 * model (Spec §3.3: `serialize(run.events.before(keep.since))`).
 *
 * Unlike the compact prompt form, this keeps up to
 * {@link SUMMARY_SERIALIZE_CHARS} characters per line (middle-clipped) so
 * the small model has real material to compress. Internal newlines collapse
 * to ` | ` so each event stays one physical line — the summarizer counts
 * events, not paragraphs.
 *
 * @param lines - the lines to serialize (rendered in seq order).
 * @param options - `lineChars` overrides the per-line cap (tests).
 * @returns multi-line text with a one-line header stating the count.
 */
export function serializeForSummary(
  lines: readonly HistoryLine[],
  options: { lineChars?: number } = {},
): string {
  const lineChars = options.lineChars ?? SUMMARY_SERIALIZE_CHARS;
  if (!Number.isInteger(lineChars) || lineChars < 40) {
    throw new ValidationError("history.invalid_line", "lineChars must be an integer ≥ 40", {
      lineChars,
    });
  }
  const sorted = sortHistory(lines);
  if (sorted.length === 0) return "History to compress: (empty)";
  const header = `History to compress (${sorted.length} line(s), oldest first):`;
  const body = sorted.map((line) => {
    const flattened = line.text
      .split("\n")
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
      .join(" | ");
    const clipped = truncateMiddle(flattened, lineChars, " … ").text;
    const ref = typeof line.refSeq === "number" ? ` (ref #${line.refSeq})` : "";
    return `#${line.seq} ${line.kind}${ref}: ${clipped}`;
  });
  return [header, ...body].join("\n");
}

// ---------------------------------------------------------------------------
// The renderer object
// ---------------------------------------------------------------------------

/**
 * Configurable history renderer.
 *
 * The module-level functions use a default instance; runtime code that needs
 * different caps (e.g. tighter digests for small context windows) constructs
 * its own. All methods are pure — rendering never mutates the projection.
 */
export class HistoryRenderer {
  /** Digest cap for ordinary lines. */
  public readonly digestChars: number;
  /** Expanded digest cap for compaction/summary lines. */
  public readonly summaryChars: number;
  /** Per-line cap in {@link serializeForSummary}. */
  public readonly serializeChars: number;

  constructor(options: { digestChars?: number; summaryChars?: number; serializeChars?: number } = {}) {
    this.digestChars = options.digestChars ?? HISTORY_DIGEST_CHARS;
    this.summaryChars = options.summaryChars ?? SUMMARY_LINE_CHARS;
    this.serializeChars = options.serializeChars ?? SUMMARY_SERIALIZE_CHARS;
    if (!Number.isInteger(this.digestChars) || this.digestChars < 40) {
      throw new ValidationError("history.invalid_line", "digestChars must be an integer ≥ 40", {
        digestChars: this.digestChars,
      });
    }
    if (!Number.isInteger(this.summaryChars) || this.summaryChars < this.digestChars) {
      throw new ValidationError(
        "history.invalid_line",
        "summaryChars must be an integer ≥ digestChars (summaries need the larger budget)",
        { digestChars: this.digestChars, summaryChars: this.summaryChars },
      );
    }
    if (!Number.isInteger(this.serializeChars) || this.serializeChars < 40) {
      throw new ValidationError("history.invalid_line", "serializeChars must be an integer ≥ 40", {
        serializeChars: this.serializeChars,
      });
    }
  }

  /**
   * Render one line (see {@link renderHistoryLine}).
   *
   * @param line - line to render.
   */
  renderLine(line: HistoryLine): string {
    if (line.kind === "correction" && typeof line.refSeq === "number") {
      return `#${line.seq} CORRECTION(ref #${line.refSeq}): ${oneLineDigest(line.text, this.summaryChars)}`;
    }
    if (line.kind === "compaction") {
      const ref = typeof line.refSeq === "number" ? `(ref #${line.refSeq})` : "";
      return `#${line.seq} summary${ref}: ${oneLineDigest(line.text, this.summaryChars)}`;
    }
    if (line.kind === "summary") {
      return `#${line.seq} summary: ${oneLineDigest(line.text, this.summaryChars)}`;
    }
    return `#${line.seq} ${line.kind}: ${oneLineDigest(line.text, this.digestChars)}`;
  }

  /**
   * Render the full conversation block (same ordering and trim algorithm
   * as the module-level {@link renderHistory}, but through THIS renderer's
   * caps: compaction lines first, then the rest ascending by seq).
   *
   * @param lines - projection to render.
   * @param budgetTokens - optional token budget safety net.
   */
  renderHistory(lines: readonly HistoryLine[], budgetTokens?: number): string {
    if (lines.length === 0) return EMPTY_HISTORY_PLACEHOLDER;
    const ordered = renderOrder(lines);
    if (budgetTokens === undefined) {
      return ordered.map((line) => this.renderLine(line)).join("\n");
    }
    if (!Number.isFinite(budgetTokens) || budgetTokens <= 0) {
      throw new ValidationError("history.invalid_line", "budgetTokens must be a positive number", {
        budgetTokens,
      });
    }
    const keep = new Set<number>(ordered.map((line) => line.seq));
    let dropped = 0;
    const blockTokens = (): number => {
      let sum = estimateTokens(historyTrimMarker(dropped));
      for (const line of ordered) {
        if (keep.has(line.seq)) sum += estimateTokens(this.renderLine(line));
      }
      return sum;
    };
    for (const line of [...ordered].reverse()) {
      if (blockTokens() <= budgetTokens) break;
      if (keep.size <= 1) break;
      if (isAlwaysKept(line) || line.kind === "compaction") continue;
      keep.delete(line.seq);
      dropped += 1;
    }
    for (const line of [...ordered].reverse()) {
      if (blockTokens() <= budgetTokens) break;
      if (keep.size <= 1) break;
      if (!keep.has(line.seq)) continue;
      keep.delete(line.seq);
      dropped += 1;
    }
    const rendered = ordered.filter((line) => keep.has(line.seq)).map((line) => this.renderLine(line));
    return dropped === 0 ? rendered.join("\n") : [historyTrimMarker(dropped), ...rendered].join("\n");
  }

  /**
   * Serialize for the summarization model (see {@link serializeForSummary}).
   *
   * @param lines - lines to serialize.
   */
  serializeForSummary(lines: readonly HistoryLine[]): string {
    return serializeForSummary(lines, { lineChars: this.serializeChars });
  }
}

/** Shared default renderer (the module-level functions' engine). */
export const DEFAULT_HISTORY_RENDERER: HistoryRenderer = new HistoryRenderer();

// ---------------------------------------------------------------------------
// The ledger → history projector (runtime glue)
// ---------------------------------------------------------------------------

/**
 * A minimal ledger event shape the projector accepts.
 *
 * Deliberately narrower than `RunEvent`: the projector only needs seq, type
 * and the (untyped) payload — it narrows payloads defensively itself, so it
 * works with live ledger events AND with stored/replayed records without
 * importing the whole event catalog at runtime.
 */
export interface ProjectableEvent {
  /** Ledger seq (lands on the HistoryLine). */
  seq: number;
  /** Event type name (e.g. `"step.observation"`). */
  type: string;
  /** Event payload (narrowed defensively per type). */
  payload: unknown;
}

/** Narrow an unknown payload to a string-keyed record, or null. */
function asRecord(value: unknown): Record<string, unknown> | null {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    // SAFETY: typeof-object non-array non-null values are structurally
    // Record<string, unknown>; every field access goes through the typed
    // readers below, never blind property calls.
    return value as Record<string, unknown>;
  }
  return null;
}

/** Read a string field from a payload record ("" when absent). */
function str(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value : "";
}

/** Read a positive-number field from a payload record (0 when absent). */
function num(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

/** Read a boolean field from a payload record (false when absent). */
function bool(record: Record<string, unknown>, key: string): boolean {
  return record[key] === true;
}

/**
 * The ledger → history projection glue (Spec §3.3: the event log is the
 * source of truth; the history view is derived from it).
 *
 * The runtime calls {@link HistoryProjector.project} once per turn (or
 * incrementally via {@link HistoryProjector.projectEvent}) to rebuild the
 * prompt-facing history from ledger events. Supported mappings (everything
 * else is skipped — unknown event types never throw):
 *
 * | Ledger event                | History line                                        |
 * | --------------------------- | --------------------------------------------------- |
 * | `run.started`               | `user_goal` — the goal text                          |
 * | `note.appended`             | `note` — the note text (digest form when redacted)   |
 * | `step.dispatched`           | `step` — "sN dispatched: tool"                       |
 * | `step.observation`          | `observation` — hygiene one-liner with resultRef     |
 * | `step.outcome` (failed)     | `step` with the `FAILURE:` marker (keep-failure rule)|
 * | `step.outcome` (done/skip)  | `step`                                              |
 * | `step.checks_evaluated`     | `note` per FAILED strict check, `FAILURE:` marked    |
 * | `plan.replanned`            | `note` — trigger + reflection                        |
 * | `plan.rejected`             | `note` — the user feedback                           |
 * | `permission.denied`         | `note` — tool + reason                               |
 * | `todo.updated`              | `note` — recitation pointer (path, lines, trigger)   |
 * | `context.compacted`         | `compaction` — digest form, refSeq = cutoff seq      |
 *
 * **Replay caveat (documented contract):** the `context.compacted` ledger
 * payload carries `summaryDigest`, not the summary TEXT — an event-only
 * rebuild produces the digest-form line. The live runtime builds the
 * full-text line from `CompactionOutcome.summaryLine` at compaction time;
 * for byte-exact replay it persists that projection (or the summary
 * artifact) in the run store instead of re-deriving it from events.
 */
export class HistoryProjector {
  /**
   * Project one ledger event to a history line.
   *
   * @param event - the ledger event (any type; unsupported types → null).
   * @returns the line, or null when the event type is not projectable.
   * @throws {ValidationError} when the event shape is malformed (bad seq,
   *   or a supported payload missing required fields) — projector inputs
   *   are trusted internal data, so shape violations are programmer errors.
   */
  projectEvent(event: ProjectableEvent): HistoryLine | null {
    if (!Number.isInteger(event.seq) || event.seq < 0) {
      throw new ValidationError("history.invalid_line", "event.seq must be a non-negative integer", {
        seq: event.seq,
        type: event.type,
      });
    }
    const payload = asRecord(event.payload) ?? {};
    switch (event.type) {
      case "run.started": {
        const goal = str(payload, "goal");
        if (goal.length === 0) return null;
        return historyLine({ seq: event.seq, kind: "user_goal", text: goal });
      }
      case "note.appended": {
        const source = str(payload, "source") || "system";
        const note = str(payload, "note");
        const digest = str(payload, "textDigest");
        const text = note.length > 0 ? note : `note (digest ${digest || "?"})`;
        return historyLine({ seq: event.seq, kind: "note", text: `${source}: ${text}` });
      }
      case "step.dispatched": {
        const stepId = str(payload, "stepId");
        const tool = str(payload, "tool");
        const attempt = num(payload, "attempt");
        const suffix = attempt > 1 ? ` (attempt ${attempt})` : "";
        return historyLine({
          seq: event.seq,
          kind: "step",
          text: `${stepId || "?"} dispatched: ${tool || "?"}${suffix}`,
        });
      }
      case "step.observation": {
        const tool = str(payload, "tool");
        const ok = bool(payload, "ok");
        const digest = str(payload, "digest");
        const resultRef = payload.resultRef;
        const ref = typeof resultRef === "string" ? ` [full: ${resultRef}]` : "";
        const verdict = ok ? "ok" : "FAIL";
        return historyLine({
          seq: event.seq,
          kind: "observation",
          text: `${tool || "?"} ${verdict}: ${digest || "(no digest)"}${ref}`,
        });
      }
      case "step.outcome": {
        const stepId = str(payload, "stepId");
        const status = str(payload, "status");
        const attempts = num(payload, "attempts");
        const error = str(payload, "error");
        if (status === "failed") {
          // Keep-failure rule: failures carry the FAILURE: marker so the
          // working-set selector never compacts them away.
          const detail = error.length > 0 ? error : "(no error detail)";
          return historyLine({
            seq: event.seq,
            kind: "step",
            text: `FAILURE: ${stepId || "?"} failed after ${attempts || 1} attempt(s): ${detail}`,
          });
        }
        return historyLine({
          seq: event.seq,
          kind: "step",
          text: `${stepId || "?"} ${status || "done"} (attempts: ${attempts || 1})`,
        });
      }
      case "step.checks_evaluated": {
        const stepId = str(payload, "stepId");
        const results = Array.isArray(payload.results) ? payload.results : [];
        const failed = results.filter((item) => {
          const row = asRecord(item);
          return row !== null && row.passed === false;
        });
        if (failed.length === 0) return null;
        const parts = failed.map((item) => {
          const row = asRecord(item) ?? {};
          const checkId = str(row, "checkId");
          const kind = str(row, "kind");
          const strict = row.strict !== false;
          const detail = str(row, "detail");
          const marker = strict ? "FAILURE: " : "";
          return `${marker}${stepId || "?"} check ${checkId || "?"} [${kind || "?"}] failed${detail.length > 0 ? `: ${detail}` : ""}`;
        });
        // WHY one bundled line per event: the ledger assigns ONE seq per
        // event, so each failed check cannot become its own line; the
        // bundle keeps failed checks individually addressable inside the
        // text while preserving the seq<->line bijection (and the
        // keep-failure selector sees the FAILURE: markers either way).
        return historyLine({ seq: event.seq, kind: "note", text: parts.join(" | ") });
      }
      case "plan.replanned": {
        const trigger = str(payload, "trigger");
        const reflection = str(payload, "reflection");
        return historyLine({
          seq: event.seq,
          kind: "note",
          text: `replanned (${trigger || "manual"}): ${reflection || "(no reflection)"}`,
        });
      }
      case "plan.rejected": {
        const feedback = str(payload, "feedback");
        return historyLine({
          seq: event.seq,
          kind: "note",
          text: `plan rejected by user: ${feedback || "(no feedback)"}`,
        });
      }
      case "permission.denied": {
        const tool = str(payload, "tool");
        const reason = str(payload, "reason");
        return historyLine({
          seq: event.seq,
          kind: "note",
          text: `permission denied for ${tool || "?"}: ${reason || "(no reason)"}`,
        });
      }
      case "todo.updated": {
        const path = str(payload, "path");
        const lines = num(payload, "lines");
        const trigger = str(payload, "trigger");
        return historyLine({
          seq: event.seq,
          kind: "note",
          text: `todo.md updated (${trigger || "?"}, ${lines} lines, at ${path || "todo.md"})`,
        });
      }
      case "context.compacted": {
        const summaryDigest = str(payload, "summaryDigest");
        const cutoff = num(payload, "cutoffEventSeq");
        const kept = num(payload, "keptEvents");
        const saved = num(payload, "savedTokensEstimate");
        return historyLine({
          seq: event.seq,
          kind: "compaction",
          text:
            `Compaction summary (digest ${summaryDigest || "?"}): covered events through ` +
            `#${cutoff}, kept ${kept} line(s), saved ~${saved} tokens.`,
          refSeq: cutoff,
        });
      }
      default:
        return null;
    }
  }

  /**
   * Project a full event range into an ascending history projection.
   *
   * Events may arrive in any order (they are sorted by seq first); events
   * that project to null are skipped. Duplicate seqs are rejected — the
   * append-only invariant is non-negotiable.
   *
   * @param events - ledger events (live or replayed records).
   * @returns the history projection, ascending by seq.
   * @throws {ValidationError} on duplicate seqs or malformed events.
   */
  project(events: readonly ProjectableEvent[]): HistoryLine[] {
    const sorted = [...events].sort((a, b) => a.seq - b.seq);
    const lines: HistoryLine[] = [];
    let lastSeq = -1;
    for (const event of sorted) {
      if (event.seq === lastSeq) {
        throw new ValidationError(
          "history.invalid_line",
          `duplicate event seq ${event.seq} — the ledger assigns unique seqs`,
          { seq: event.seq, type: event.type },
        );
      }
      lastSeq = event.seq;
      const line = this.projectEvent(event);
      if (line !== null) lines.push(line);
    }
    return lines;
  }

  /**
   * Append one projected event to an existing projection (incremental use).
   *
   * @param lines - current projection (not mutated).
   * @param event - the new ledger event.
   * @returns the new projection with the event's line appended (or the
   *   input array unchanged — well, a copy — when the event is not
   *   projectable).
   * @throws {ValidationError} on append-only violations.
   */
  appendProjected(lines: readonly HistoryLine[], event: ProjectableEvent): HistoryLine[] {
    const line = this.projectEvent(event);
    if (line === null) return [...lines];
    return appendHistoryLine(lines, line);
  }
}
