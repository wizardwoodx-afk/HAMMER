/**
 * Unified diff parse + apply, plus an LCS-based line differ.
 * Implements the Myers-diff output format used by L1 patch proposals and the
 * L4 harness editor. Supports `@@ -a,b +c,d @@` hunk headers, context lines,
 * and tolerant application (fuzzy context matching by line number drift).
 *
 * Paper note: unified diff is the interchange format between the agent's
 * Patch proposals (see core/types) and the sandbox file editor.
 */

/** A single hunk of a unified diff. */
export interface DiffHunk {
  /** 1-based start line in the original (0 means "insert before line 1"). */
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Lines prefixed with ' ', '+', '-' (prefix included). */
  lines: string[];
  /** Header context (text after the @@ markers), may be ''. */
  header?: string;
}

export interface UnifiedDiff {
  /** --- a/path */
  oldFile?: string;
  /** +++ b/path */
  newFile?: string;
  hunks: DiffHunk[];
}

/** Compute LCS-based line diff between two texts, producing hunks with 3 lines of context. */
export function diffLines(oldText: string, newText: string, context = 3): DiffHunk[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const ops = lcsOps(a, b); // sequence of {type:'equal'|'del'|'ins', aIdx, bIdx}
  const hunks: DiffHunk[] = [];
  let i = 0;
  while (i < ops.length) {
    if (ops[i]!.type === 'equal') {
      i++;
      continue;
    }
    // find change region: extend while not equal, but coalesce changes separated by <= 2*context equals
    const start = i;
    let end = i;
    while (end < ops.length) {
      if (ops[end]!.type !== 'equal') {
        end++;
        continue;
      }
      // count run of equals
      let runEnd = end;
      while (runEnd < ops.length && ops[runEnd]!.type === 'equal') runEnd++;
      if (runEnd - end <= context * 2 && runEnd < ops.length) {
        end = runEnd;
        continue;
      }
      break;
    }
    // clamp to ops length; end may point at equals run start
    const from = Math.max(0, start - context);
    const to = Math.min(ops.length, end + context);
    const hunk: DiffHunk = { oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, lines: [] };
    let oldCount = 0;
    let newCount = 0;
    let oldFirst = -1;
    let newFirst = -1;
    for (let k = from; k < to; k++) {
      const op = ops[k]!;
      if (op.type === 'equal') {
        hunk.lines.push(' ' + a[op.aIdx]!);
        oldCount++;
        newCount++;
        if (oldFirst < 0) oldFirst = op.aIdx;
        if (newFirst < 0) newFirst = op.bIdx;
      } else if (op.type === 'del') {
        hunk.lines.push('-' + a[op.aIdx]!);
        oldCount++;
        if (oldFirst < 0) oldFirst = op.aIdx;
        if (newFirst < 0) newFirst = op.bIdx;
      } else {
        hunk.lines.push('+' + b[op.bIdx]!);
        newCount++;
        if (oldFirst < 0) oldFirst = op.aIdx;
        if (newFirst < 0) newFirst = op.bIdx;
      }
    }
    hunk.oldStart = oldFirst + 1; // 1-based; 0 if pure insertion at top
    hunk.newStart = newFirst + 1;
    hunk.oldLines = oldCount;
    hunk.newLines = newCount;
    if (oldFirst === 0 && !hunk.lines.some((l) => l.startsWith('-') || l.startsWith(' '))) hunk.oldStart = 0;
    if (newFirst === 0 && !hunk.lines.some((l) => l.startsWith('+') || l.startsWith(' '))) hunk.newStart = 0;
    hunks.push(hunk);
    i = Math.max(end, start + 1);
  }
  return hunks;
}

/** Render a UnifiedDiff to unified-diff text. */
export function renderDiff(d: UnifiedDiff): string {
  const out: string[] = [];
  if (d.oldFile) out.push(`--- ${d.oldFile}`);
  if (d.newFile) out.push(`+++ ${d.newFile}`);
  for (const h of d.hunks) {
    out.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@${h.header ? ' ' + h.header : ''}`);
    out.push(...h.lines);
  }
  return out.join('\n') + (out.length > 0 ? '\n' : '');
}

/** Parse unified-diff text into a UnifiedDiff structure. */
export function parseDiff(text: string): UnifiedDiff {
  const lines = text.split('\n');
  // drop trailing empty line produced by final newline
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const diff: UnifiedDiff = { hunks: [] };
  let i = 0;
  let current: DiffHunk | null = null;
  const hunkRe = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: ?(.*))?$/;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.startsWith('--- ')) {
      diff.oldFile = line.slice(4);
      i++;
      continue;
    }
    if (line.startsWith('+++ ')) {
      diff.newFile = line.slice(4);
      i++;
      continue;
    }
    const m = hunkRe.exec(line);
    if (m) {
      current = {
        oldStart: Number(m[1]),
        oldLines: m[2] === undefined ? 1 : Number(m[2]),
        newStart: Number(m[3]),
        newLines: m[4] === undefined ? 1 : Number(m[4]),
        lines: [],
        header: m[5] ?? '',
      };
      diff.hunks.push(current);
      i++;
      continue;
    }
    if (current) {
      if (line.startsWith(' ') || line === '' || line.startsWith('+') || line.startsWith('-') || line.startsWith('\\')) {
        current.lines.push(line === '' ? ' ' : line);
        i++;
        continue;
      }
      throw new Error(`unexpected line in diff hunk: ${JSON.stringify(line)}`);
    }
    // ignore garbage before first hunk (e.g. diff --git headers)
    i++;
  }
  return diff;
}

/**
 * Apply a unified diff to `text`. Tolerant: hunks are located by context
 * matching near the declared line numbers with a bounded search window.
 * @throws Error if a hunk cannot be applied.
 */
export function applyDiff(text: string, diff: UnifiedDiff): string {
  let lines = splitLines(text);
  for (const hunk of diff.hunks) {
    lines = applyHunk(lines, hunk);
  }
  return lines.join('\n') + (lines.length > 0 && text.endsWith('\n') ? '\n' : '');
}

/** Apply a parsed diff string directly. */
export function applyDiffText(text: string, diffText: string): string {
  return applyDiff(text, parseDiff(diffText));
}

function applyHunk(lines: string[], hunk: DiffHunk): string[] {
  const old: string[] = [];
  const newL: string[] = [];
  for (const l of hunk.lines) {
    if (l.startsWith(' ') || l.startsWith('\\')) {
      old.push(l.slice(1));
      newL.push(l.slice(1));
    } else if (l.startsWith('-')) {
      old.push(l.slice(1));
    } else if (l.startsWith('+')) {
      newL.push(l.slice(1));
    }
  }
  // search for the old block starting at declared position, expanding window
  const declared = Math.max(0, hunk.oldStart - 1);
  const maxDrift = Math.max(20, lines.length);
  for (let drift = 0; drift <= maxDrift; drift++) {
    for (const pos of drift === 0 ? [declared] : [declared - drift, declared + drift]) {
      if (pos < 0 || pos > lines.length) continue;
      if (matchesAt(lines, pos, old)) {
        const before = lines.slice(0, pos);
        const after = lines.slice(pos + old.length);
        return [...before, ...newL, ...after];
      }
    }
  }
  throw new Error(
    `hunk failed to apply: expected context ${JSON.stringify(old.slice(0, 3))} near line ${hunk.oldStart}`,
  );
}

function matchesAt(lines: string[], pos: number, expected: string[]): boolean {
  if (expected.length === 0) return true; // pure insertion: anywhere valid
  if (pos + expected.length > lines.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (lines[pos + i] !== expected[i]) return false;
  }
  return true;
}

function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

type Op = { type: 'equal' | 'del' | 'ins'; aIdx: number; bIdx: number };

/** Myers-esque LCS over lines (O(n*m) DP — fine for patch-sized inputs). */
function lcsOps(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? (dp[i + 1]![j + 1]! + 1) : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: 'equal', aIdx: i, bIdx: j });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      ops.push({ type: 'del', aIdx: i, bIdx: j });
      i++;
    } else {
      ops.push({ type: 'ins', aIdx: i, bIdx: j });
      j++;
    }
  }
  while (i < n) {
    ops.push({ type: 'del', aIdx: i, bIdx: j });
    i++;
  }
  while (j < m) {
    ops.push({ type: 'ins', aIdx: i, bIdx: j });
    j++;
  }
  return ops;
}
