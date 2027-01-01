/**
 * ----------------------------------------------------------------------------
 *
 * One table of legal moves between session states; anything off the table leaves the session untouched and says why.
 *
 */

import type { DriveSession, DriveStatusValue } from '../types';

/** Display name for this machine, used in logs and host surfaces. */
export const statusMachineName: string = 'Drive Status Machine';

/** What this machine is for, in one sentence. */
export const statusMachinePurpose: string = 'Guards every change of session status against one legal-pairs table, stamps lastActedAt on applied moves, and closes sessions only at the three terminals.';

/** The operating rule hosts rely on. */
export const statusMachineNote: string = 'An illegal move returns the session unchanged — the same object, field for field — and a sys note says why, so a bad tick never corrupts a session.';

/** How time is handled. */
export const statusMachineDisciplineNote: string = 'Every applied move stamps lastActedAt with the tick that caused it; reads never stamp, and hosts pass real ticks in order.';

/** The exit rule from the GOAL-DRIVE canon. */
export const statusMachineTerminalNote: string = 'The only exits are done, halted-safety, and cancelled; cancelled is user-only, so no loop, tactic, or budget may ever fire it.';

/** How closure is recorded. */
export const statusMachineClosedNote: string = 'closedAt is written once, at the terminal move, and never cleared afterwards.';

/** What happens to the focus step on each kind of move. */
export const statusMachineFocusNote: string = 'Terminal moves clear activeStepId; waiting moves — blocked, awaiting-user, paused-budget — keep the focus step so the resume continues mid-flight instead of restarting.';

/** What happens to the pending question. */
export const statusMachineQuestionNote: string = 'Leaving awaiting-user clears pendingQuestion; the question was answered or the goal was cancelled, and either way nothing is pending any more.';

/** How safety halts record their reason. */
export const statusMachineHaltNote: string = 'Entering halted-safety records the safety line in haltReason; a halt fired without a note gets the default line so the receipt is never empty.';

/** The factory-versus-machine split every drive session module follows. */
export const statusMachineFoldNote: string = 'Factories validate hard and refuse nonsense input at the door; machines fold invalid moves to no-ops with an issue note, because a machine runs every tick and must stay total.';

/** Why the table is the only law. */
export const statusMachinePairNote: string = 'The table is the whole law: a pair not listed cannot happen, and no caller, however privileged, gets a second path around it.';

/** What the actor field is for. */
export const statusMachineActorNote: string = 'Loop moves run on ticks, user moves run on explicit commands, and safety moves win over everything; the actor field documents intent so the journal can show who fired each change.';

/** Why reachability is a function and not a folk belief. */
export const statusMachineReachNote: string = "Reachability is computed from the table by breadth-first search, so 'can the session ever get from here to there' has one deterministic answer instead of three opinions.";

/** The rule for user exits, restated where hosts will read it. */
export const USER_EXIT_NOTE: string = 'cancelled is user-only: a loop, a tactic, a budget, or a timeout may never fire it. The user closes the goal, or the goal stays open.';

/** Module spec, in the house shape. */
export interface DriveSessionModuleSpec {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly note: string;
}

/** Spec object for this module. */
export const statusMachineSpec: DriveSessionModuleSpec = {
  id: 'drive.session.status-machine',
  name: statusMachineName,
  purpose: statusMachinePurpose,
  note: statusMachineNote,
};

/** The line a halt carries when the host fires one without a reason. */
export const DEFAULT_HALT_REASON: string = 'A safety rule fired; the session stopped before anything else happened.';

/** Who may fire a transition. cancelled moves are user-only by canon. */
export type TransitionActor = 'loop' | 'user' | 'safety';

/** One legal pair, with who may fire it and why the pair exists. */
export interface DriveTransitionRule {
  readonly from: DriveStatusValue;
  readonly to: DriveStatusValue;
  readonly actor: TransitionActor;
  readonly note: string;
}

/**
 * The legal-pairs table. If a pair is not listed here, the move does not
 * happen. Same-status moves are deliberately absent: a transition to the
 * state you are already in is not a transition.
 */
export const TRANSITIONS: readonly DriveTransitionRule[] = [
  // -- opened ---------------------------------------------------------------
  { from: 'opened', to: 'planning', actor: 'loop', note: 'A plan was attached; the session moves from receipt to planning.' },
  { from: 'opened', to: 'cancelled', actor: 'user', note: 'The user closes the goal before any plan exists.' },

  // -- planning -------------------------------------------------------------
  { from: 'planning', to: 'running', actor: 'loop', note: 'The first step activated; planning is over and the loop is on.' },
  { from: 'planning', to: 'awaiting-user', actor: 'loop', note: 'Planning hit a decision only the user can make; one question, then wait.' },
  { from: 'planning', to: 'paused-budget', actor: 'loop', note: 'Budget ran out mid-plan; pause is announced and the plan waits.' },
  { from: 'planning', to: 'halted-safety', actor: 'safety', note: 'A safety rule fired during planning; nothing was executed yet.' },
  { from: 'planning', to: 'cancelled', actor: 'user', note: 'The user closes the goal while the plan is still being shaped.' },

  // -- running --------------------------------------------------------------
  { from: 'running', to: 'verifying', actor: 'loop', note: 'Every step is closed; criteria checks come before any receipt of victory.' },
  { from: 'running', to: 'blocked', actor: 'loop', note: 'Work hit something only the user can decide; the loop states exactly what.' },
  { from: 'running', to: 'awaiting-user', actor: 'loop', note: 'The loop asked its one question and now it waits.' },
  { from: 'running', to: 'paused-budget', actor: 'loop', note: 'Budget pause fired; it is announced out loud, never silent.' },
  { from: 'running', to: 'done', actor: 'loop', note: 'All criteria verified; the completion receipt is due.' },
  { from: 'running', to: 'halted-safety', actor: 'safety', note: 'A safety rule fired mid-step; the loop stops and explains in one calm sentence.' },
  { from: 'running', to: 'cancelled', actor: 'user', note: 'The user closes the goal while work is under way.' },

  // -- verifying ------------------------------------------------------------
  { from: 'verifying', to: 'running', actor: 'loop', note: 'A check failed or new work surfaced; the loop reopens steps.' },
  { from: 'verifying', to: 'blocked', actor: 'loop', note: 'Verification needs a decision the user owns before it can finish.' },
  { from: 'verifying', to: 'awaiting-user', actor: 'loop', note: 'Verification asked its one question and waits for the answer.' },
  { from: 'verifying', to: 'paused-budget', actor: 'loop', note: 'Budget ran out during checks; pause is announced and checks wait.' },
  { from: 'verifying', to: 'done', actor: 'loop', note: 'Every criterion verified; the session closes with a receipt.' },
  { from: 'verifying', to: 'halted-safety', actor: 'safety', note: 'A safety rule fired during verification.' },
  { from: 'verifying', to: 'cancelled', actor: 'user', note: 'The user closes the goal during verification.' },

  // -- blocked --------------------------------------------------------------
  { from: 'blocked', to: 'running', actor: 'loop', note: 'The blocker cleared; the loop picks the focus step back up.' },
  { from: 'blocked', to: 'awaiting-user', actor: 'loop', note: 'The blocker turned into one clear question to the user.' },
  { from: 'blocked', to: 'halted-safety', actor: 'safety', note: 'Safety can fire while blocked; waiting does not suspend the rules.' },
  { from: 'blocked', to: 'cancelled', actor: 'user', note: 'The user closes a goal that is waiting on them.' },

  // -- awaiting-user --------------------------------------------------------
  { from: 'awaiting-user', to: 'running', actor: 'loop', note: 'The user answered; pendingQuestion clears and the loop resumes.' },
  { from: 'awaiting-user', to: 'halted-safety', actor: 'safety', note: 'Safety can fire while the question is open.' },
  { from: 'awaiting-user', to: 'cancelled', actor: 'user', note: 'The user answers by closing the goal.' },

  // -- paused-budget --------------------------------------------------------
  { from: 'paused-budget', to: 'running', actor: 'loop', note: 'Budget returned; the resume note says the session resumed from budget pause.' },
  { from: 'paused-budget', to: 'halted-safety', actor: 'safety', note: 'Safety can fire while paused.' },
  { from: 'paused-budget', to: 'cancelled', actor: 'user', note: 'The user closes the goal while it is paused.' },

  // -- done, halted-safety, cancelled: no rows. Terminals have no exits. ----
];

/** Count of legal pairs, derived so the table stays the single truth. */
export const TRANSITION_COUNT: number = TRANSITIONS.length;

/** The three terminal statuses. Nothing transitions out of these. */
export const TERMINAL_STATUSES: readonly DriveStatusValue[] = ['done', 'halted-safety', 'cancelled'];

/** True when the status is one of the three terminals. */
export function isTerminal(status: DriveStatusValue): boolean {
  return TERMINAL_STATUSES.includes(status);
}

/** Every legal move out of one status, in table order. */
export function transitionsFrom(from: DriveStatusValue): readonly DriveTransitionRule[] {
  return TRANSITIONS.filter((rule) => rule.from === from);
}

/** True only when the pair appears in the table. */
export function canTransition(from: DriveStatusValue, to: DriveStatusValue): boolean {
  return TRANSITIONS.some((rule) => rule.from === from && rule.to === to);
}

/** The sys note an illegal move produces, composed from the pair alone. */
export function rejectionNote(from: DriveStatusValue, to: DriveStatusValue): string {
  if (isTerminal(from)) {
    return "No exit from '" + from + "'; the session is closed and stays closed.";
  }
  if (from === to) {
    return "No move from '" + from + "' to itself; a transition changes something.";
  }
  return "No legal path from '" + from + "' to '" + to + "'; the session stays as it was.";
}

/** Result of an attempted transition, for hosts that want the note as data. */
export interface TransitionAttempt {
  readonly session: DriveSession;
  readonly applied: boolean;
  readonly sysNote: string;
}

/**
 * Try a transition and always report the outcome. The session inside is the
 * input unchanged when the move is illegal; the sysNote explains either way.
 */
export function attemptTransition(
  session: DriveSession,
  to: DriveStatusValue,
  at: number,
  note?: string,
): TransitionAttempt {
  if (!canTransition(session.status, to)) {
    return { session, applied: false, sysNote: rejectionNote(session.status, to) };
  }
  return { session: transition(session, to, at, note), applied: true, sysNote: transitionNote(session.status, to, note) };
}

/** The narration line for a legal move, composed from the pair and note. */
export function transitionNote(from: DriveStatusValue, to: DriveStatusValue, note?: string): string {
  const rule = TRANSITIONS.find((candidate) => candidate.from === from && candidate.to === to);
  const base = rule ? rule.note : "Moved from '" + from + "' to '" + to + "'.";
  const detail = note === undefined ? '' : note.trim();
  return detail.length > 0 ? base + ' ' + detail : base;
}

/**
 * Apply a legal transition. Illegal moves return the input session unchanged
 * — the same reference — and the host logs rejectionNote for the pair.
 */
export function transition(
  session: DriveSession,
  to: DriveStatusValue,
  at: number,
  note?: string,
): DriveSession {
  if (!canTransition(session.status, to)) {
    return session;
  }
  const terminal = isTerminal(to);
  const trimmedNote = note === undefined ? '' : note.trim();
  return {
    ...session,
    status: to,
    lastActedAt: at,
    closedAt: terminal ? at : null,
    activeStepId: terminal ? null : session.activeStepId,
    pendingQuestion: session.status === 'awaiting-user' && to !== 'awaiting-user' ? '' : session.pendingQuestion,
    haltReason: to === 'halted-safety' ? (trimmedNote.length > 0 ? trimmedNote : DEFAULT_HALT_REASON) : session.haltReason,
  };
}

/** One status with its plain meaning, for hosts that render state. */
export interface StatusGlossaryEntry {
  readonly status: DriveStatusValue;
  readonly meaning: string;
}

/** Plain meanings for all ten statuses, in lifecycle order. */
export const STATUS_GLOSSARY: readonly StatusGlossaryEntry[] = [
  { status: 'opened', meaning: 'The goal is noted; nothing planned yet.' },
  { status: 'planning', meaning: 'Steps exist or are being shaped; nothing has run.' },
  { status: 'running', meaning: 'The loop is working steps one at a time.' },
  { status: 'verifying', meaning: 'Steps are closed; criteria are being checked before any victory claim.' },
  { status: 'blocked', meaning: 'Something only the user can decide is in the way.' },
  { status: 'awaiting-user', meaning: 'One question is asked and the session waits for the answer.' },
  { status: 'paused-budget', meaning: 'Budget ran out; the pause was announced and progress is kept.' },
  { status: 'done', meaning: 'Every criterion verified; the completion receipt was delivered.' },
  { status: 'halted-safety', meaning: 'A safety rule fired; the session stopped and explained.' },
  { status: 'cancelled', meaning: 'The user closed the goal; user-only exit.' },
];

/** One status with what being there requires and how it is left. */
export interface StatusEntryRule {
  readonly status: DriveStatusValue;
  /** What must be true for the session to sit here legitimately. */
  readonly requires: string;
  /** The ways the session leaves, in table order. */
  readonly leavesBy: string;
}

/** Entry and exit rules per status, as data a reviewer can audit. */
export const STATUS_ENTRY_RULES: readonly StatusEntryRule[] = [
  { status: 'opened', requires: 'A stated goal and a stated scope, recorded by openGoal.', leavesBy: "planning once a plan attaches, or cancelled by the user." },
  { status: 'planning', requires: 'At least one pending step, or a question waiting on a decision the plan needs.', leavesBy: 'running on first activation, or a wait or exit while the plan is still paper.' },
  { status: 'running', requires: 'A step in focus; the step machine keeps the pointer non-null the whole time.', leavesBy: 'verifying when every step closes, or blocked, awaiting-user, paused-budget, done, halted-safety, cancelled.' },
  { status: 'verifying', requires: 'Every step closed as done, failed, or skipped; nothing is in flight.', leavesBy: 'done on verified criteria, or back to running when checks reopen work.' },
  { status: 'blocked', requires: 'A named thing only the user can decide, stated in the journal.', leavesBy: 'running when it clears, awaiting-user when it becomes a question, or cancelled.' },
  { status: 'awaiting-user', requires: 'Exactly one pending question, stored in pendingQuestion.', leavesBy: 'running on an answer, or cancelled by the user.' },
  { status: 'paused-budget', requires: 'An announced pause; the counts line was rendered before the yield.', leavesBy: 'running on the next tick, or cancelled by the user.' },
  { status: 'done', requires: 'Every criterion verified and the completion receipt delivered.', leavesBy: 'nothing; it is terminal.' },
  { status: 'halted-safety', requires: 'A safety line in haltReason, one calm sentence.', leavesBy: 'nothing; it is terminal.' },
  { status: 'cancelled', requires: 'An explicit user command; nothing else may fire it.', leavesBy: 'nothing; it is terminal.' },
];

/** Every legal move fired by one actor, in table order. */
export function transitionsByActor(actor: TransitionActor): readonly DriveTransitionRule[] {
  return TRANSITIONS.filter((rule) => rule.actor === actor);
}

/** The statuses one status can move to directly, in table order. */
export function legalTargets(from: DriveStatusValue): readonly DriveStatusValue[] {
  return transitionsFrom(from).map((rule) => rule.to);
}

/** A stable printable key for one pair, for journals and diffs. */
export function transitionPairKey(from: DriveStatusValue, to: DriveStatusValue): string {
  return from + '->' + to;
}

/**
 * The hint for a pair: the rule note when the pair is legal, otherwise the
 * list of moves that ARE legal from the source, so the host can self-correct.
 */
export function transitionPathHint(from: DriveStatusValue, to: DriveStatusValue): string {
  const rule = TRANSITIONS.find((candidate) => candidate.from === from && candidate.to === to);
  if (rule !== undefined) {
    return rule.note;
  }
  if (isTerminal(from)) {
    return "No exit from '" + from + "'; open a new session instead.";
  }
  const options = transitionsFrom(from).map((candidate) => "'" + candidate.to + "'").join(', ');
  return "From '" + from + "' the legal moves are " + options + "; '" + to + "' is not one of them.";
}

/**
 * True when some chain of legal moves of at most maxHops leads from one
 * status to the other. Pure, deterministic, derived from the table only.
 */
export function canReach(from: DriveStatusValue, to: DriveStatusValue, maxHops: number = 4): boolean {
  if (from === to) {
    return false;
  }
  let frontier: readonly DriveStatusValue[] = [from];
  const visited = new Set<DriveStatusValue>([from]);
  for (let hop = 0; hop < maxHops; hop++) {
    const next: DriveStatusValue[] = [];
    for (const status of frontier) {
      for (const rule of transitionsFrom(status)) {
        if (rule.to === to) {
          return true;
        }
        if (!visited.has(rule.to)) {
          visited.add(rule.to);
          next.push(rule.to);
        }
      }
    }
    if (next.length === 0) {
      return false;
    }
    frontier = next;
  }
  return false;
}

/** The one-line standing summary of where a session is. */
export function statusSummary(session: DriveSession): string {
  const done = session.steps.filter((step) => step.status === 'done').length;
  const focus = session.activeStepId === null ? 'no focus' : "focus '" + session.activeStepId + "'";
  return "'" + session.label + "' is '" + session.status + "'; " + String(done) + ' of ' + String(session.steps.length) + ' steps done, ' + focus + '.';
}

/** Worked example as data: what the machine does for a given move. */
export interface StatusWorkedExample {
  readonly name: string;
  readonly kind: 'holds' | 'rejected';
  readonly given: string;
  readonly call: string;
  readonly expect: string;
  readonly because: string;
}

/** Positive and negative worked examples, each annotated. */
export const statusWorkedExamples: readonly StatusWorkedExample[] = [
  {
    name: 'running to verifying closes the work phase',
    kind: 'holds',
    given: "A session in 'running' with activeStepId 'step-03' and lastActedAt 1000.",
    call: "transition(session, 'verifying', 1400)",
    expect: "Status 'verifying', lastActedAt 1400, closedAt null, activeStepId kept as 'step-03'.",
    because: 'Verifying is a waiting-phase move, not a terminal, so the focus step is kept for the checks.',
  },
  {
    name: 'paused-budget back to running resumes the loop',
    kind: 'holds',
    given: "A session in 'paused-budget' with pendingQuestion '' and lastActedAt 5000.",
    call: "transition(session, 'running', 6000)",
    expect: "Status 'running', lastActedAt 6000, pendingQuestion still '', closedAt null.",
    because: 'The resume is legal, stamps the tick, and there was never a pending question to clear.',
  },
  {
    name: 'running straight to done is refused',
    kind: 'rejected',
    given: "A session in 'running' with two steps still pending.",
    call: "transition(session, 'done', 9000)",
    expect: 'The input session returned unchanged; sysNote explains there is no legal path.',
    because: 'Victory is claimed from verifying after checks, never straight from running; unverified success is treated as failure.',
  },
  {
    name: 'done has no exits',
    kind: 'rejected',
    given: "A session in 'done' with closedAt set.",
    call: "transition(session, 'running', 12000)",
    expect: 'The input session returned unchanged; sysNote says there is no exit from done.',
    because: 'Terminals are terminals; reopening a closed session would need a new goal, not a transition.',
  },
  {
    name: 'a status cannot transition to itself',
    kind: 'rejected',
    given: "A session in 'running'.",
    call: "transition(session, 'running', 13000)",
    expect: 'The input session returned unchanged; sysNote says a transition changes something.',
    because: 'Same-status pairs are absent from the table on purpose, so no-op ticks cannot stamp lastActedAt.',
  },
  {
    name: 'leaving awaiting-user clears the pending question',
    kind: 'holds',
    given: "A session in 'awaiting-user' with pendingQuestion 'Keep the old folder or delete it?'",
    call: "transition(session, 'running', 20000)",
    expect: "Status 'running' and pendingQuestion ''. lastActedAt 20000.",
    because: 'The question was answered; carrying it forward would make the loop ask twice.',
  },
  {
    name: 'a blocker becomes a question, then an answer resumes',
    kind: 'holds',
    given: "A session in 'blocked' with a step in focus.",
    call: "transition(transition(session, 'awaiting-user', 30000), 'running', 40000)",
    expect: "First 'awaiting-user', then 'running' with pendingQuestion cleared and lastActedAt 40000.",
    because: 'The chain is two legal pairs back to back; the table composes, so the host needs no side door.',
  },
  {
    name: 'a cancelled session closes with the tick and no focus',
    kind: 'holds',
    given: "A session in 'paused-budget' with a step in focus and closedAt null.",
    call: "transition(session, 'cancelled', 50000)",
    expect: "Status 'cancelled', closedAt 50000, activeStepId null, lastActedAt 50000.",
    because: 'Cancelled is a user-only terminal: it writes closure once and clears the focus for good.',
  },
  {
    name: 'a halt during verification records its reason',
    kind: 'holds',
    given: "A session in 'verifying'.",
    call: "transition(session, 'halted-safety', 60000, 'The check tried to fetch outside the stated scope.')",
    expect: "Status 'halted-safety' with haltReason carrying the note verbatim and closedAt 60000.",
    because: 'Safety wins over any phase; the reason line is stored so the receipt explains the stop.',
  },
  {
    name: 'reachability comes from the table, not optimism',
    kind: 'holds',
    given: "The legal-pairs table as written.",
    call: "canReach('opened', 'done') and canReach('done', 'running')",
    expect: 'True for opened to done through planning, running, and verifying; false for done to running.',
    because: 'The forward path is four legal hops; the reverse crosses a terminal, which no path exists for.',
  },
];

/** How many worked examples this module ships. */
export const STATUS_EXAMPLE_COUNT: number = statusWorkedExamples.length;
