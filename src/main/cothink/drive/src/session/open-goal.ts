/**
 * ----------------------------------------------------------------------------
 *
 * Turns one stated goal into a session: receipt first, empty plan, and a scope the loop may not leave.
 *
 */

import type { DriveSession } from '../types';

/** Display name for this factory. */
export const openGoalName: string = 'Open Goal';

/** What this factory is for, in one sentence. */
export const openGoalPurpose: string = 'Opens a drive session from one stated goal and one stated scope, with no steps, no criteria, and no stall history until the plan says otherwise.';

/** The operating rule hosts rely on. */
export const openGoalNote: string = 'The banner tells the user the deal up front: the loop stops at done, blocked, or halted, and at nothing else.';

/** Why the banner exists as a constant and not a call-site string. */
export const openBannerNote: string = 'One banner, everywhere, so the opening receipt reads the same in every surface that opens a goal.';

/** How scope works, from the GOAL-DRIVE canon. */
export const openScopeNote: string = 'Autonomy is high inside the stated scope and zero outside it; anything beyond the blast radius goes back to the user.';

/** How session ids are made. */
export const openIdNote: string = 'The id is a hash of goal, scope, and opening tick, so the same opening repeated twice yields the same id and no clock or random source is needed.';

/** How labels are made when the user gives none. */
export const openLabelNote: string = 'The default label is the goal itself, collapsed and capped, for surfaces that need a short name; it never rewrites the goal.';

/** The factory-versus-machine split every drive session module follows. */
export const openFoldNote: string = 'Factories validate hard and refuse nonsense input at the door; machines fold invalid moves to no-ops with an issue note, because a machine runs every tick and must stay total.';

/** Why the initial state is spelled out as data. */
export const openShapeNote: string = 'The initial field catalog is the contract: every field starts at a value a reviewer can check against this file, not against a runtime trace.';

/** Why a freshness lint exists for something that never changes. */
export const openFreshnessNote: string = 'A fresh session is one that still matches the opening contract field by field; the lint catches drift before planning, where it is cheap, instead of after, where it is a bug report.';

/** Why the echo lines quote instead of compress. */
export const openEchoNote: string = 'The opening echo repeats what the user said, never a paraphrase; receipts quote, summaries compress, and the two are not the same job.';

/** Why the scope hint suggests and never decides. */
export const openHintNote: string = "The scope hint is a suggestion, not a decision: it narrows nothing and overrides nothing, and the user's stated scope always wins.";

/** Module spec, in the house shape. */
export interface DriveSessionModuleSpec {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly note: string;
}

/** Spec object for this module. */
export const openGoalSpec: DriveSessionModuleSpec = {
  id: 'drive.session.open-goal',
  name: openGoalName,
  purpose: openGoalPurpose,
  note: openGoalNote,
};

/**
 * The opening receipt, verbatim. No exclamation marks; the deal is stated
 * plainly and the three stop conditions are the only three.
 */
export const DRIVE_OPEN_BANNER: string = 'Goal noted. Planning steps and acceptance criteria now. I stop at done, blocked, or halted — nothing else.';

/** The scope line used when the caller passes a blank scope. */
export const DEFAULT_SCOPE_LINE: string = 'Only what this goal itself requires.';

/** The error thrown when a goal is blank; factories do not open empty goals. */
export const EMPTY_GOAL_ERROR: string = 'A drive session needs a stated goal; open one with the outcome in one line.';

/** The error thrown when the opening tick is not a finite number. */
export const BAD_TICK_ERROR: string = 'The opening tick must be a finite number; inject the clock, never read it.';

/** Inputs for openGoal. The tick is injected so the factory stays pure. */
export interface OpenGoalInput {
  /** The stated outcome, in one line. */
  readonly goal: string;
  /** The blast radius the loop may act inside, as one line. */
  readonly scope: string;
  /** Short display name; defaults to a capped form of the goal. */
  readonly label?: string;
  /** The tick the session opens at. */
  readonly at: number;
}

/**
 * FNV-1a, 32-bit, over the whole string. Deterministic, dependency-free,
 * and enough to keep routine goals from colliding in one day of sessions.
 */
function hash32(input: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * The deterministic session id: drive- plus the base-36 hash of goal, scope,
 * and tick. Same input, same id, always.
 */
export function driveSessionId(goal: string, scope: string, at: number): string {
  return 'drive-' + hash32(goal + '\u0000' + scope + '\u0000' + String(at)).toString(36);
}

/** Collapse whitespace runs to single spaces and trim both ends. */
function collapseSpaces(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Cut a string at a word boundary under the cap, adding an ellipsis when cut. */
function capWords(text: string, cap: number): string {
  if (text.length <= cap) {
    return text;
  }
  const slice = text.slice(0, cap);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace > cap * 0.5 ? slice.slice(0, lastSpace) : slice;
  return cut.replace(/[\s,;:.\-]+$/, '') + '…';
}

/** The default label: the goal collapsed and capped at 48 characters. */
export function defaultGoalLabel(goal: string): string {
  return capWords(collapseSpaces(goal), 48);
}

/** One initial field with the value it starts at and the reason why. */
export interface OpenFieldEntry {
  readonly field: string;
  readonly value: string;
  readonly reason: string;
}

/** The initial-state contract, as data a reviewer can check line by line. */
export const OPEN_FIELD_CATALOG: readonly OpenFieldEntry[] = [
  { field: 'status', value: 'opened', reason: 'The goal is noted; nothing is planned or running yet.' },
  { field: 'steps', value: 'empty', reason: 'Planning is a separate act; opening never invents a plan.' },
  { field: 'criteria', value: 'empty', reason: 'Acceptance criteria arrive with the plan, not with the receipt.' },
  { field: 'activeStepId', value: 'null', reason: 'No step exists, so none can be in focus.' },
  { field: 'stall.level', value: 'none', reason: 'Nothing has been attempted, so nothing is stuck.' },
  { field: 'stall.attempts', value: '0', reason: 'The escalation ladder starts at zero, not at one.' },
  { field: 'stall.lastTactic', value: "''", reason: 'No tactic has been tried on any step.' },
  { field: 'checkpoints', value: 'empty', reason: 'Checkpoints are earned by completed step groups, not by opening.' },
  { field: 'closedAt', value: 'null', reason: 'The session is open; only a terminal move writes closedAt.' },
  { field: 'pendingQuestion', value: "''", reason: 'Nothing was asked yet; the loop asks one question at a time, later.' },
  { field: 'haltReason', value: "''", reason: 'No safety rule has fired.' },
];

/** Open a drive session. Throws on a blank goal or a non-finite tick. */
export function openGoal(input: OpenGoalInput): DriveSession {
  const goal = collapseSpaces(input.goal);
  if (goal.length === 0) {
    throw new Error(EMPTY_GOAL_ERROR);
  }
  if (!Number.isFinite(input.at)) {
    throw new Error(BAD_TICK_ERROR);
  }
  const scope = collapseSpaces(input.scope);
  const trimmedScope = scope.length > 0 ? scope : DEFAULT_SCOPE_LINE;
  const label = input.label === undefined ? defaultGoalLabel(goal) : collapseSpaces(input.label);
  return {
    id: driveSessionId(goal, trimmedScope, input.at),
    goal,
    label: label.length > 0 ? label : defaultGoalLabel(goal),
    status: 'opened',
    scope: trimmedScope,
    criteria: [],
    steps: [],
    activeStepId: null,
    stall: { level: 'none', attempts: 0, lastTactic: '' },
    checkpoints: [],
    openedAt: input.at,
    lastActedAt: input.at,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

/** The full opening receipt: banner, goal echo, scope echo. Pure composer. */
export function openReceipt(session: DriveSession): readonly string[] {
  return [
    DRIVE_OPEN_BANNER,
    'Goal: ' + session.goal + '.',
    'Scope: ' + session.scope + '.',
  ];
}

/** One acceptance check an opening must pass, as data. */
export interface OpenAcceptanceCheck {
  readonly check: string;
  readonly rule: string;
}

/** The opening acceptance checks, in the order a reviewer reads them. */
export const OPEN_ACCEPTANCE: readonly OpenAcceptanceCheck[] = [
  { check: 'goal stated', rule: 'One line with the outcome; a paragraph is a thought capture, not a goal.' },
  { check: 'scope stated', rule: 'One line with the blast radius; the default line is a fallback, not an invitation to skip it.' },
  { check: 'tick injected', rule: 'The opening tick comes from the host, finite, in order with the ticks that follow.' },
  { check: 'no steps yet', rule: 'Steps belong to planning; opening with a plan baked in hides the shaping step from the user.' },
  { check: 'no criteria yet', rule: 'Criteria arrive with the plan, so verification is never retrofitted to work already done.' },
  { check: 'banner rendered', rule: 'The opening receipt leads with the banner; the deal is heard before the first step runs.' },
];

/**
 * The freshness lint: one issue per field that no longer matches the opening
 * contract, in field order. An empty list means the session is fresh.
 */
export function freshnessIssues(session: DriveSession): readonly string[] {
  const issues: string[] = [];
  if (session.status !== 'opened') {
    return ["status is '" + session.status + "'; a fresh session is 'opened', and everything else follows from that."];
  }
  if (session.steps.length > 0) {
    issues.push('steps carries ' + String(session.steps.length) + ' entries; a fresh session has none until planning attaches a plan.');
  }
  if (session.criteria.length > 0) {
    issues.push('criteria carries ' + String(session.criteria.length) + ' entries; a fresh session has none.');
  }
  if (session.activeStepId !== null) {
    issues.push("activeStepId is set; a fresh session has no step to focus.");
  }
  if (session.stall.attempts !== 0 || session.stall.level !== 'none' || session.stall.lastTactic !== '') {
    issues.push('stall carries history; a fresh session has never stalled.');
  }
  if (session.closedAt !== null) {
    issues.push('closedAt is set; a fresh session is open.');
  }
  if (session.pendingQuestion !== '') {
    issues.push("pendingQuestion is set; a fresh session has asked nothing.");
  }
  if (session.haltReason !== '') {
    issues.push('haltReason is set; nothing has halted a fresh session.');
  }
  return issues;
}

/** True when the session still matches the opening contract exactly. */
export function isFresh(session: DriveSession): boolean {
  return freshnessIssues(session).length === 0;
}

/** The opening summary line: label, tick, counts, scope. */
export function openSummaryLine(session: DriveSession): string {
  return "'" + session.label + "' opened at tick " + String(session.openedAt) + '; ' + String(session.steps.length) + ' steps, ' + String(session.criteria.length) + " criteria, scope '" + session.scope + "'.";
}

/**
 * A scope hint from the goal text: one candidate boundary the user may
 * accept or replace. Deterministic, word-based, and never a decision.
 */
export function suggestScopeHint(goal: string): string {
  const lowered = goal.toLowerCase();
  if (lowered.includes('folder') || lowered.includes('file') || lowered.includes('directory')) {
    return 'the folders and files the goal names';
  }
  if (lowered.includes('note')) {
    return 'the notes library the goal names';
  }
  if (lowered.includes('repo') || lowered.includes('repository') || lowered.includes('code') || lowered.includes('build')) {
    return 'this repository only';
  }
  if (lowered.includes('browser') || lowered.includes('url') || lowered.includes('page') || lowered.includes('site')) {
    return 'the pages the goal names';
  }
  return 'only what the goal itself requires';
}

/** Worked example as data: what the factory does for a given input. */
export interface OpenGoalWorkedExample {
  readonly name: string;
  readonly kind: 'holds' | 'refused';
  readonly given: string;
  readonly call: string;
  readonly expect: string;
  readonly because: string;
}

/** Positive and negative worked examples, each annotated. */
export const openGoalWorkedExamples: readonly OpenGoalWorkedExample[] = [
  {
    name: 'a plain goal opens empty and quiet',
    kind: 'holds',
    given: "goal 'migrate notes to the new vault', scope 'the notes folder only', at 1000.",
    call: "openGoal({ goal, scope, at })",
    expect: "Status 'opened', steps [], criteria [], stall.level 'none', lastActedAt 1000, closedAt null.",
    because: 'Opening records the goal and the deal; planning is the next act, not this one.',
  },
  {
    name: 'the same opening twice yields the same id',
    kind: 'holds',
    given: 'The same goal, scope, and tick as the previous example.',
    call: 'openGoal again with identical input',
    expect: 'The identical session id, because the id hashes goal, scope, and tick and nothing else.',
    because: 'Deterministic ids make logs reconcilable without a database or a clock service.',
  },
  {
    name: 'a blank scope gets the default line',
    kind: 'holds',
    given: "goal 'clean the download folder', scope '', at 2000.",
    call: "openGoal({ goal, scope: '', at })",
    expect: "Scope 'Only what this goal itself requires.' on the session.",
    because: 'A missing scope still needs a boundary; the default is the narrowest honest one.',
  },
  {
    name: 'a blank goal is refused at the door',
    kind: 'refused',
    given: "goal '   ', scope 'anything', at 3000.",
    call: "openGoal({ goal, scope, at })",
    expect: 'An Error with the empty-goal message; no session is produced.',
    because: 'A goal session without a stated outcome cannot be planned, run, or verified, so the factory refuses instead of folding.',
  },
  {
    name: 'a non-finite tick is refused at the door',
    kind: 'refused',
    given: "goal 'fix the build', scope 'repo only', at NaN.",
    call: "openGoal({ goal, scope, at: NaN })",
    expect: 'An Error with the bad-tick message; no session is produced.',
    because: 'Every later stamp derives from injected ticks; a NaN seed would poison the whole timeline.',
  },
  {
    name: 'the banner is the deal, word for word',
    kind: 'holds',
    given: 'Any successfully opened session.',
    call: 'openReceipt(session)',
    expect: 'DRIVE_OPEN_BANNER first, then the goal echo, then the scope echo.',
    because: 'The user hears the stop conditions before any step runs, not after the first surprise.',
  },
  {
    name: 'a fresh session passes the lint field by field',
    kind: 'holds',
    given: "The session from the first example, untouched since opening.",
    call: 'freshnessIssues(session)',
    expect: 'An empty list; every field still matches the opening contract.',
    because: 'The lint states the expectation per field, so drift is named, not guessed at.',
  },
  {
    name: 'a session with a plan attached is no longer fresh',
    kind: 'holds',
    given: 'The same session after planSteps attached four steps.',
    call: 'isFresh(session)',
    expect: 'False, because the steps field carries entries the opening contract says start empty.',
    because: 'Freshness is the opening contract, not a vibe; one attached plan ends it.',
  },
  {
    name: 'the scope hint narrows along the goal nouns',
    kind: 'holds',
    given: "goal 'clean up the download folder'.",
    call: 'suggestScopeHint(goal)',
    expect: "'the folders and files the goal names', because the goal names a folder.",
    because: 'The hint reads the goal, proposes a boundary, and leaves the decision with the user.',
  },
  {
    name: 'the summary line reads like a journal entry',
    kind: 'holds',
    given: "The session from the first example.",
    call: 'openSummaryLine(session)',
    expect: "'<label>' opened at tick 0; 0 steps, 0 criteria, scope 'the notes folder only'.",
    because: 'One line, all facts, no adjectives; the journal stays scannable at a hundred sessions.',
  },
];

/** How many worked examples this module ships. */
export const OPEN_EXAMPLE_COUNT: number = openGoalWorkedExamples.length;
