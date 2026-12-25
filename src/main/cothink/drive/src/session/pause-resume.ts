/**
 * ----------------------------------------------------------------------------
 *
 * Pauses a session when the budget runs dry and resumes it on the next tick, announced out loud both times — never silent.
 *
 */

import type { DriveSession, DriveStatusValue } from '../types';
import { TRANSITIONS, canTransition, transition } from './status-machine';

/** Display name for this machine. */
export const pauseResumeName: string = 'Drive Budget Pause';

/** What this machine is for, in one sentence. */
export const pauseResumePurpose: string = 'Moves a session into paused-budget when the budget runs dry and back to running on the next tick, with both moves announced in one line each.';

/** The operating rule hosts rely on. */
export const pauseResumeNote: string = 'A budget pause is announced, never silent: the pause line says what is done and what is open, and the resume line says the session resumed from budget pause and names the next step.';

/** Why the pause must speak. */
export const announceNotSilentNote: string = 'The canon says a budget pause fires, announces, and resumes on the next tick; a loop that goes quiet without saying why looks broken, and a loop that hides a pause looks like it stopped caring.';

/** Why the gap is rendered, not just survived. */
export const pauseGapNote: string = 'The gap between pause and resume is data, not silence: the gap line renders it in ticks and minutes, so the journal shows a parked loop, not a lost one.';

/** What the ledger keeps for each pause. */
export const pauseLedgerNote: string = 'Every pause leaves five facts behind — the pause tick, the resume tick, the gap, the gap in minutes, and the step counts at the moment of the pause; anything else is rendering, not record.';

/** Why the two lines have a contract. */
export const pauseLineContractNote: string = 'The pause and resume lines are contracts, not vibes: each carries named facts in a fixed order, so a host that renders them can be diffed against this file, not against a screenshot.';

/** The time discipline for this machine. */
export const lastActedDisciplineNote: string = 'Both moves stamp lastActedAt with the tick that caused them: the announcement is an action, and the resume is an action; composing the lines for display never stamps anything.';

/** The exact phrase the resume line carries, verbatim. */
export const RESUME_PHRASE: string = 'resumed from budget pause';

/** Why the phrase is a constant. */
export const resumePhraseNote: string = 'The resume note carries the phrase verbatim so hosts and tests can grep for it; the wording lives here and nowhere else.';

/** How the two budget behaviors differ, as data. */
export interface BudgetBehaviorEntry {
  readonly behavior: 'announce-and-resume' | 'pause-until-user';
  readonly meaning: string;
  readonly whoActs: string;
}

/** The two budget behaviors a session policy may choose. */
export const BUDGET_BEHAVIORS: readonly BudgetBehaviorEntry[] = [
  {
    behavior: 'announce-and-resume',
    meaning: 'The pause is announced and the loop resumes on the next tick without waiting for the user.',
    whoActs: 'This machine implements it: pauseOnBudget and resumeOnBudget are both loop-side.',
  },
  {
    behavior: 'pause-until-user',
    meaning: 'The pause waits for the user to lift it; nothing resumes on its own.',
    whoActs: 'Host-side: the policy holds the session in paused-budget and the user resume goes through the status machine, not this machine.',
  },
];

/** Why there is no ask from a pause. */
export const noAskFromPauseNote: string = 'A paused session that needs a decision resumes first, then asks; the status table has no paused-budget to awaiting-user path, so wait states never stack and bury the reason.';

/** The factory-versus-machine split every drive session module follows. */
export const pauseResumeFoldNote: string = 'Machines fold invalid moves to no-ops with an issue note, because a machine runs every tick and must stay total; nothing here throws.';

/** When the announcement is rendered, and why that ordering is the rule. */
export const announceTimingNote: string = 'The announcement is rendered before the yield, in the same tick that stamps lastActedAt; an announcement in a later tick would describe a pause the user already lived through blind.';

/** Why the journal entries are composed here. */
export const journalEntryNote: string = 'The journal entries bundle the announcement with the facts a later read needs — counts, next step, scope — so one pause is one entry and the journal never interleaves half a story.';

/** Why the open count includes failed steps. */
export const countsOpenNote: string = 'The open count includes pending, active, and failed steps: failed work is not closed work, and a pause line that hid a failure would read like progress that never happened.';

/** Module spec, in the house shape. */
export interface DriveSessionModuleSpec {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly note: string;
}

/** Spec object for this module. */
export const pauseResumeSpec: DriveSessionModuleSpec = {
  id: 'drive.session.pause-resume',
  name: pauseResumeName,
  purpose: pauseResumePurpose,
  note: pauseResumeNote,
};

/** One fact the ledger keeps for every pause. */
export interface PauseLedgerField {
  readonly field: string;
  readonly rule: string;
}

/** The five ledger fields, in the order a journal reads them. */
export const PAUSE_LEDGER_FIELDS: readonly PauseLedgerField[] = [
  { field: 'pause tick', rule: 'The tick that fired the pause; it is the lastActedAt stamp of the paused session.' },
  { field: 'resume tick', rule: 'The tick that lifted the pause; it is the lastActedAt stamp of the resumed session.' },
  { field: 'gap ticks', rule: 'Resume minus pause, floored at zero; a negative gap is a journal bug, not a fact.' },
  { field: 'gap minutes', rule: 'The gap in minutes at one decimal, from ticks alone; the machine reads no clock.' },
  { field: 'counts at pause', rule: 'Steps done and total at the pause, so the gap can be judged against the work.' },
];

/** One line contract: what the line must carry for the render to count. */
export interface PauseLineContract {
  readonly line: string;
  readonly mustCarry: string;
}

/** The contracts for the lines this module composes. */
export const PAUSE_LINE_CONTRACTS: readonly PauseLineContract[] = [
  { line: 'pause announcement', mustCarry: 'The words pausing on budget, the done and total counts, the open count, and the tick the resume picks up from.' },
  { line: 'resume announcement', mustCarry: 'The phrase resumed from budget pause verbatim, the done and total counts, the open count, and the next step title.' },
  { line: 'gap line', mustCarry: 'The gap in ticks and minutes, and the counts at the pause, so the gap can be judged against the work.' },
  { line: 'pause summary', mustCarry: 'The tick the pause began on and the counts as they stand while parked.' },
  { line: 'fold note', mustCarry: "The current status and the statuses the move is legal from, when a pause or resume is refused." },
];

/** One narration rule the two announcements follow. */
export interface PauseNarrationRule {
  readonly id: string;
  readonly rule: string;
}

/** The narration rules, as data a render can be checked against. */
export const PAUSE_NARRATION_RULES: readonly PauseNarrationRule[] = [
  { id: 'announce-before-yield', rule: 'The pause line is rendered before the loop yields; a pause that renders after is a silent pause by definition.' },
  { id: 'counts-in-pause', rule: 'The pause line carries counts, because the user judging the pause needs to see what it interrupted.' },
  { id: 'resume-names-next', rule: 'The resume line names the next step, so resuming reads as a plan and not as a shrug.' },
  { id: 'no-resume-without-pause', rule: 'A resume fires only from paused-budget; a resume without a pause would stamp a tick for nothing.' },
];

/** One fold case for a refused pause or resume, and what the host gets. */
export interface PauseFoldCase {
  readonly case: string;
  readonly fold: string;
}

/** The fold cases, matching the guards branch for branch. */
export const PAUSE_FOLD_CASES: readonly PauseFoldCase[] = [
  { case: "pause from a status with no row to paused-budget", fold: 'Unchanged session; the issue names the current status and the two pausable ones.' },
  { case: "resume from any status but 'paused-budget'", fold: 'Unchanged session; the issue names paused-budget as the only source.' },
  { case: 'pause stacked on blocked or awaiting-user', fold: 'Unchanged session; the issue says wait states do not stack.' },
];

/** Count the steps by coarse status, once, for both lines. */
function stepCounts(session: DriveSession): { readonly done: number; readonly open: number; readonly total: number } {
  const done = session.steps.filter((step) => step.status === 'done').length;
  const open = session.steps.filter((step) => step.status === 'pending' || step.status === 'active' || step.status === 'failed').length;
  return { done, open, total: session.steps.length };
}

/**
 * The issue that blocks pausing, or null when the pause may fire.
 * pauseOnBudget folds the same note; hosts that want it as data call this.
 */
export function pauseIssue(session: DriveSession): string | null {
  if (!canTransition(session.status, 'paused-budget')) {
    return "A budget pause is legal from 'running' or 'verifying'; this session is '" + session.status + "', and a pause stacked on a wait would bury the first reason.";
  }
  return null;
}

/** Result of an attempted pause, for hosts that want the note as data. */
export interface PauseAttempt {
  readonly session: DriveSession;
  readonly applied: boolean;
  readonly issue: string;
}

/** Try to pause and always report the outcome. */
export function attemptPause(session: DriveSession, at: number): PauseAttempt {
  const issue = pauseIssue(session);
  if (issue !== null) {
    return { session, applied: false, issue };
  }
  return { session: pauseOnBudget(session, at), applied: true, issue: '' };
}

/**
 * Pause on budget: the session moves to paused-budget and the tick is
 * stamped, because the announcement is an action. Invalid moves return the
 * session unchanged — the same object.
 */
export function pauseOnBudget(session: DriveSession, at: number): DriveSession {
  if (pauseIssue(session) !== null) {
    return session;
  }
  return transition(session, 'paused-budget', at);
}

/** The pause announcement: what is done, what is open, where the resume picks up. */
export function budgetPauseLine(session: DriveSession, at: number): string {
  const counts = stepCounts(session);
  return 'Pausing on budget: ' + String(counts.done) + ' of ' + String(counts.total) + ' steps done, ' + String(counts.open) + ' open. Progress is kept; the resume picks up from tick ' + String(at) + '.';
}

/**
 * The issue that blocks resuming, or null when the resume may fire.
 * resumeOnBudget folds the same note.
 */
export function resumeIssue(session: DriveSession): string | null {
  if (session.status !== 'paused-budget') {
    return "Resuming is legal from 'paused-budget'; this session is '" + session.status + "'.";
  }
  return null;
}

/** Result of an attempted resume, for hosts that want the note as data. */
export interface ResumeOnBudgetAttempt {
  readonly session: DriveSession;
  readonly applied: boolean;
  readonly issue: string;
}

/** Try to resume and always report the outcome. */
export function attemptResumeOnBudget(session: DriveSession, at: number): ResumeOnBudgetAttempt {
  const issue = resumeIssue(session);
  if (issue !== null) {
    return { session, applied: false, issue };
  }
  return { session: resumeOnBudget(session, at), applied: true, issue: '' };
}

/**
 * Resume on budget: the session returns to running and the tick is stamped.
 * Invalid moves return the session unchanged.
 */
export function resumeOnBudget(session: DriveSession, at: number): DriveSession {
  if (resumeIssue(session) !== null) {
    return session;
  }
  return transition(session, 'running', at);
}

/** The resume announcement; it carries the resume phrase verbatim. */
export function budgetResumeLine(session: DriveSession, at: number): string {
  const counts = stepCounts(session);
  const next = session.steps.find((step) => step.status === 'pending' || step.status === 'active');
  const tail = next === undefined
    ? 'No pending step; checks come next.'
    : 'Next: ' + next.title + '.';
  return 'Session ' + RESUME_PHRASE + ' at tick ' + String(at) + ': ' + String(counts.done) + ' of ' + String(counts.total) + ' steps done, ' + String(counts.open) + ' open. ' + tail;
}

/** The standing line while parked: when the pause began and the counts. */
export function pauseSummary(session: DriveSession): string {
  if (session.status !== 'paused-budget') {
    return "Not paused; the session is '" + session.status + "'.";
  }
  const counts = stepCounts(session);
  return 'Paused since tick ' + String(session.lastActedAt) + '; ' + String(counts.done) + ' of ' + String(counts.total) + ' steps done.';
}

/** The pause-to-resume gap in ticks, floored at zero. */
export function gapTicks(pauseTick: number, resumeTick: number): number {
  return Math.max(0, resumeTick - pauseTick);
}

/** The gap in minutes at one decimal, from ticks alone; no clock is read. */
export function gapMinutes(ticks: number): string {
  return (Math.round((ticks / 60000) * 10) / 10).toFixed(1);
}

/** The gap line: how long the loop was parked, and what it was parked with. */
export function budgetGapLine(pauseTick: number, resumeTick: number, session: DriveSession): string {
  const ticks = gapTicks(pauseTick, resumeTick);
  const counts = stepCounts(session);
  return 'Budget gap: ' + String(ticks) + ' ticks (' + gapMinutes(ticks) + ' min) between pause and resume; ' + String(counts.done) + ' of ' + String(counts.total) + ' steps done at pause.';
}

/** The pause-window lint: an empty list means the gap is journal-clean. */
export function pauseWindowChecks(session: DriveSession, pauseTick: number, resumeTick: number): readonly string[] {
  const issues: string[] = [];
  if (session.status !== 'paused-budget') {
    issues.push("the session is '" + session.status + "'; a gap check needs 'paused-budget'.");
  }
  if (resumeTick < pauseTick) {
    issues.push('the resume tick precedes the pause tick; the journal would run backwards.');
  }
  return issues;
}

/** The documented behavior entry for one budgetBehavior choice. */
export function behaviorFor(behavior: 'announce-and-resume' | 'pause-until-user'): BudgetBehaviorEntry | undefined {
  return BUDGET_BEHAVIORS.find((entry) => entry.behavior === behavior);
}

/** The statuses the table allows a pause from, derived, in table order. */
export function pausableFrom(): readonly DriveStatusValue[] {
  return TRANSITIONS.filter((rule) => rule.to === 'paused-budget').map((rule) => rule.from);
}

/** The two budget behaviors in one line, for surfaces that show the choice. */
export function budgetBehaviorList(): string {
  return BUDGET_BEHAVIORS.map((entry) => entry.behavior).join(', ') + '.';
}

/** The journal entry for a pause: announcement, counts, scope. */
export function pauseJournalEntry(session: DriveSession, at: number): readonly string[] {
  return [
    budgetPauseLine(session, at),
    pauseSummary(session),
    'Scope unchanged: ' + session.scope + '.',
  ];
}

/** The journal entry for a resume: announcement, next step, counts. */
export function resumeJournalEntry(session: DriveSession, at: number): readonly string[] {
  const next = session.steps.find((step) => step.status === 'pending' || step.status === 'active');
  const nextLine = next === undefined
    ? 'No pending step; verification resumes first.'
    : 'Picking up: ' + next.title + '.';
  return [
    budgetResumeLine(session, at),
    nextLine,
  ];
}

/** The statuses this machine may pause from, as data for host renders. */
export const PAUSABLE_STATUSES: readonly DriveStatusValue[] = ['running', 'verifying'];

/** Worked example as data: what the machine does for a given input. */
export interface PauseWorkedExample {
  readonly name: string;
  readonly kind: 'holds' | 'rejected';
  readonly given: string;
  readonly call: string;
  readonly expect: string;
  readonly because: string;
}

/** Positive and negative worked examples, each annotated. */
export const pauseWorkedExamples: readonly PauseWorkedExample[] = [
  {
    name: 'a pause from running is announced with counts',
    kind: 'holds',
    given: "A session in 'running' with 3 of 9 steps done.",
    call: 'pauseOnBudget(session, 20000)',
    expect: "Status 'paused-budget', lastActedAt 20000; budgetPauseLine reads the 3-of-9 counts and the resume tick.",
    because: 'The canon: when a budget pause fires, announce it and resume on the next tick.',
  },
  {
    name: 'a pause from verifying keeps the checks waiting',
    kind: 'holds',
    given: "A session in 'verifying' with every step closed.",
    call: 'pauseOnBudget(session, 21000)',
    expect: "Status 'paused-budget'; on resume the counts line shows 0 open and the tail points at checks.",
    because: 'Budget can run out mid-verification; the pause keeps criteria waiting instead of faking a verdict.',
  },
  {
    name: 'a pause does not stack on a wait state',
    kind: 'rejected',
    given: "A session in 'blocked', already waiting on the user.",
    call: 'pauseOnBudget(session, 22000)',
    expect: 'The input session returned unchanged; the issue says wait states do not stack.',
    because: 'Two wait reasons on one session bury the first one; the user answers, then the budget gets its turn.',
  },
  {
    name: 'the resume says it resumed from budget pause',
    kind: 'holds',
    given: "A session in 'paused-budget' with 3 of 9 steps done.",
    call: 'resumeOnBudget(session, 30000)',
    expect: "Status 'running', lastActedAt 30000; budgetResumeLine contains 'resumed from budget pause' verbatim.",
    because: 'The resume note is greppable proof the gap was a budget pause, not a stall or a stop.',
  },
  {
    name: 'resuming a running session is refused',
    kind: 'rejected',
    given: "A session in 'running', never paused.",
    call: 'resumeOnBudget(session, 31000)',
    expect: 'The input session returned unchanged; the issue names paused-budget as the only source.',
    because: 'A resume without a pause would stamp a tick for nothing and blur the journal.',
  },
  {
    name: 'the gap line renders the parked window as data',
    kind: 'holds',
    given: 'A pause at tick 20000, a resume at tick 32000, and a session that had 1 of 6 steps done.',
    call: 'budgetGapLine(20000, 32000, session)',
    expect: "'Budget gap: 12000 ticks (0.2 min) between pause and resume; 1 of 6 steps done at pause.'",
    because: 'Ticks and minutes both render, so the journal is checkable without a clock.',
  },
  {
    name: 'the standing summary shows the park, not just the pause',
    kind: 'holds',
    given: "A session in 'paused-budget' since tick 20000 with 1 of 6 steps done.",
    call: 'pauseSummary(session)',
    expect: "'Paused since tick 20000; 1 of 6 steps done.'",
    because: 'A surface that catches up mid-park reads the summary instead of replaying announcements.',
  },
  {
    name: 'the behavior lookup routes the policy choice',
    kind: 'holds',
    given: "A session policy with budgetBehavior 'pause-until-user'.",
    call: "behaviorFor('pause-until-user')",
    expect: 'The pause-until-user entry, saying the lift goes through the status machine, not this machine.',
    because: 'The two behaviors share a status and not a mechanism; the lookup states who acts.',
  },
  {
    name: 'an inverted gap is flagged as a journal bug',
    kind: 'holds',
    given: "A session in 'paused-budget', a pause tick 20000, a resume tick 19000.",
    call: 'pauseWindowChecks(session, 20000, 19000)',
    expect: 'One issue: the resume tick precedes the pause tick; the gap itself floors at zero.',
    because: 'The render stays total and the lint names the bug, instead of hiding it in arithmetic.',
  },
  {
    name: 'the pausable statuses come from the table',
    kind: 'holds',
    given: 'The legal-pairs table as written.',
    call: 'pausableFrom()',
    expect: "['running', 'verifying'], in table order.",
    because: 'Deriving the list keeps the pause rule and the table from drifting apart.',
  },
  {
    name: 'the journal entry bundles the pause into one record',
    kind: 'holds',
    given: "A session in 'paused-budget' with 1 of 6 steps done and scope 'the notes folder only'.",
    call: 'pauseJournalEntry(session, at)',
    expect: "Three lines: the announcement with counts and tick, the standing summary, and the scope line.",
    because: 'One pause, one entry; a later read gets the whole story without interleaving.',
  },
  {
    name: 'the resume journal names what the loop picks up',
    kind: 'holds',
    given: "A session resuming from paused-budget with a pending step titled 'Move in small batches'.",
    call: 'resumeJournalEntry(session, at)',
    expect: "Two lines: the resume announcement with the phrase verbatim, then 'Picking up: Move in small batches.'",
    because: 'The journal shows the loop continued on purpose, and says exactly where.',
  },
];

/** How many worked examples this module ships. */
export const PAUSE_EXAMPLE_COUNT: number = pauseWorkedExamples.length;
