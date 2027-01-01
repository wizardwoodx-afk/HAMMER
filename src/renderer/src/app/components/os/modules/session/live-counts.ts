import type { SubagentRun, TerminalSessionInfo } from "@shared/types";

/* The live counts the session view polls on the 1.5s beat (see useLiveCounts
   in session-view.tsx). The poll hands back fresh IPC records every time, so
   the view compares snapshots structurally before publishing: identical data
   must not repaint the whole session tree. */

export interface LiveCounts {
  subagents: number;
  shells: number;
  /** a real goal exists for the task (a goal id or a hands-off record) */
  goal: boolean;
  runs: SubagentRun[];
  runningSubagents: SubagentRun[];
  runningShells: TerminalSessionInfo[];
}

/** Structural equality for the polled records (plain IPC data, small lists). */
export function sameRecords<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  try {
    for (let i = 0; i < a.length; i++) {
      if (a[i] === b[i]) continue;
      if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) return false;
    }
  } catch {
    return false;
  }
  return true;
}

export function sameLiveCounts(a: LiveCounts, b: LiveCounts): boolean {
  return (
    a.subagents === b.subagents &&
    a.shells === b.shells &&
    a.goal === b.goal &&
    sameRecords(a.runs, b.runs) &&
    sameRecords(a.runningSubagents, b.runningSubagents) &&
    sameRecords(a.runningShells, b.runningShells)
  );
}
