/**
 * Unified-diff application engine (the back half of `fs.patch`, Spec §3.2).
 *
 * A real `patch(1)`-style applier — not a line-append toy:
 *
 * 1. **Exact context matching** at the hunk's declared position;
 * 2. **offset drift search** — when the file has shifted (earlier hunks,
 *    the model reading a stale copy), the applier searches outward from the
 *    expected line, exactly like GNU patch;
 * 3. **fuzzy line matching** — a context/removal line counts as matching
 *    when its Levenshtein distance from the file line is within
 *    `fuzz * 0.2` of the line length (fuzz 0 = exact only);
 * 4. **creation / deletion** semantics (`/dev/null` sides, `oldCount 0`);
 * 5. **ALL-OR-NOTHING** — the new content is computed fully in memory; if
 *    any hunk fails to match anywhere, NOTHING is written and every failure
 *    is reported as a structured conflict for the model to fix and retry.
 */

import type { DiffLine, ParsedDiffFile, ParsedHunk } from "./parsePatch";
import { isCreation, isDeletion } from "./parsePatch";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** One failed hunk with a model-actionable reason. */
export interface PatchConflict {
  /** The raw `@@ … @@` header of the failed hunk. */
  hunkHeader: string;
  /** Human-readable reason: expected vs found, at which position. */
  reason: string;
}

export interface ApplyPatchOk {
  ok: true;
  /** The fully-computed new file content. Write only on total success. */
  content: string;
  /** Number of hunks applied (all of them — partial application never happens). */
  appliedHunks: number;
  /** True when the diff deletes the file entirely (write = remove). */
  deleted: boolean;
}

export interface ApplyPatchFail {
  ok: false;
  conflicts: PatchConflict[];
  /** Always 0 under all-or-nothing semantics — nothing was applied. */
  appliedHunks: 0;
}

export type ApplyPatchResult = ApplyPatchOk | ApplyPatchFail;

export interface ApplyPatchOptions {
  /**
   * Fuzziness 0–2 (default 1, mirroring `patch -F`):
   * - 0 → exact context match required;
   * - 1 → lines match within a Levenshtein ratio of 0.2;
   * - 2 → ratio 0.4, for diffs the model reconstructed from memory.
   */
  fuzz?: number;
  /** Maximum |offset| to search around the declared position (default 400 lines). */
  maxOffsetDrift?: number;
}

// ---------------------------------------------------------------------------
// Levenshtein line similarity
// ---------------------------------------------------------------------------

/** Lines longer than this skip fuzzy matching (cost guard; exact only). */
const FUZZY_MAX_LINE_LENGTH = 2000;

/**
 * Classic two-row Levenshtein edit distance between two strings.
 * O(len(a)·len(b)) time, O(min) space. When `maxDistance` is provided the
 * computation bails out early once the distance provably exceeds it —
 * the fuzzy matcher only needs "within threshold or not", making line
 * comparisons O(len · threshold) instead of O(len²).
 */
export function levenshtein(a: string, b: string, maxDistance?: number): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  // Ensure `b` is the shorter row.
  if (b.length > a.length) [a, b] = [b, a];
  const bLen = b.length;
  if (maxDistance !== undefined && Math.abs(a.length - b.length) > maxDistance) {
    return maxDistance + 1; // length gap alone already exceeds the budget
  }
  let prev = new Array<number>(bLen + 1);
  let cur = new Array<number>(bLen + 1);
  for (let j = 0; j <= bLen; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = cur[0]!;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= bLen; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(cur[j - 1]! + 1, prev[j]! + 1, prev[j - 1]! + cost);
      if (cur[j]! < rowMin) rowMin = cur[j]!;
    }
    if (maxDistance !== undefined && rowMin > maxDistance) {
      return maxDistance + 1; // every completion of this row is over budget
    }
    const swap = prev;
    prev = cur;
    cur = swap;
  }
  return prev[bLen] ?? 0;
}

/**
 * Levenshtein distance ratio between two lines in `[0, 1]` (0 = identical).
 * Uses the bounded {@link levenshtein} when a threshold is supplied.
 */
export function lineDistanceRatio(a: string, b: string, maxRatio?: number): number {
  if (a === b) return 0;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 0;
  if (maxRatio === undefined) {
    return levenshtein(a, b) / maxLen;
  }
  const budget = Math.ceil(maxLen * maxRatio);
  const distance = levenshtein(a, b, budget);
  return distance / maxLen;
}

// ---------------------------------------------------------------------------
// Working representation
// ---------------------------------------------------------------------------

/**
 * The file as a list of lines. `trailingNewline` records whether the
 * original content ended with `\n` so the result preserves it (unless the
 * hunk's last line is marked `\ No newline at end of file`).
 */
interface LineBuffer {
  lines: string[];
  trailingNewline: boolean;
}

function toBuffer(content: string): LineBuffer {
  if (content === "") return { lines: [], trailingNewline: false };
  const trailingNewline = content.endsWith("\n");
  const lines = (trailingNewline ? content.slice(0, -1) : content).split("\n");
  return { lines, trailingNewline };
}

function fromBuffer(buf: LineBuffer, lastNoNewline: boolean): string {
  if (buf.lines.length === 0) return "";
  const joined = buf.lines.join("\n");
  if (lastNoNewline) return joined;
  return buf.trailingNewline ? joined + "\n" : joined;
}

/** The old-file lines a hunk expects (context + removed, in order). */
function oldLinesOf(hunk: ParsedHunk): Array<{ line: DiffLine; index: number }> {
  const out: Array<{ line: DiffLine; index: number }> = [];
  hunk.lines.forEach((line, index) => {
    if (line.type === " " || line.type === "-") out.push({ line, index });
  });
  return out;
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/** A candidate match outcome for one hunk. */
interface MatchAttempt {
  matched: boolean;
  /** 0-based index in the file where the hunk's old lines begin. */
  position: number;
  /** Fuzzy mismatch count (0 for exact matches) — used to pick the best. */
  fuzzyMismatches: number;
  /** First differing pair, for conflict reporting. */
  firstDiff?: { expected: string; actual: string | undefined; offsetInHunk: number };
}

/** Compare the hunk's old lines against `lines[start..]` with fuzziness. */
function tryMatchAt(
  hunk: ParsedHunk,
  buf: LineBuffer,
  start: number,
  maxRatio: number,
): MatchAttempt {
  const oldLines = oldLinesOf(hunk);
  let fuzzyMismatches = 0;
  for (let k = 0; k < oldLines.length; k++) {
    const entry = oldLines[k]!;
    const actual = buf.lines[start + k];
    if (actual === undefined) {
      return {
        matched: false,
        position: start,
        fuzzyMismatches,
        firstDiff: {
          expected: entry.line.text,
          actual: undefined,
          offsetInHunk: entry.index,
        },
      };
    }
    if (actual === entry.line.text) continue;
    if (maxRatio > 0 && actual.length <= FUZZY_MAX_LINE_LENGTH) {
      const ratio = lineDistanceRatio(actual, entry.line.text, maxRatio);
      if (ratio <= maxRatio) {
        fuzzyMismatches++;
        continue;
      }
    }
    return {
      matched: false,
      position: start,
      fuzzyMismatches,
      firstDiff: { expected: entry.line.text, actual, offsetInHunk: entry.index },
    };
  }
  return { matched: true, position: start, fuzzyMismatches };
}

/**
 * Find the best position for a hunk: exact match preferred, then fewest
 * fuzzy mismatches, then smallest |offset| from the declared position.
 * Searches outward from the expected line (GNU patch behavior).
 */
function findMatch(
  hunk: ParsedHunk,
  buf: LineBuffer,
  expected: number,
  maxRatio: number,
  maxDrift: number,
): MatchAttempt {
  const span = oldLinesOf(hunk).length;
  const upper = buf.lines.length - span; // last valid start index
  let best: MatchAttempt | null = null;

  const consider = (pos: number): void => {
    if (pos < 0 || pos > upper) return;
    const attempt = tryMatchAt(hunk, buf, pos, maxRatio);
    const better =
      best === null ||
      (attempt.matched && !best.matched) ||
      (attempt.matched === best.matched &&
        (attempt.fuzzyMismatches < best.fuzzyMismatches ||
          (attempt.fuzzyMismatches === best.fuzzyMismatches &&
            Math.abs(pos - expected) < Math.abs(best.position - expected))));
    if (better) best = attempt;
  };

  consider(expected);
  for (let drift = 1; drift <= maxDrift; drift++) {
    consider(expected + drift);
    consider(expected - drift);
    // Early exit: an exact match at minimal offset is unbeatable.
    const candidate = best as MatchAttempt | null;
    if (candidate?.matched && candidate.fuzzyMismatches === 0) break;
  }
  return (
    best ?? {
      matched: false,
      position: Math.max(0, Math.min(expected, Math.max(0, upper))),
      fuzzyMismatches: 0,
      firstDiff: {
        expected: oldLinesOf(hunk)[0]?.line.text ?? "",
        actual: buf.lines[Math.max(0, Math.min(expected, Math.max(0, upper)))],
        offsetInHunk: 0,
      },
    }
  );
}

// ---------------------------------------------------------------------------
// Application
// ---------------------------------------------------------------------------

/**
 * Apply a parsed file diff to `source` content.
 *
 * Semantics (all-or-nothing):
 * - hunks are applied in order; each may land at a drifted position;
 * - the file content is rebuilt completely in memory;
 * - if ANY hunk fails to match at ANY position, the whole application
 *   fails with one conflict entry per failing hunk and `appliedHunks: 0`;
 * - creation (`/dev/null` old side or `oldCount 0` on a fresh file) builds
 *   the file from the added lines;
 * - deletion (all `newCount 0`, or `/dev/null` new side) returns
 *   `deleted: true` with empty content — the caller decides removal.
 *
 * @param source  - The current file content ("" for a new file).
 * @param file    - The parsed diff file record.
 * @param options - Fuzziness and drift bounds.
 */
export function applyPatchToContent(
  source: string,
  file: ParsedDiffFile,
  options: ApplyPatchOptions = {},
): ApplyPatchResult {
  const fuzz = clamp(options.fuzz ?? 1, 0, 2);
  const maxDrift = options.maxOffsetDrift ?? 400;
  const maxRatio = 0.2 * fuzz;

  if (file.hunks.length === 0) {
    return { ok: true, content: source, appliedHunks: 0, deleted: false };
  }

  // --- creation ---------------------------------------------------------------
  if (isCreation(file) && source === "") {
    const added: string[] = [];
    let lastNoNewline = false;
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (line.type === "+") {
          added.push(line.text);
          lastNoNewline = line.noNewline === true;
        } else if (line.type === "-") {
          return {
            ok: false,
            conflicts: [
              {
                hunkHeader: hunk.header,
                reason: "Creation diff must contain only '+' lines (a '-' line was found)",
              },
            ],
            appliedHunks: 0,
          };
        }
      }
    }
    const buf: LineBuffer = { lines: added, trailingNewline: added.length > 0 };
    return { ok: true, content: fromBuffer(buf, lastNoNewline), appliedHunks: file.hunks.length, deleted: false };
  }

  // --- deletion -----------------------------------------------------------------
  if (isDeletion(file)) {
    // Verify the old side actually matches the file before declaring victory.
    const conflicts: PatchConflict[] = [];
    let offset = 0;
    for (const hunk of file.hunks) {
      const expected = hunk.oldStart - 1 + offset;
      const match = findMatch(hunk, toBuffer(source), expected, maxRatio, maxDrift);
      if (!match.matched) {
        conflicts.push(conflictOf(hunk, match, maxDrift));
        continue;
      }
      offset += hunk.newCount - hunk.oldCount;
    }
    if (conflicts.length > 0) return { ok: false, conflicts, appliedHunks: 0 };
    return { ok: true, content: "", appliedHunks: file.hunks.length, deleted: true };
  }

  // --- general application -------------------------------------------------------
  const buf = toBuffer(source);
  const conflicts: PatchConflict[] = [];
  // Applied hunks are collected as segments: for each hunk we record
  // {start, end, replacement} over the ORIGINAL line indexing, then splice
  // all at once — cleaner than mutating the buffer mid-iteration.
  interface Segment {
    start: number;
    end: number; // exclusive
    replacement: string[];
  }
  const segments: Segment[] = [];
  let cumulativeOffset = 0;
  let lastNoNewline = false;

  for (const hunk of file.hunks) {
    // For insert-only hunks (oldCount 0), oldStart is the line AFTER which
    // to insert; the expected 0-based position is oldStart, not oldStart-1.
    const declared = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
    const expected = Math.max(0, declared + cumulativeOffset);
    const match = findMatch(hunk, buf, expected, maxRatio, maxDrift);
    if (!match.matched) {
      conflicts.push(conflictOf(hunk, match, maxDrift));
      continue;
    }

    const start = match.position;
    const oldSpan = oldLinesOf(hunk).length;
    const end = start + oldSpan;
    const replacement: string[] = [];
    let cursor = start;
    for (const line of hunk.lines) {
      if (line.type === " ") {
        // Keep the FILE's line (fuzzy-matched context keeps local content).
        replacement.push(buf.lines[cursor] ?? line.text);
        cursor++;
      } else if (line.type === "-") {
        cursor++; // consumed, not emitted
      } else {
        replacement.push(line.text);
        if (line.noNewline) lastNoNewline = true;
      }
    }
    segments.push({ start, end, replacement });
    cumulativeOffset += replacement.length - (end - start);
  }

  if (conflicts.length > 0) {
    return { ok: false, conflicts, appliedHunks: 0 };
  }

  // Defensive overlap check: the PARSER already rejects overlapping hunks,
  // but drifted matches could still land two segments on the same lines —
  // splicing would then silently drop content. Fail loudly instead.
  for (let i = 1; i < segments.length; i++) {
    const prev = segments[i - 1]!;
    const seg = segments[i]!;
    if (seg.start < prev.end) {
      return {
        ok: false,
        conflicts: [
          {
            hunkHeader: file.hunks[i]?.header ?? "(hunk)",
            reason:
              `Hunk ${i + 1} matched at line ${seg.start + 1}, overlapping the previous hunk ` +
              `which covers up to line ${prev.end}. The context lines are ambiguous (repeated ` +
              `code block?). Add more unique context lines to the hunks and retry.`,
          },
        ],
        appliedHunks: 0,
      };
    }
  }

  // Splice all segments (verified disjoint above).
  const out: string[] = [];
  let consumed = 0;
  for (const seg of segments) {
    // Copy the untouched region before this segment.
    while (consumed < seg.start) {
      out.push(buf.lines[consumed] ?? "");
      consumed++;
    }
    out.push(...seg.replacement);
    consumed = seg.end;
  }
  while (consumed < buf.lines.length) {
    out.push(buf.lines[consumed] ?? "");
    consumed++;
  }

  const result: LineBuffer = { lines: out, trailingNewline: buf.trailingNewline };
  return {
    ok: true,
    content: fromBuffer(result, lastNoNewline && out.length > 0),
    appliedHunks: segments.length,
    deleted: false,
  };
}

/** Build a model-actionable conflict from a failed match. */
function conflictOf(hunk: ParsedHunk, match: MatchAttempt, maxDrift: number): PatchConflict {
  const diff = match.firstDiff;
  const expectedLine = diff ? diff.expected : "(context)";
  const actualLine = diff?.actual ?? "(end of file)";
  const clip = (s: string, max = 80): string =>
    s.length <= max ? s : `${s.slice(0, max - 1)}…`;
  return {
    hunkHeader: hunk.header,
    reason:
      `Context does not match anywhere within ±${maxDrift} lines of the declared position ` +
      `(fuzzy tolerance applied). Best candidate at line ${match.position + 1}: ` +
      `diff expected "${clip(expectedLine)}" but file has "${clip(actualLine)}". ` +
      `Re-read the file around that line and regenerate the hunk.`,
  };
}

/** Clamp helper. */
function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

/** Line-change counts of a parsed file diff. */
export interface DiffStats {
  /** Number of `+` lines across all hunks. */
  additions: number;
  /** Number of `-` lines across all hunks. */
  deletions: number;
  /** Number of context lines. */
  context: number;
  /** Number of hunks. */
  hunks: number;
}

/**
 * Summarize a parsed file diff into line counts — the same shape
 * `git.diff --numstat` reports, computed from the parsed hunks so callers
 * (tests, the verifier's diff checks) can assert on patch content without
 * spawning git.
 */
export function diffStatsOf(file: ParsedDiffFile): DiffStats {
  let additions = 0;
  let deletions = 0;
  let context = 0;
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      if (line.type === "+") additions++;
      else if (line.type === "-") deletions++;
      else context++;
    }
  }
  return { additions, deletions, context, hunks: file.hunks.length };
}
