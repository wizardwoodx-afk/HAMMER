// ============================================================================
// UNIFIED DIFF ENGINE — Myers O(ND) with bounded fallbacks
// ----------------------------------------------------------------------------
//
// A dependency-free line diff producing the shared DiffPreview/DiffHunk
// contract (unified format):
//   1. histogram-ish trim of the common prefix/suffix;
//   2. Myers O(ND) middle-snake edit script with a 256-edit cap;
//   3. beyond the cap (heavily divergent cores <= 2000 lines each) an
//      LCS dynamic-programming script;
//   4. anything larger degrades to a coarse whole-region replacement.
// Also provides token-level wordDiff for intra-line highlighting and
// applyUnifiedPatch for the approval Accept path. Nothing throws; inputs are
// bounded (maxLines, default 5000) and patch application is fuzz-tolerant.
// ============================================================================

import { domainError } from '../shared/wireErrors';
import { err, ok, type Result } from './types';
import type { DiffHunk, DiffPreview } from '../shared/apiContracts';

// ---------------------------------------------------------------------------
// Options & shared types
// ---------------------------------------------------------------------------

export interface DiffOptions {
  /** Path label carried on the preview (VFS path or display name). */
  readonly path?: string;
  /** Context lines wrapped around each change (default 3). */
  readonly context?: number;
  /** Hard input cap per side in lines (default 5000). */
  readonly maxLines?: number;
}

type Op =
  | { readonly type: 'same'; readonly a: number; readonly b: number }
  | { readonly type: 'del'; readonly a: number }
  | { readonly type: 'add'; readonly b: number };

const DEFAULT_CONTEXT = 3;
const DEFAULT_MAX_LINES = 5_000;
/** Myers edit-distance cap before falling back to LCS / coarse. */
const MYERS_D_CAP = 256;
/** Cores up to this size may use the O(n*m) LCS table. */
const LCS_MAX_LINES = 2_000;

// ---------------------------------------------------------------------------
// Line utilities
// ---------------------------------------------------------------------------

/** Split into lines (LF or CRLF); a trailing newline does not add a line. */
export function splitDiffLines(text: string): string[] {
  if (text.length === 0) return [];
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

// ---------------------------------------------------------------------------
// Myers O(ND)
// ---------------------------------------------------------------------------

/** Myers edit script between two token arrays; null when D exceeds the cap. */
function myersOps(a: string[], b: string[], dCap: number): Op[] | null {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  if (n === 0) return b.map((_, j) => ({ type: 'add', b: j }) as Op);
  if (m === 0) return a.map((_, i) => ({ type: 'del', a: i }) as Op);

  const offset = n + m;
  const width = 2 * (n + m) + 1;
  const v = new Int32Array(width);
  const trace: Int32Array[] = [];
  let foundD = -1;

  outer: for (let d = 0; d <= Math.min(dCap, n + m); d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[k - 1 + offset] < v[k + 1 + offset])) {
        x = v[k + 1 + offset];
      } else {
        x = v[k - 1 + offset] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[k + offset] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break outer;
      }
    }
  }
  if (foundD < 0) return null;

  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = foundD; d >= 1; d -= 1) {
    const w = trace[d];
    if (w === undefined) return null;
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && w[k - 1 + offset] < w[k + 1 + offset])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = w[prevK + offset];
    const prevY = prevX - prevK;
    if (prevX < 0 || prevX > x || prevY < 0 || prevY > y || x - prevX + y - prevY > 1) {
      return null; // corrupt-trace guard (defensive; should not happen)
    }
    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      ops.push({ type: 'same', a: x, b: y });
    }
    if (x === prevX) {
      y -= 1;
      ops.push({ type: 'add', b: y });
    } else {
      x -= 1;
      ops.push({ type: 'del', a: x });
    }
  }
  if (x !== y) return null; // remaining path must be the k=0 diagonal
  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    ops.push({ type: 'same', a: x, b: y });
  }
  ops.reverse();
  return ops;
}

// ---------------------------------------------------------------------------
// LCS dynamic programming (bounded cores)
// ---------------------------------------------------------------------------

/** Classic LCS backtrack over cores <= LCS_MAX_LINES per side. */
function lcsOps(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const stride = m + 1;
  const len = new Uint16Array((n + 1) * stride);
  const dir = new Uint8Array((n + 1) * stride); // 0 = del a[i], 1 = add b[j], 2 = same
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      const here = i * stride + j;
      if (a[i] === b[j]) {
        len[here] = len[(i + 1) * stride + (j + 1)] + 1;
        dir[here] = 2;
      } else if (len[(i + 1) * stride + j] >= len[i * stride + (j + 1)]) {
        len[here] = len[(i + 1) * stride + j];
        dir[here] = 0;
      } else {
        len[here] = len[i * stride + (j + 1)];
        dir[here] = 1;
      }
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const d = dir[i * stride + j];
    if (d === 2) {
      ops.push({ type: 'same', a: i, b: j });
      i += 1;
      j += 1;
    } else if (d === 0) {
      ops.push({ type: 'del', a: i });
      i += 1;
    } else {
      ops.push({ type: 'add', b: j });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ type: 'del', a: i });
    i += 1;
  }
  while (j < m) {
    ops.push({ type: 'add', b: j });
    j += 1;
  }
  return ops;
}

/** Coarse whole-region replacement (dissimilar cores too large for LCS). */
function coarseOps(a: string[], b: string[]): Op[] {
  return [
    ...a.map((_, i) => ({ type: 'del', a: i }) as Op),
    ...b.map((_, j) => ({ type: 'add', b: j }) as Op),
  ];
}

// ---------------------------------------------------------------------------
// diffLines
// ---------------------------------------------------------------------------

function coreOps(a: string[], b: string[]): Op[] {
  const myers = myersOps(a, b, MYERS_D_CAP);
  if (myers !== null) return myers;
  if (a.length <= LCS_MAX_LINES && b.length <= LCS_MAX_LINES) return lcsOps(a, b);
  return coarseOps(a, b);
}

interface AnnotatedLine {
  readonly type: 'add' | 'del' | 'context';
  readonly text: string;
  readonly oldNumber: number | null;
  readonly newNumber: number | null;
}

/**
 * Produce a unified DiffPreview between two texts. Sides beyond maxLines are
 * truncated (bounded behavior); identical inputs produce an empty hunk list.
 */
export function diffLines(oldText: string, newText: string, opts: DiffOptions = {}): DiffPreview {
  const context = Math.max(0, Math.min(Math.trunc(opts.context ?? DEFAULT_CONTEXT), 16));
  const maxLines = Math.max(10, Math.min(Math.trunc(opts.maxLines ?? DEFAULT_MAX_LINES), 20_000));

  const oldAll = splitDiffLines(oldText).slice(0, maxLines);
  const newAll = splitDiffLines(newText).slice(0, maxLines);

  // Common prefix / suffix trim (the "histogram-ish" fast path).
  let prefix = 0;
  while (prefix < oldAll.length && prefix < newAll.length && oldAll[prefix] === newAll[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < oldAll.length - prefix
    && suffix < newAll.length - prefix
    && oldAll[oldAll.length - 1 - suffix] === newAll[newAll.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const oldCore = oldAll.slice(prefix, oldAll.length - suffix);
  const newCore = newAll.slice(prefix, newAll.length - suffix);

  const ops: Op[] = [];
  for (let i = 0; i < prefix; i += 1) ops.push({ type: 'same', a: i, b: i });
  for (const op of coreOps(oldCore, newCore)) {
    if (op.type === 'same') ops.push({ type: 'same', a: op.a + prefix, b: op.b + prefix });
    else if (op.type === 'del') ops.push({ type: 'del', a: op.a + prefix });
    else ops.push({ type: 'add', b: op.b + prefix });
  }
  const oldSuffixStart = oldAll.length - suffix;
  const newSuffixStart = newAll.length - suffix;
  for (let i = 0; i < suffix; i += 1) {
    ops.push({ type: 'same', a: oldSuffixStart + i, b: newSuffixStart + i });
  }

  // Annotate with 1-based line numbers.
  const annotated: AnnotatedLine[] = ops.map((op) => {
    if (op.type === 'same') {
      return { type: 'context' as const, text: oldAll[op.a], oldNumber: op.a + 1, newNumber: op.b + 1 };
    }
    if (op.type === 'del') {
      return { type: 'del' as const, text: oldAll[op.a], oldNumber: op.a + 1, newNumber: null };
    }
    return { type: 'add' as const, text: newAll[op.b], oldNumber: null, newNumber: op.b + 1 };
  });

  let additions = 0;
  let deletions = 0;
  for (const line of annotated) {
    if (line.type === 'add') additions += 1;
    else if (line.type === 'del') deletions += 1;
  }

  // Group change indices into hunk regions (merged when within 2*context + 1).
  const changeIndices: number[] = [];
  annotated.forEach((line, index) => {
    if (line.type !== 'context') changeIndices.push(index);
  });
  if (changeIndices.length === 0) {
    return { path: opts.path ?? '(untitled)', hunks: [], additions: 0, deletions: 0, format: 'unified' };
  }

  const regions: Array<[number, number]> = [];
  for (const index of changeIndices) {
    const start = Math.max(0, index - context);
    const end = Math.min(annotated.length - 1, index + context);
    const last = regions[regions.length - 1];
    if (last !== undefined && start <= last[1] + 1) {
      last[1] = Math.max(last[1], end);
    } else {
      regions.push([start, end]);
    }
  }

  const hunks: DiffHunk[] = regions.map(([start, end]) => {
    const slice = annotated.slice(start, end + 1);
    const firstOld = slice.find((l) => l.oldNumber !== null)?.oldNumber ?? null;
    const firstNew = slice.find((l) => l.newNumber !== null)?.newNumber ?? null;
    // Pure insertions anchor to the line BEFORE the hunk (GNU convention).
    const oldStart = firstOld ?? ((start > 0 ? annotated[start - 1].oldNumber : null) ?? 0);
    const newStart = firstNew ?? ((start > 0 ? annotated[start - 1].newNumber : null) ?? 0);
    const oldCount = slice.filter((l) => l.oldNumber !== null).length;
    const newCount = slice.filter((l) => l.newNumber !== null).length;
    const oldPart = oldCount === 1 ? `${oldStart}` : `${oldStart},${oldCount}`;
    const newPart = newCount === 1 ? `${newStart}` : `${newStart},${newCount}`;
    return {
      oldStart,
      oldLines: oldCount,
      newStart,
      newLines: newCount,
      header: `@@ -${oldPart} +${newPart} @@`,
      lines: slice.map((l) => ({
        type: l.type,
        text: l.text,
        oldNumber: l.oldNumber,
        newNumber: l.newNumber,
      })),
    };
  });

  return { path: opts.path ?? '(untitled)', hunks, additions, deletions, format: 'unified' };
}

// ---------------------------------------------------------------------------
// wordDiff — token-level intra-line highlight
// ---------------------------------------------------------------------------

export interface WordSegment {
  readonly text: string;
  readonly changed: boolean;
}

/**
 * Token-level diff of two lines (whitespace preserved). The returned segments
 * reconstruct the NEW line; tokens that could not be matched in the old line
 * carry changed=true. Tokens beyond the Myers cap degrade to common
 * prefix/suffix matching.
 */
export function wordDiff(oldLine: string, newLine: string): WordSegment[] {
  const oldTokens = oldLine.match(/\s+|\S+/g) ?? [];
  const newTokens = newLine.match(/\s+|\S+/g) ?? [];
  if (oldTokens.length === 0 && newTokens.length === 0) return [];

  const ops = myersOps(oldTokens, newTokens, MYERS_D_CAP) ?? (() => {
    // Fallback: common prefix/suffix, everything between is changed.
    const fallback: Op[] = [];
    let p = 0;
    while (p < oldTokens.length && p < newTokens.length && oldTokens[p] === newTokens[p]) {
      fallback.push({ type: 'same', a: p, b: p });
      p += 1;
    }
    let s = 0;
    while (
      s < oldTokens.length - p
      && s < newTokens.length - p
      && oldTokens[oldTokens.length - 1 - s] === newTokens[newTokens.length - 1 - s]
    ) {
      s += 1;
    }
    for (let i = p; i < oldTokens.length - s; i += 1) fallback.push({ type: 'del', a: i });
    for (let j = p; j < newTokens.length - s; j += 1) fallback.push({ type: 'add', b: j });
    for (let i = 0; i < s; i += 1) {
      fallback.push({ type: 'same', a: oldTokens.length - s + i, b: newTokens.length - s + i });
    }
    return fallback;
  })();

  const segments: WordSegment[] = [];
  const push = (text: string, changed: boolean): void => {
    const last = segments[segments.length - 1];
    if (last !== undefined && last.changed === changed) {
      segments[segments.length - 1] = { text: last.text + text, changed };
    } else {
      segments.push({ text, changed });
    }
  };
  for (const op of ops) {
    if (op.type === 'same') push(newTokens[op.b], false);
    else if (op.type === 'add') push(newTokens[op.b], true);
    // 'del' ops are old-side only and intentionally omitted.
  }
  return segments;
}

// ---------------------------------------------------------------------------
// applyUnifiedPatch — the approval Accept path
// ---------------------------------------------------------------------------

const FUZZ_RANGE = 100;

function hunkOldSide(hunk: DiffHunk): string[] {
  return hunk.lines.filter((l) => l.type !== 'add').map((l) => l.text);
}

function hunkNewSide(hunk: DiffHunk): string[] {
  return hunk.lines.filter((l) => l.type !== 'del').map((l) => l.text);
}

function matchesAt(original: string[], position: number, expected: string[]): boolean {
  if (position < 0 || position + expected.length > original.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    if (original[position + i] !== expected[i]) return false;
  }
  return true;
}

/**
 * Apply unified-diff hunks to an original text. Hunks are located at their
 * declared oldStart with a +/-FUZZ_RANGE search when drifted; mismatched or
 * overlapping hunks produce a precise INVALID_INPUT error (never throws).
 */
export function applyUnifiedPatch(original: string, hunks: ReadonlyArray<DiffHunk>): Result<string> {
  const originalLines = splitDiffLines(original);
  const hadTrailingNewline = original.length > 0 && /\n$/.test(original);
  const ordered = [...hunks].sort((x, y) => x.oldStart - y.oldStart);

  const result: string[] = [];
  let cursor = 0;
  for (let h = 0; h < ordered.length; h += 1) {
    const hunk = ordered[h];
    const oldSide = hunkOldSide(hunk);
    const newSide = hunkNewSide(hunk);

    // Pure insertions (oldLines === 0) anchor AFTER the declared oldStart,
    // whose number is the line preceding the insertion.
    let position = hunk.oldLines === 0 ? hunk.oldStart : hunk.oldStart - 1;
    if (!matchesAt(originalLines, position, oldSide)) {
      let found = -1;
      for (let drift = 0; drift <= FUZZ_RANGE && found < 0; drift += 1) {
        if (matchesAt(originalLines, position - drift, oldSide)) found = position - drift;
        else if (matchesAt(originalLines, position + drift, oldSide)) found = position + drift;
      }
      if (found < 0) {
        return err(domainError('INVALID_INPUT', `Patch hunk ${h + 1} ('${hunk.header}') does not match the original text.`, {
          details: { hunk: h + 1, header: hunk.header },
        }));
      }
      position = found;
    }
    if (position < cursor) {
      return err(domainError('INVALID_INPUT', `Patch hunk ${h + 1} ('${hunk.header}') overlaps or reorders a previously applied hunk.`, {
        details: { hunk: h + 1, header: hunk.header },
      }));
    }
    result.push(...originalLines.slice(cursor, position));
    result.push(...newSide);
    cursor = position + oldSide.length;
  }
  result.push(...originalLines.slice(cursor));

  const joined = result.length === 0 ? '' : result.join('\n') + (hadTrailingNewline ? '\n' : '');
  return ok(joined);
}

// ---------------------------------------------------------------------------
// stats
// ---------------------------------------------------------------------------

/** Additions/deletions rollup of a preview. */
export function stats(preview: DiffPreview): { additions: number; deletions: number } {
  return { additions: preview.additions, deletions: preview.deletions };
}
