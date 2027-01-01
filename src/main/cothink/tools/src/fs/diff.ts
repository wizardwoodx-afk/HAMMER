/**
 * Line-based diff engine: LCS-based unified diff used for write previews,
 * approval cards, and verification evidence. Pure TypeScript, no deps.
 */

export interface DiffHunk {
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  readonly lines: readonly DiffLine[];
}

export interface DiffLine {
  readonly kind: "context" | "add" | "remove";
  readonly text: string;
  readonly oldLineNo: number | null;
  readonly newLineNo: number | null;
}

export interface DiffStats {
  readonly additions: number;
  readonly deletions: number;
  readonly contextLines: number;
  readonly hunks: number;
}

const MAX_LCS_CELLS = 4_000_000;
const DEFAULT_CONTEXT = 3;

export function splitLines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  const normalized = text.replace(/\r\n/gu, "\n").replace(/\r/gu, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

interface Op {
  readonly kind: "equal" | "delete" | "insert";
  readonly oldIndex: number;
  readonly newIndex: number;
}

/** Trim common prefix/suffix then run bounded LCS on the remainder. */
export function diffOps(oldLines: readonly string[], newLines: readonly string[]): readonly Op[] {
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
    start += 1;
  }
  let endOld = oldLines.length;
  let endNew = newLines.length;
  while (endOld > start && endNew > start && oldLines[endOld - 1] === newLines[endNew - 1]) {
    endOld -= 1;
    endNew -= 1;
  }
  const prefix: Op[] = [];
  for (let i = 0; i < start; i += 1) {
    prefix.push({ kind: "equal", oldIndex: i, newIndex: i });
  }
  const suffix: Op[] = [];
  for (let i = 0; i < oldLines.length - endOld; i += 1) {
    suffix.push({ kind: "equal", oldIndex: endOld + i, newIndex: endNew + i });
  }
  const midOld = oldLines.slice(start, endOld);
  const midNew = newLines.slice(start, endNew);
  const mid = lcsDiff(midOld, midNew, start);
  return [...prefix, ...mid, ...suffix];
}

function lcsDiff(oldLines: readonly string[], newLines: readonly string[], offset: number): Op[] {
  const rows = oldLines.length;
  const cols = newLines.length;
  if (rows === 0) {
    return newLines.map((_, newIndex) => ({ kind: "insert" as const, oldIndex: -1, newIndex: newIndex + offset }));
  }
  if (cols === 0) {
    return oldLines.map((_, oldIndex) => ({ kind: "delete" as const, oldIndex: oldIndex + offset, newIndex: -1 }));
  }
  if (rows * cols > MAX_LCS_CELLS) {
    // Too large for DP: emit a coarse whole-block replace.
    const ops: Op[] = [];
    for (let i = 0; i < rows; i += 1) {
      ops.push({ kind: "delete", oldIndex: i + offset, newIndex: -1 });
    }
    for (let j = 0; j < cols; j += 1) {
      ops.push({ kind: "insert", oldIndex: -1, newIndex: j + offset });
    }
    return ops;
  }
  const widths = cols + 1;
  const lcs = new Uint32Array((rows + 1) * widths);
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      lcs[i * widths + j] =
        oldLines[i] === newLines[j]
          ? lcs[(i + 1) * widths + j + 1]! + 1
          : Math.max(lcs[(i + 1) * widths + j]!, lcs[i * widths + j + 1]!);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ kind: "equal", oldIndex: i + offset, newIndex: j + offset });
      i += 1;
      j += 1;
    } else if (lcs[(i + 1) * widths + j]! >= lcs[i * widths + j + 1]!) {
      ops.push({ kind: "delete", oldIndex: i + offset, newIndex: -1 });
      i += 1;
    } else {
      ops.push({ kind: "insert", oldIndex: -1, newIndex: j + offset });
      j += 1;
    }
  }
  while (i < rows) {
    ops.push({ kind: "delete", oldIndex: i + offset, newIndex: -1 });
    i += 1;
  }
  while (j < cols) {
    ops.push({ kind: "insert", oldIndex: -1, newIndex: j + offset });
    j += 1;
  }
  return ops;
}

export function buildHunks(ops: readonly Op[], context: number = DEFAULT_CONTEXT): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let current: { lines: DiffLine[] } | null = null;
  let pendingContext: DiffLine[] = [];

  const flush = (): void => {
    if (current !== null && current.lines.length > 0) {
      hunks.push(finalizeHunk(current.lines));
      current = null;
    }
    pendingContext = [];
  };

  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index]!;
    if (op.kind === "equal") {
      const line: DiffLine = { kind: "context", text: "", oldLineNo: op.oldIndex + 1, newLineNo: op.newIndex + 1 };
      if (current !== null) {
        current.lines.push(line);
        if (current.lines.filter((entry) => entry.kind !== "context").length > 0 && trailingContextComplete(current.lines, context, ops, index)) {
          flush();
        }
      } else {
        pendingContext.push(line);
        if (pendingContext.length > context) {
          pendingContext.shift();
        }
      }
      continue;
    }
    if (current === null) {
      current = { lines: [...pendingContext] };
      pendingContext = [];
    }
    if (op.kind === "delete") {
      current.lines.push({ kind: "remove", text: "", oldLineNo: op.oldIndex + 1, newLineNo: null });
    } else {
      current.lines.push({ kind: "add", text: "", oldLineNo: null, newLineNo: op.newIndex + 1 });
    }
  }
  if (current !== null && current.lines.length > 0) {
    hunks.push(finalizeHunk(current.lines));
  }
  return hunks;
}

function trailingContextComplete(lines: readonly DiffLine[], context: number, ops: readonly Op[], index: number): boolean {
  let contextRun = 0;
  for (let i = index + 1; i < ops.length; i += 1) {
    if (ops[i]!.kind !== "equal") {
      return false;
    }
    contextRun += 1;
    if (contextRun >= context) {
      return true;
    }
  }
  return true;
}

function finalizeHunk(lines: readonly DiffLine[]): DiffHunk {
  const oldNos = lines.map((line) => line.oldLineNo).filter((no): no is number => no !== null);
  const newNos = lines.map((line) => line.newLineNo).filter((no): no is number => no !== null);
  return {
    oldStart: oldNos.length > 0 ? oldNos[0]! : 1,
    oldLines: oldNos.length,
    newStart: newNos.length > 0 ? newNos[0]! : 1,
    newLines: newNos.length,
    lines,
  };
}

/** Classic unified-diff text (---/+++/@@ headers), contents attached later. */
export function formatUnifiedDiff(
  oldLines: readonly string[],
  newLines: readonly string[],
  options: { fromLabel?: string; toLabel?: string; context?: number } = {},
): string {
  const ops = diffOps(oldLines, newLines);
  const hunks = buildHunks(ops, options.context ?? DEFAULT_CONTEXT);
  const from = options.fromLabel ?? "a/original";
  const to = options.toLabel ?? "b/proposed";
  const header = `--- ${from}\n+++ ${to}`;
  if (hunks.length === 0) {
    return `${header}\n`;
  }
  const body: string[] = [header];
  for (const hunk of hunks) {
    body.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
    for (const line of hunk.lines) {
      const prefix = line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " ";
      const text = line.kind === "add" ? newLines[(line.newLineNo ?? 1) - 1] ?? "" : oldLines[(line.oldLineNo ?? 1) - 1] ?? "";
      body.push(`${prefix}${text}`);
    }
  }
  return body.join("\n") + "\n";
}

export function diffStats(oldLines: readonly string[], newLines: readonly string[]): DiffStats {
  const ops = diffOps(oldLines, newLines);
  let additions = 0;
  let deletions = 0;
  let contextLines = 0;
  for (const op of ops) {
    if (op.kind === "insert") {
      additions += 1;
    } else if (op.kind === "delete") {
      deletions += 1;
    } else {
      contextLines += 1;
    }
  }
  return { additions, deletions, contextLines, hunks: buildHunks(ops).length };
}

export function hasChanges(oldLines: readonly string[], newLines: readonly string[]): boolean {
  const stats = diffStats(oldLines, newLines);
  return stats.additions > 0 || stats.deletions > 0;
}

/** Apply a diff's intent quickly for undo previews: naive apply not needed. */
export function describeChanges(oldLines: readonly string[], newLines: readonly string[]): string {
  const stats = diffStats(oldLines, newLines);
  if (stats.additions === 0 && stats.deletions === 0) {
    return "No textual changes.";
  }
  const parts: string[] = [];
  if (stats.additions > 0) {
    parts.push(`${stats.additions} added line${stats.additions === 1 ? "" : "s"}`);
  }
  if (stats.deletions > 0) {
    parts.push(`${stats.deletions} removed line${stats.deletions === 1 ? "" : "s"}`);
  }
  return parts.join(", ") + ".";
}
