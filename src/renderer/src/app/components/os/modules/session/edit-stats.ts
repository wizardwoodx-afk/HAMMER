/* ============================================================================
   SESSION · EDIT STATS
   ----------------------------------------------------------------------------
   Honest per-file line counts for the tools that change files, derived from
   what the tool actually received and reported — never fabricated:
     · write_file    → line count of the content argument (removed 0)
     · edit_file     → line diff of old_text → new_text, × the occurrence
                       count the tool reported for replace_all
     · apply_changes → the tool's own outcome report (`Applied N edits…`,
                       body rows `  path  +A −R`, `Total  +A −R`)
   A failed call, a dry run, or a call whose arguments never reached this
   window yields undefined so the card is simply not shown.
   ========================================================================= */

export interface FileEditStat {
  path: string;
  added: number;
  removed: number;
}

/** Cells of the subsequence table; past this the middle counts as one block. */
const LCS_CELLS = 2_000_000;

function toLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Line-level added/removed counts between two snippets (same LCS as the
    backend's approval diff, counts only). */
export function lineDiffStat(before: string, after: string): { added: number; removed: number } {
  const from = toLines(before);
  const to = toLines(after);
  let head = 0;
  while (head < from.length && head < to.length && from[head] === to[head]) head++;
  let tailFrom = from.length;
  let tailTo = to.length;
  while (tailFrom > head && tailTo > head && from[tailFrom - 1] === to[tailTo - 1]) {
    tailFrom--;
    tailTo--;
  }
  const midFrom = from.slice(head, tailFrom);
  const midTo = to.slice(head, tailTo);
  if (!midFrom.length) return { added: midTo.length, removed: 0 };
  if (!midTo.length) return { added: 0, removed: midFrom.length };
  if (midFrom.length * midTo.length > LCS_CELLS) {
    return { added: midTo.length, removed: midFrom.length };
  }

  const rows = midFrom.length;
  const cols = midTo.length;
  const table: Uint32Array[] = [];
  for (let row = 0; row <= rows; row++) table.push(new Uint32Array(cols + 1));
  for (let row = rows - 1; row >= 0; row--) {
    for (let col = cols - 1; col >= 0; col--) {
      table[row]![col] =
        midFrom[row] === midTo[col]
          ? table[row + 1]![col + 1]! + 1
          : Math.max(table[row + 1]![col]!, table[row]![col + 1]!);
    }
  }

  let added = 0;
  let removed = 0;
  let row = 0;
  let col = 0;
  while (row < rows && col < cols) {
    if (midFrom[row] === midTo[col]) {
      row++;
      col++;
    } else if (table[row + 1]![col]! >= table[row]![col + 1]!) {
      removed++;
      row++;
    } else {
      added++;
      col++;
    }
  }
  removed += rows - row;
  added += cols - col;
  return { added, removed };
}

const PATCH_BODY = /^ {2}(.+?) {2}\+(\d+) −(\d+)$/;

/** Reads the `apply_changes` outcome report. Dry runs and failed batches
    wrote nothing, so they yield undefined. */
export function parsePatchOutput(output: string): FileEditStat[] | undefined {
  if (!output) return undefined;
  const lines = output.split(/\r?\n/);
  const head = lines[0] ?? "";
  if (!/^Applied \d+ edit/.test(head)) return undefined;
  const out: FileEditStat[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith("Total ")) break;
    const match = PATCH_BODY.exec(line);
    if (!match) continue;
    const path = match[1]!.trim();
    if (!path) continue;
    out.push({ path, added: Number(match[2]), removed: Number(match[3]) });
  }
  return out.length > 0 ? out : undefined;
}

function readArgs(args: unknown): Record<string, unknown> | undefined {
  let value = args;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function pathFromWrote(output: string): string {
  const match = /^Wrote \d+ bytes to (.+?)(?: — cannot be undone:.*)?$/m.exec(output);
  return match ? match[1]!.trim() : "";
}

/** The per-file line stats for one tool call, or undefined when the call is
    not a file-changing tool or its facts never reached this window. */
export function editStatsFromCall(
  name: string,
  args: unknown,
  output: string,
): FileEditStat[] | undefined {
  const lower = name.toLowerCase();
  const short = lower.split(/[.:]/).pop() ?? lower;
  const out = output ?? "";

  if (short === "apply_changes") {
    const parsed = parsePatchOutput(out);
    if (parsed) return parsed;
    if (out.trim() && !/^Applied \d+ edit/.test(out.trim())) return undefined;
    const parsedArgs = readArgs(args);
    const edits = Array.isArray(parsedArgs?.edits) ? (parsedArgs!.edits as unknown[]) : [];
    const byPath = new Map<string, FileEditStat>();
    for (const raw of edits) {
      if (!raw || typeof raw !== "object") continue;
      const edit = raw as Record<string, unknown>;
      const path = typeof edit.path === "string" ? edit.path : "";
      if (!path) continue;
      let added = 0;
      let removed = 0;
      if (typeof edit.content === "string") {
        added = toLines(edit.content).length;
      } else if (typeof edit.old_text === "string" && typeof edit.new_text === "string") {
        const stat = lineDiffStat(edit.old_text, edit.new_text);
        added = stat.added;
        removed = stat.removed;
      }
      const prev = byPath.get(path);
      byPath.set(path, {
        path,
        added: (prev?.added ?? 0) + added,
        removed: (prev?.removed ?? 0) + removed,
      });
    }
    const list = [...byPath.values()].filter((stat) => stat.added > 0 || stat.removed > 0);
    return list.length > 0 ? list : undefined;
  }

  const parsedArgs = readArgs(args);
  if (!parsedArgs) return undefined;
  const path = typeof parsedArgs.path === "string" ? parsedArgs.path : "";

  if (short === "write_file" || lower === "file.write") {
    if (out.trim() && !out.startsWith("Wrote ")) return undefined;
    if (typeof parsedArgs.content !== "string") return undefined;
    const target = path || pathFromWrote(out);
    if (!target) return undefined;
    return [{ path: target, added: toLines(parsedArgs.content).length, removed: 0 }];
  }

  if (short === "edit_file" || lower === "file.edit") {
    if (out.trim() && !out.startsWith("Updated ")) return undefined;
    if (typeof parsedArgs.old_text !== "string" || typeof parsedArgs.new_text !== "string") {
      return undefined;
    }
    if (!path) return undefined;
    const stat = lineDiffStat(parsedArgs.old_text, parsedArgs.new_text);
    let times = 1;
    if (parsedArgs.replace_all === true) {
      const match = /\((\d+) occurrence/.exec(out);
      if (match) times = Math.max(1, Number(match[1]));
    }
    const added = stat.added * times;
    const removed = stat.removed * times;
    if (added === 0 && removed === 0) return undefined;
    return [{ path, added, removed }];
  }

  return undefined;
}
