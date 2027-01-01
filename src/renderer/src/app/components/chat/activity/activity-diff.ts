/* ============================================================================
   SELFIMPULSE — CHAT ACTIVITY · diff counts
   ----------------------------------------------------------------------------
   The honest +/- line counts a tool row may show, derived only from what the
   call actually carries: per-file edit stats the session already parsed, a
   unified diff in the tool output, or the patch tool's own summary line.
   Pure functions, no React — a call with no countable evidence yields
   undefined and the row shows no numbers at all.
   ========================================================================= */

export interface ActivityDiffCounts {
  added: number;
  removed: number;
}

/**
 * Counts `+` / `-` lines in a unified diff: only lines inside a hunk count,
 * and the `+++` / `---` file headers are never additions or removals.
 * Returns undefined when the text carries no hunk (or nothing changed).
 */
export function countUnifiedDiff(text: string): ActivityDiffCounts | undefined {
  if (!text) return undefined;
  let inHunk = false;
  let added = 0;
  let removed = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("@@")) {
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return inHunk && (added > 0 || removed > 0) ? { added, removed } : undefined;
}

/**
 * The patch tool's own outcome line, e.g.
 * "Successfully applied patch to a.ts (+12/-3 lines)."
 */
export function parseEditSummary(text: string): ActivityDiffCounts | undefined {
  const match = /\(\+(\d+)\s*\/\s*[-−](\d+)\s*lines?\)/.exec(text ?? "");
  if (!match) return undefined;
  return { added: Number(match[1]), removed: Number(match[2]) };
}

/** Sums per-file edit stats (structurally the session's FileEditStat). */
export function sumEditStats(
  edits: ReadonlyArray<{ added: number; removed: number }> | undefined,
): ActivityDiffCounts | undefined {
  if (!edits || edits.length === 0) return undefined;
  let added = 0;
  let removed = 0;
  for (const edit of edits) {
    added += edit.added;
    removed += edit.removed;
  }
  return added > 0 || removed > 0 ? { added, removed } : undefined;
}

/**
 * The counts for one tool call, or undefined. Sources in order of trust:
 *   1. the per-file stats already derived from the call's args + output,
 *   2. a unified diff carried by the output,
 *   3. the patch tool's summary line.
 * Never a guessed number.
 */
export function diffCountsFor(source: {
  edits?: ReadonlyArray<{ added: number; removed: number }>;
  output?: string;
}): ActivityDiffCounts | undefined {
  const output = source.output ?? "";
  return (
    sumEditStats(source.edits) ??
    countUnifiedDiff(output) ??
    parseEditSummary(output)
  );
}
