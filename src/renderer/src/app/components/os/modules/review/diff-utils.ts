/* ============================================================================
   REVIEW — Diff utilities
   ----------------------------------------------------------------------------
   The pure geometry of a diff: parsing hunk headers, computing old/new line
   numbers while walking a hunk, building a git-style raw patch, and shrinking
   long repo paths without losing the filename. No React, no state — every
   component in the module draws its numbers from here.
   ========================================================================= */

import type { ChangeRequestFile, DiffFileStatus, DiffHunk } from "@/lib/types/selfimpulse";

/* ————————————————————————————————————————————————————————
   File status vocabulary — A / M / D / R
   ———————————————————————————————————————————————————————— */

/** Single-letter status shown in the file rail, matching git's own shorthand. */
export const FILE_STATUS_LETTER: Record<DiffFileStatus, "A" | "M" | "D" | "R"> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
};

/** Full-word status shown in the diff panel header. */
export const FILE_STATUS_LABEL: Record<DiffFileStatus, string> = {
  added: "Added",
  modified: "Modified",
  deleted: "Deleted",
  renamed: "Renamed",
};

/* ————————————————————————————————————————————————————————
   Hunk header math
   ———————————————————————————————————————————————————————— */

export interface HunkStarts {
  oldStart: number;
  newStart: number;
}

/**
 * Parses "@@ -12,7 +12,9 @@ optional section heading" into the first old
 * line number and the first new line number. Counts are irrelevant here —
 * the walk below derives the real numbers from the lines themselves, so a
 * header that promises more lines than the hunk carries still renders with
 * honest, consecutive numbers.
 */
export function parseHunkHeader(header: string): HunkStarts | null {
  const match = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(header.trim());
  if (!match) return null;
  return {
    /* git never numbers the old side from 0 with lines present — a "-0,0"
       header belongs to a new file, where old numbers simply never print. */
    oldStart: Math.max(1, Number(match[1])),
    newStart: Math.max(1, Number(match[2])),
  };
}

/** One diff line with its computed gutter numbers (null = no number on that side). */
export interface AnnotatedLine {
  type: "add" | "del" | "ctx" | "meta";
  text: string;
  oldNo: number | null;
  newNo: number | null;
}

/**
 * Walks a hunk and computes the old/new line numbers for every line:
 *   · "del" consumes an old number only
 *   · "add" consumes a new number only
 *   · "ctx" consumes one of each
 *   · "meta" ("\ No newline at end of file") consumes neither
 */
export function annotateHunk(hunk: DiffHunk): AnnotatedLine[] {
  const starts = parseHunkHeader(hunk.header);
  let oldNo = starts?.oldStart ?? 1;
  let newNo = starts?.newStart ?? 1;

  return hunk.lines.map((line): AnnotatedLine => {
    switch (line.type) {
      case "add":
        return { type: "add", text: line.text, oldNo: null, newNo: newNo++ };
      case "del":
        return { type: "del", text: line.text, oldNo: oldNo++, newNo: null };
      case "ctx":
        return { type: "ctx", text: line.text, oldNo: oldNo++, newNo: newNo++ };
      default:
        return { type: "meta", text: line.text, oldNo: null, newNo: null };
    }
  });
}

/* ————————————————————————————————————————————————————————
   Path handling
   ———————————————————————————————————————————————————————— */

/**
 * Middle-truncates a repo path so the filename (the part a reviewer scans
 * for) always survives: "services/billing/long/nested/refund.ts" becomes
 * "services/…/nested/refund.ts". Paths under `max` pass through untouched.
 */
export function truncateMiddle(path: string, max = 32): string {
  if (path.length <= max) return path;
  const budget = max - 1; // the ellipsis eats one character
  const head = Math.max(1, Math.ceil(budget * 0.4));
  const tail = Math.max(1, Math.floor(budget * 0.6));
  return `${path.slice(0, head)}…${path.slice(path.length - tail)}`;
}

/* ————————————————————————————————————————————————————————
   Raw patch
   ———————————————————————————————————————————————————————— */

const RAW_SIGN: Record<AnnotatedLine["type"], string> = {
  add: "+",
  del: "-",
  ctx: " ",
  meta: "",
};

/**
 * Rebuilds a git-style unified patch for one file — what "View raw" renders
 * and what "Copy patch" puts on the clipboard:
 *
 *   diff --git a/path b/path
 *   new file mode 100644
 *   --- /dev/null
 *   +++ b/path
 *   @@ -0,0 +1,48 @@
 *   +line…
 */
export function buildRawPatch(file: ChangeRequestFile): string {
  const lines: string[] = [`diff --git a/${file.path} b/${file.path}`];

  if (file.status === "added") {
    lines.push("new file mode 100644", "--- /dev/null", `+++ b/${file.path}`);
  } else if (file.status === "deleted") {
    lines.push(`--- a/${file.path}`, "+++ /dev/null");
  } else {
    lines.push(`--- a/${file.path}`, `+++ b/${file.path}`);
  }

  for (const hunk of file.hunks) {
    lines.push(hunk.header);
    for (const annotated of annotateHunk(hunk)) {
      lines.push(`${RAW_SIGN[annotated.type]}${annotated.text}`);
    }
  }

  return lines.join("\n");
}

/* ————————————————————————————————————————————————————————
   Clipboard
   ———————————————————————————————————————————————————————— */

/**
 * Writes text to the system clipboard. Returns false (never throws) when the
 * Clipboard API is missing or refused — callers toast either way.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      return false;
    }
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    /* permission denied / document not focused — report, don't throw */
    return false;
  }
}
