/**
 * ----------------------------------------------------------------------------
 *
 * Records stalls as tactics tried on the step in focus and climbs an escalation ladder that ends at a user question, never at silence.
 *
 */

import type { DriveSession, DriveStep, StallLevelValue } from '../types';

/** Display name for this machine. */
export const stallMachineName: string = 'Drive Stall Ladder';

/** What this machine is for, in one sentence. */
export const stallMachinePurpose: string = 'Counts attempts on the step in focus, names the stall level, and keeps the escalation ladder state that the loop reads before it asks the user.';

/** The operating rule hosts rely on. */
export const stallMachineNote: string = 'A stall is recorded as one tactic tried, in order, on the step in focus; the level rises with attempts and the line says what happens next in one factual sentence.';

/** The canon rule this machine implements. */
export const ladderNote: string = 'Every stall gets an escalating tactic, then a user question if still stuck; the ladder never loops on the same effort and never stops silently.';

/** Why tactics append instead of replace. */
export const tacticAppendNote: string = 'tacticsTried is a history, not a cursor: the loop picks the next tactic from the tactics family, and this machine only records what was actually tried, in order.';

/** How the two counters differ. */
export const attemptsVsTacticsNote: string = 'step.attempts counts real failures recorded by the step machine; stall.attempts counts tactics tried on the step in focus. They move together in practice and stay distinct on purpose.';

/** When the live stall state clears. */
export const stallResetNote: string = 'The live stall state belongs to the step in focus: the step machine resets it when focus moves to a different step or the plan closes, while each step keeps its own tacticsTried history for the report.';

/** Why the line is one sentence. */
export const stallLineNote: string = 'One line, factual: which step, how many times, what happens next. The user reads it mid-work, so it spends no words on apology.';

/** Why the ladder has narration variants. */
export const stallVariantNote: string = 'Surfaces differ in room: the journal takes the full line, a status bar takes the short form; the variants keep one fact set at two budgets, never two fact sets.';

/** Why attempt counts read as words in the journal line. */
export const stallWordNote: string = 'The first three stalls read as words — once, twice, three times — because they are read aloud in a report; past three the number is the fact, and prose spelling it out would slow the read.';

/** The factory-versus-machine split every drive session module follows. */
export const stallFoldNote: string = 'Machines fold invalid moves to no-ops with an issue note, because a machine runs every tick and must stay total; nothing here throws.';

/** Where tactic ids come from, so no one duplicates the ladder here. */
export const stallTacticSourceNote: string = 'The tactic ids recorded here come from the tactics family; this module stores what was tried, in order, and never invents a tactic of its own.';

/** Module spec, in the house shape. */
export interface DriveSessionModuleSpec {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly note: string;
}

/** Spec object for this module. */
export const stallMachineSpec: DriveSessionModuleSpec = {
  id: 'drive.session.stall-machine',
  name: stallMachineName,
  purpose: stallMachinePurpose,
  note: stallMachineNote,
};

/** One rung of the escalation ladder, with its range and its stance. */
export interface StallRung {
  readonly level: StallLevelValue;
  /** Lowest attempt count that sits on this rung. */
  readonly minAttempts: number;
  /** Highest attempt count for this rung; null means unbounded. */
  readonly maxAttempts: number | null;
  /** What the loop does at this rung. */
  readonly stance: string;
  /** The tail the stall line uses at this rung. */
  readonly tailLine: string;
  /** Whether the loop should ask the user at this rung. */
  readonly askDue: boolean;
}

/**
 * The ladder, low to high. 'critical' is the rung where the loop stops
 * hammering and asks one clear question, per the canon.
 */
export const STALL_LADDER: readonly StallRung[] = [
  {
    level: 'none',
    minAttempts: 0,
    maxAttempts: 0,
    stance: 'Nothing is stuck; the loop works the step.',
    tailLine: 'No stall. The loop keeps moving.',
    askDue: false,
  },
  {
    level: 'first',
    minAttempts: 1,
    maxAttempts: 1,
    stance: 'Name the stall and narrow the next move.',
    tailLine: 'Trying a narrower next move.',
    askDue: false,
  },
  {
    level: 'escalating',
    minAttempts: 2,
    maxAttempts: 3,
    stance: 'Change the approach, not the effort.',
    tailLine: 'Switching to a different approach.',
    askDue: false,
  },
  {
    level: 'critical',
    minAttempts: 4,
    maxAttempts: null,
    stance: 'Stop hammering; this needs the user.',
    tailLine: 'This needs you. One question, then we move.',
    askDue: true,
  },
];

/** Map an attempt count to its rung: 0 none, 1 first, 2-3 escalating, 4+ critical. */
export function stallLevel(attempts: number): StallLevelValue {
  const bounded = Math.max(0, Math.floor(attempts));
  for (const rung of STALL_LADDER) {
    const underMax = rung.maxAttempts === null || bounded <= rung.maxAttempts;
    if (bounded >= rung.minAttempts && underMax) {
      return rung.level;
    }
  }
  return 'critical';
}

/** The ladder rung for a level, as data. */
export function rungFor(level: StallLevelValue): StallRung {
  const rung = STALL_LADDER.find((candidate) => candidate.level === level);
  return rung === undefined ? STALL_LADDER[STALL_LADDER.length - 1] : rung;
}

/** Find the step in focus, or undefined. */
function focusStep(session: DriveSession): DriveStep | undefined {
  if (session.activeStepId === null) {
    return undefined;
  }
  return session.steps.find((step) => step.id === session.activeStepId);
}

/**
 * The issue that blocks recording a stall, or null when the move may
 * proceed. recordStall folds the same note.
 */
export function stallIssue(session: DriveSession, tacticId: string): string | null {
  if (session.status !== 'running') {
    return "Stalls are recorded while the session is 'running'; this one is '" + session.status + "'.";
  }
  if (session.activeStepId === null) {
    return 'No step in focus; a stall needs a step to be stuck on.';
  }
  const step = focusStep(session);
  if (step === undefined) {
    return "The focus step '" + session.activeStepId + "' is not in this session's plan.";
  }
  if (tacticId.trim().length === 0) {
    return 'A stall is recorded as one tactic tried; pass the tactic id.';
  }
  return null;
}

/** Result of an attempted stall record, for hosts that want the note as data. */
export interface StallAttempt {
  readonly session: DriveSession;
  readonly applied: boolean;
  readonly issue: string;
}

/** Try to record a stall and always report the outcome. */
export function attemptStall(session: DriveSession, tacticId: string, at: number): StallAttempt {
  const issue = stallIssue(session, tacticId);
  if (issue !== null) {
    return { session, applied: false, issue };
  }
  return { session: recordStall(session, tacticId, at), applied: true, issue: '' };
}

/**
 * Record one stall: the tactic joins the step's history, the live counter
 * climbs, and the level follows the ladder. Invalid moves return the
 * session unchanged — the same object.
 */
export function recordStall(session: DriveSession, tacticId: string, at: number): DriveSession {
  if (stallIssue(session, tacticId) !== null) {
    return session;
  }
  const trimmed = tacticId.trim();
  const step = focusStep(session);
  if (step === undefined) {
    return session;
  }
  const steps = session.steps.map((candidate) =>
    candidate.id === step.id
      ? { ...candidate, tacticsTried: [...candidate.tacticsTried, trimmed] }
      : candidate,
  );
  const attempts = session.stall.attempts + 1;
  return {
    ...session,
    steps,
    stall: { level: stallLevel(attempts), attempts, lastTactic: trimmed },
    lastActedAt: at,
  };
}

/** How many attempts read as a word: once, twice, three times, N times. */
export function attemptsWord(attempts: number): string {
  if (attempts === 1) {
    return 'once';
  }
  if (attempts === 2) {
    return 'twice';
  }
  if (attempts === 3) {
    return 'three times';
  }
  return String(attempts) + ' times';
}

/**
 * The one-line stall report: which step, how many times, what happens
 * next. "Step 2 stalled twice. Trying a narrower next move."
 */
export function stallLine(session: DriveSession): string {
  const attempts = session.stall.attempts;
  if (attempts <= 0) {
    return 'No stall. The loop keeps moving.';
  }
  const tail = rungFor(session.stall.level).tailLine;
  const step = focusStep(session);
  if (step === undefined) {
    return 'The goal stalled ' + attemptsWord(attempts) + '. ' + tail;
  }
  const position = session.steps.findIndex((candidate) => candidate.id === step.id) + 1;
  return 'Step ' + String(position) + ' stalled ' + attemptsWord(attempts) + '. ' + tail;
}

/** Total tactics tried across every step, for reports that ask "did it ever stall". */
export function totalTacticsTried(session: DriveSession): number {
  return session.steps.reduce((sum, step) => sum + step.tacticsTried.length, 0);
}

/**
 * True when the live attempt count is at or past the loop's stallAskAfter,
 * meaning the next move is a user question, not another tactic.
 */
export function stallAskDue(session: DriveSession, stallAskAfter: number): boolean {
  return stallAskAfter > 0 && session.stall.attempts >= stallAskAfter;
}

/** One narration variant with its budget and rule. */
export interface StallVariant {
  readonly variantId: 'journal' | 'short';
  readonly wordBudget: number;
  readonly rule: string;
}

/** The two narration variants, with the budget each is shaped for. */
export const STALL_NARRATION_VARIANTS: readonly StallVariant[] = [
  { variantId: 'journal', wordBudget: 20, rule: 'The full line: step position, attempt count as a word, and the rung tail. This is stallLine.' },
  { variantId: 'short', wordBudget: 8, rule: 'The compressed form: stall, attempt count, rung, step position. For status bars and tick logs.' },
];

/**
 * Render the stall at a chosen budget. Unknown variant ids fall back to the
 * journal form, so a caller typo can never drop the stall from the output.
 */
export function stallLineVariant(session: DriveSession, variantId: 'journal' | 'short'): string {
  const attempts = session.stall.attempts;
  if (attempts <= 0) {
    return variantId === 'short' ? 'No stall.' : 'No stall. The loop keeps moving.';
  }
  const step = focusStep(session);
  const position = step === undefined ? null : session.steps.findIndex((candidate) => candidate.id === step.id) + 1;
  if (variantId === 'short') {
    const where = position === null ? '' : ' on step ' + String(position);
    return 'Stall x' + String(attempts) + ' at ' + session.stall.level + where + '.';
  }
  return stallLine(session);
}

/** Where the session sits on the ladder, and what it would take to move. */
export interface LadderPosition {
  readonly rungIndex: number;
  readonly level: StallLevelValue;
  /** The next rung, or null at the top. */
  readonly nextLevel: StallLevelValue | null;
  /** Attempts until the next rung; 0 at the top. */
  readonly attemptsToNext: number;
}

/** The current ladder position, derived from the live attempt count. */
export function ladderPosition(session: DriveSession): LadderPosition {
  const attempts = session.stall.attempts;
  const index = STALL_LADDER.findIndex((rung) => rung.level === session.stall.level);
  const rungIndex = index < 0 ? STALL_LADDER.length - 1 : index;
  if (rungIndex >= STALL_LADDER.length - 1) {
    return { rungIndex, level: session.stall.level, nextLevel: null, attemptsToNext: 0 };
  }
  return {
    rungIndex,
    level: session.stall.level,
    nextLevel: STALL_LADDER[rungIndex + 1].level,
    attemptsToNext: STALL_LADDER[rungIndex + 1].minAttempts - attempts,
  };
}

/** The tactic history for one step, as one line. */
export function stepStallHistory(session: DriveSession, id: string): string {
  const step = session.steps.find((candidate) => candidate.id === id);
  if (step === undefined) {
    return "No step '" + id + "' in this plan.";
  }
  if (step.tacticsTried.length === 0) {
    return "No tactics tried on '" + step.title + "' yet.";
  }
  return "Tactics on '" + step.title + "': " + step.tacticsTried.join(', ') + ' (' + String(step.tacticsTried.length) + ').';
}

/** One rule for how the loop asks when the ladder tops out. */
export interface StallAskRule {
  readonly id: string;
  readonly rule: string;
}

/** The ask rules the loop follows at the critical rung. */
export const STALL_ASK_RULES: readonly StallAskRule[] = [
  { id: 'threshold', rule: "The ask fires at or past the loop policy's stallAskAfter, not on a fixed global number." },
  { id: 'context', rule: "The question carries the stall line, the tactic history, and the step title; a bare plea for help wastes the user's read." },
  { id: 'state', rule: 'Asking clears nothing; the attempts wait in stall.attempts until the answer resumes the loop.' },
];

/** How many rungs the ladder carries. */
export const STALL_LADDER_COUNT: number = STALL_LADDER.length;

/** The critical rung, where the loop stops hammering and asks. */
export function criticalRung(): StallRung {
  return rungFor('critical');
}

/** The first tactic recorded anywhere in the plan, or an empty string. */
export function firstStallTactic(session: DriveSession): string {
  for (const step of session.steps) {
    if (step.tacticsTried.length > 0) {
      return step.tacticsTried[0];
    }
  }
  return '';
}

/** The ladder in one line, for host surfaces that explain the rules. */
export function ladderOverview(): string {
  const rungs = STALL_LADDER.map((rung) => {
    const range = rung.maxAttempts === null ? String(rung.minAttempts) + '+' : String(rung.minAttempts) + '-' + String(rung.maxAttempts);
    return rung.level + ' (' + range + ')';
  });
  return 'The ladder: ' + rungs.join(', ') + '.';
}

/** Worked example as data: what the machine does for a given input. */
export interface StallWorkedExample {
  readonly name: string;
  readonly kind: 'holds' | 'rejected';
  readonly given: string;
  readonly call: string;
  readonly expect: string;
  readonly because: string;
}

/** Positive and negative worked examples, each annotated. */
export const stallWorkedExamples: readonly StallWorkedExample[] = [
  {
    name: 'the first stall narrows the next move',
    kind: 'holds',
    given: "A session in 'running', step 2 in focus, stall.attempts 0.",
    call: "recordStall(session, 'shrink-the-diff', 9000)",
    expect: "stall { level 'first', attempts 1, lastTactic 'shrink-the-diff' }, step 2 carries the tactic in tacticsTried.",
    because: 'The first stall gets a named tactic and a narrower move, not a retry of the same effort.',
  },
  {
    name: 'attempts two and three escalate the approach',
    kind: 'holds',
    given: 'A session with stall.attempts 1 after the first tactic.',
    call: "recordStall(session, 'swap-the-order', 10000)",
    expect: "stall { level 'escalating', attempts 2 }; stallLine reads 'Step N stalled twice. Switching to a different approach.'",
    because: 'The ladder changes the approach at two and three instead of repeating the first plan.',
  },
  {
    name: 'attempt four hands the problem to the user',
    kind: 'holds',
    given: 'A session with stall.attempts 3.',
    call: "recordStall(session, 'split-the-step', 11000)",
    expect: "stall.level 'critical'; stallAskDue(session, 4) is true; the tail names the one question.",
    because: 'The canon caps the ladder: an escalating tactic per stall, then a user question if still stuck.',
  },
  {
    name: 'a stall with no step in focus is refused',
    kind: 'rejected',
    given: "A session in 'verifying' with activeStepId null.",
    call: "recordStall(session, 'any-tactic', 12000)",
    expect: 'The input session returned unchanged; the issue says a stall needs a step to be stuck on.',
    because: 'Stalls attach to work in focus; a session that is verifying has no work to be stuck on.',
  },
  {
    name: 'the line on a clean session says so',
    kind: 'holds',
    given: 'A freshly opened session with no steps activated.',
    call: 'stallLine(session)',
    expect: "'No stall. The loop keeps moving.'",
    because: 'The report spends no words on problems that do not exist.',
  },
  {
    name: 'the ladder position says how close the ask is',
    kind: 'holds',
    given: 'A session with stall.attempts 2 and level escalating.',
    call: 'ladderPosition(session)',
    expect: "rungIndex 2, level 'escalating', nextLevel 'critical', attemptsToNext 2.",
    because: 'The host can show the user how close the ask is without exposing the whole ladder.',
  },
  {
    name: 'the short variant keeps the same facts in fewer words',
    kind: 'holds',
    given: "A session stalled twice on step 2 at level 'escalating'.",
    call: "stallLineVariant(session, 'short')",
    expect: "'Stall x2 at escalating on step 2.'",
    because: 'Two budgets, one fact set; the status bar version drops nothing the journal version would contradict.',
  },
  {
    name: 'the history line lists what was already tried',
    kind: 'holds',
    given: "A session where four tactics were recorded on step 2, ending with 'ask-the-map'.",
    call: 'stepStallHistory(session, stepId)',
    expect: "Tactics on '<title>': shrink-the-diff, swap-the-order, split-the-step, ask-the-map (4).",
    because: 'The user question carries the history, so the answer can rule out what already failed.',
  },
  {
    name: 'the overview line states the whole ladder in one breath',
    kind: 'holds',
    given: 'The ladder as written.',
    call: 'ladderOverview()',
    expect: "'The ladder: none (0), first (1), escalating (2-3), critical (4+).'",
    because: 'A host that explains the rules renders this line instead of rebuilding the ranges by hand.',
  },
];

/** How many worked examples this module ships. */
export const STALL_EXAMPLE_COUNT: number = stallWorkedExamples.length;
