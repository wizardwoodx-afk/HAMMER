/* ============================================================================
   SESSION · STATUS PILL WORDS
   ----------------------------------------------------------------------------
   The one pill above the composer speaks one state at a time. Its goal words
   are earned by REAL goal state only:
     · a goal id the session carries, or
     · a hands-off ledger on the task (the record /goal and /hands-off write
       when a run is handed over).
   The task's `objective` is deliberately NOT a goal signal: every task has
   one (it is the opening message), so treating it as a goal painted every
   ordinary chat as "Following goal". With no goal, a settled turn reports a
   neutral word ("Done") instead of claiming a goal was reached. Everything
   else keeps the view's original branch order: an error outranks a stop, a
   person's stop outranks the goal.

   The header's status word is derived from real activity too: a session with
   zero turns is idle no matter what its task record says, streaming is
   running, a settled live turn is done, and "waiting" is reserved for a turn
   that genuinely needs a person (a pending approval, question or handoff).
   ========================================================================= */

import { isHandsOffLedger } from "@shared/handsOff";

/** The goal state a session can actually carry. */
export interface SessionGoalState {
  /** a goal id linked to the session, when one is reported */
  id?: string | null;
  /** the hands-off ledger as it crosses the bridge (`unknown`) */
  handsOff?: unknown;
}

/**
 * A real goal exists when the session carries a goal id, or when a hands-off
 * record does. The record crosses the bridge as `unknown`, so its shape is
 * checked before it may earn the goal words.
 */
export function goalExists(goal: SessionGoalState | null | undefined): boolean {
  if (!goal) return false;
  const id = goal.id;
  if (typeof id === "string" && id.trim().length > 0) return true;
  return isHandsOffLedger(goal.handsOff);
}

/** While a turn streams: the goal word only for a real goal, else "Working". */
export function streamingPillWord(goal: boolean): string {
  return goal ? "Following goal" : "Working";
}

/**
 * After a turn settles: the honest outcome word. "Goal reached" needs a real
 * goal behind it; an ordinary chat turn simply answered, so it says "Done".
 */
export function settledPillWord(input: {
  goal: boolean;
  error?: string;
  stopKind?: "user" | "wire";
}): string {
  if (input.error || input.stopKind === "wire") return "Stopped with an error";
  if (input.stopKind === "user") return "Stopped";
  return input.goal ? "Goal reached ✓" : "Done";
}

/**
 * The session status the header speaks, from real activity:
 *   · a stream in flight              → running
 *   · a person's answer is pending    → waiting (approval / question / handoff)
 *   · a live turn that settled       → done (the reply finished; nothing asks)
 *   · zero turns                     → idle (a fresh session is not running;
 *                                      its task record may already say so)
 *   · otherwise                      → the task record's status
 *
 * "Waiting" is a claim about the person, never about the run: a settled live
 * turn with no pending ask used to stay "waiting" forever, painting every
 * finished reply as if the operator still owed an answer.
 */
export function sessionStatusFromActivity(input: {
  isStreaming: boolean;
  hasLiveActivity: boolean;
  turnCount: number;
  taskStatus: string;
  /** a person's answer is genuinely pending (approval, question, handoff) */
  needsPerson?: boolean;
  /** what a settled live turn earned (default "done"; "error" after a fault) */
  settledStatus?: string;
}): string {
  if (input.isStreaming) return "running";
  if (input.needsPerson) return "waiting";
  if (input.hasLiveActivity) return input.settledStatus ?? "done";
  if (input.turnCount === 0) return "idle";
  return input.taskStatus;
}
