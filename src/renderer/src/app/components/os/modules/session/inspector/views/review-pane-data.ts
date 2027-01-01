/* ============================================================================
   SESSION INSPECTOR — review pane data derivations (pure, no JSX)
   ----------------------------------------------------------------------------
   Split from review-pane.tsx so these derivations stay unit-testable under
   the repo's vitest config (whose alias map has no `@` entry — the same
   reason the other inspector views carry no component tests). Everything
   here is a pure function of (snapshot entries, turn log, loaded content):
   no fetching, no rendering, no invented lines or counts.
   ========================================================================= */

import type { DiffFileStatus, DiffHunk } from "@/lib/types/selfimpulse";
import type { SnapshotEntry } from "@shared/types";
import { truncateMiddle } from "../../../review/diff-utils";
import type { LiveTurn } from "../../use-live-session";

export type ReviewScope = "last-turn" | "session";

/** Lines rendered per file at most — the rest is counted, not hidden silently. */
export const MAX_RENDERED_LINES = 400;

/** SnapshotEntry → the diff status vocabulary the review module draws with. */
export function reviewStatusOf(entry: SnapshotEntry): DiffFileStatus {
  if (entry.state === "missing") return "added";
  if (entry.state === "moved") return "renamed";
  return "modified";
}

function lastAgentTurnIndex(turns: LiveTurn[]): number {
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i]?.role === "agent") return i;
  }
  return -1;
}

/**
 * Entries in scope. "Last turn" = the snapshot entries whose stepId is one
 * of the last agent turn's tool calls (snapshots guard with the call id).
 * Entries captured without a matching step (tools that guard bare) fall
 * back to the window that opened with the last user turn before that
 * reply — the same window the turn itself ran in. "Session" is the
 * whole trail.
 */
export function scopeReviewEntries(
  entries: SnapshotEntry[],
  turns: LiveTurn[],
  scope: ReviewScope,
): SnapshotEntry[] {
  if (scope === "session") return entries;
  const agentIdx = lastAgentTurnIndex(turns);
  if (agentIdx === -1) return [];
  const callIds = new Set(
    (turns[agentIdx]?.toolCalls ?? [])
      .map((call) => call.id)
      .filter((id) => id.length > 0),
  );
  const byStep = entries.filter(
    (entry) => entry.stepId !== undefined && callIds.has(entry.stepId),
  );
  if (byStep.length > 0) return byStep;
  let windowStart = Date.parse(turns[agentIdx]?.startedAt ?? "");
  for (let i = agentIdx - 1; i >= 0; i--) {
    if (turns[i]?.role === "user") {
      const at = Date.parse(turns[i]?.startedAt ?? "");
      if (Number.isFinite(at)) windowStart = at;
      break;
    }
  }
  if (!Number.isFinite(windowStart)) return [];
  return entries.filter((entry) => {
    const at = Date.parse(entry.at);
    return Number.isFinite(at) && at >= windowStart;
  });
}

const MUTATING_TOOL =
  /write_file|edit_file|apply_changes|move_path|delete_path|make_directory|file\.(write|edit|delete|move)/i;

/** The path a mutating tool call touched, read from its own output/detail. */
export function mutatingCallPath(call: {
  tool: string;
  input: string;
  output: string;
}): string | null {
  if (!MUTATING_TOOL.test(call.tool)) return null;
  const wrote = /Wrote \d+ bytes to (.+)/.exec(call.output)?.[1]?.trim();
  if (wrote) return wrote;
  const updated =
    /Updated (.+?) \(\d+ occurrence/.exec(call.output)?.[1]?.trim();
  if (updated) return updated;
  const wrotePrefix =
    /^(?:Write|Edit|Created|Moved|Deleted) (.+)$/m
      .exec(call.input)?.[1]
      ?.trim();
  return wrotePrefix && wrotePrefix.length > 0 ? wrotePrefix : null;
}

/**
 * Paths the last agent turn's finished mutating calls touched — the rail's
 * synchronous count and this pane's fallback list when the snapshot trail
 * is unreachable. Pure turn-log reading; no invented files.
 */
export function lastTurnChangedPaths(turns: LiveTurn[]): string[] {
  const agentIdx = lastAgentTurnIndex(turns);
  if (agentIdx === -1) return [];
  const paths: string[] = [];
  for (const call of turns[agentIdx]?.toolCalls ?? []) {
    if (call.status !== "done") continue;
    const path = mutatingCallPath(call);
    if (path && !paths.includes(path)) paths.push(path);
  }
  return paths;
}

/** Whole-file hunks: every line an addition (new file) or context (preview). */
export function wholeFileHunks(
  lines: string[],
  kind: "add" | "ctx",
): DiffHunk[] {
  if (lines.length === 0) return [];
  return [
    {
      header: `@@ -${kind === "add" ? "0,0" : `1,${lines.length}`} +1,${lines.length} @@`,
      lines: lines.map((text) => ({ type: kind, text })),
    },
  ];
}

/** One file as the pane renders it — counts null when the trail hides them. */
export interface ReviewFileView {
  key: string;
  path: string;
  /** null only for the turn-log fallback, where new-vs-modified is unknown */
  status: DiffFileStatus | null;
  additions: number | null;
  deletions: number | null;
  hunks: DiffHunk[];
  /** honest context line under the header (why lines are limited/absent) */
  note?: string;
}

export type LoadedContent =
  | { encoding: "utf8"; content: string }
  | { encoding: "base64"; content: string }
  | { encoding: "unavailable" };

/** SHA-256 hex of UTF-8 text, or null where the platform hides subtle crypto. */
export async function sha256Hex(text: string): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  try {
    const digest = await subtle.digest(
      "SHA-256",
      new TextEncoder().encode(text),
    );
    return [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return null;
  }
}

/**
 * Entry + (maybe) its current content → renderable file row. Synchronous;
 * hash verification is decided by the caller and passed in, so the view
 * is fully described by (entry, content, hashMatches).
 */
export function toReviewFile(
  entry: SnapshotEntry,
  loaded: LoadedContent | undefined,
  hashMatches: boolean | null,
): ReviewFileView {
  const status = reviewStatusOf(entry);
  const base: Omit<
    ReviewFileView,
    "additions" | "deletions" | "hunks" | "note"
  > = {
    key: `${entry.stepId ?? "step"}:${entry.path}`,
    path: entry.path,
    status,
  };

  if (entry.state === "moved") {
    return {
      ...base,
      additions: null,
      deletions: null,
      hunks: [],
      note: entry.movedTo
        ? `Moved to ${truncateMiddle(entry.movedTo.replace(/\\/g, "/"), 48)}`
        : "Moved — destination not recorded.",
    };
  }
  if (entry.state === "directory") {
    return { ...base, additions: null, deletions: null, hunks: [], note: "Folder" };
  }
  if (entry.skipped) {
    return {
      ...base,
      additions: null,
      deletions: null,
      hunks: [],
      note: entry.skipped,
    };
  }
  if (!loaded || loaded.encoding === "unavailable") {
    return {
      ...base,
      additions: null,
      deletions: null,
      hunks: [],
      note: "Current content could not be read here, so no lines are shown.",
    };
  }
  if (loaded.encoding === "base64") {
    return {
      ...base,
      additions: null,
      deletions: null,
      hunks: [],
      note: "Binary or non-text file — no text diff.",
    };
  }

  const allLines = loaded.content.replace(/\r\n/g, "\n").split("\n");
  /* a trailing newline splits into a phantom last "" — drop exactly one */
  if (allLines.length > 0 && allLines[allLines.length - 1] === "") {
    allLines.pop();
  }
  const shown = allLines.slice(0, MAX_RENDERED_LINES);
  const truncatedNote =
    allLines.length > shown.length
      ? `${allLines.length - shown.length} more line${allLines.length - shown.length === 1 ? "" : "s"} not shown.`
      : undefined;

  if (status === "added") {
    if (hashMatches === false) {
      return {
        ...base,
        additions: null,
        deletions: null,
        hunks: [],
        note: "This file changed again after the captured step, so its captured diff is not shown.",
      };
    }
    return {
      ...base,
      additions: allLines.length,
      deletions: 0,
      hunks: wholeFileHunks(shown, "add"),
      ...(truncatedNote ? { note: truncatedNote } : {}),
    };
  }

  /* modified: the before-text never reaches the renderer (hashes only) —
     show the current content labelled as a preview, claim no diff */
  return {
    ...base,
    additions: null,
    deletions: null,
    hunks: wholeFileHunks(shown, "ctx"),
    note:
      "Current content preview. The snapshot trail stores content hashes, not the before text, so no diff is claimed for this file." +
      (truncatedNote ? ` ${truncatedNote}` : ""),
  };
}
