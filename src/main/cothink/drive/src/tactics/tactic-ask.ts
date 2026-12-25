/**
 * ----------------------------------------------------------------------------
 *
 * The last tactic composes the ONE blocked question: what is stuck, what is needed, and the options, so the BLOCKED exit is a decision request, not a shrug.
 *
 */

import type { DriveSession, DriveStep, DriveTactic } from '../types';

/** Display name. */
export const askName: string = 'Ask the User';

/** What this tactic is for. */
export const askPurpose: string = 'Composes the single blocked question from session state when every tactic is spent, and hands the loop to the user with one clear decision to make.';

/** The situation that calls for it. */
export const askSituation: string = 'The stall has escalated through the ladder, or the missing thing is a decision only the user can make: scope, risk, money, credentials, or the goal itself.';

/** The action it takes, in prose. */
export const askAction: string = 'States what is stuck in one line, what is needed in one line, and offers the honest options; the block ends with one question and the loop waits.';

/** How this tactic fails when tuned badly. */
export const askFailureMode: string = 'Asking too early trains the user to run the loop by hand; the ask only fires at critical, after the ladder has spent its tactics on work the loop could do alone.';

/** Operator note. */
export const askNote: string = 'One question, not a list. The user owns the decision; the loop owes them a clean, short statement of the tradeoff.';

/** Why this tactic serves the critical stall level. */
export const askLevelRationale: string = 'Critical means the loop is out of honest moves. Anything it does now would be motion without progress, and the loop does not do motion for its own sake.';

/** What the tactic refuses to do, as one prose line per refusal. */
export const askRefusals: readonly string[] = [
  'Never asks two questions at once; one decision per stop.',
  'Never asks what the session can decide alone; the ladder runs first.',
  'Never asks a vague question; the ask names the stuck step, the missing thing, and the options.',
  'Never hides a decision inside an option; each option is a real, distinct choice.',
];

// ---------------------------------------------------------------------------
// Registry spec.
// ---------------------------------------------------------------------------

/** Registry spec for this tactic. */
export const askTactic: DriveTactic = {
  id: 'ask',
  name: 'Ask the User',
  situation: askSituation,
  action: askAction,
  limits: askRefusals,
  level: 'critical',
  note: askNote,
  next: (step, session) => composeBlockedQuestion(session),
};

// ---------------------------------------------------------------------------
// Ask sections and options.
// ---------------------------------------------------------------------------

/** One section of the blocked question, with the session state it reads from. */
export interface AskSectionEntry {
  readonly id: string;
  readonly label: string;
  /** Where the section content comes from. */
  readonly source: string;
  /** What the section must contain to count as written. */
  readonly requires: string;
  readonly note: string;
}

/** The ask sections, in the order the question reads. */
export const ASK_SECTIONS: readonly AskSectionEntry[] = [
  {
    id: 'stuck',
    label: 'What is stuck',
    source: 'The active step title, its why, and the tactics already tried.',
    requires: 'Names the step and states the stall in plain words.',
    note: 'The question opens with the freeze, one line, no drama.',
  },
  {
    id: 'needed',
    label: 'What is needed',
    source: 'The unverified critical criteria, or the step why when criteria are not in play.',
    requires: 'One concrete missing thing, stated as a fact.',
    note: 'Needed is a noun, not a mood.',
  },
  {
    id: 'options',
    label: 'Options',
    source: 'The option catalog, filtered by session state.',
    requires: 'Two or three real options, each one a distinct decision.',
    note: 'Options are honest only when each would actually change what happens next.',
  },
  {
    id: 'question',
    label: 'The question',
    source: 'Composed from the three sections above.',
    requires: 'Exactly one question mark, on the final line.',
    note: 'The block ends on the question; the loop then waits and says so.',
  },
];

/** Derived count for registries and dashboards. */
export const ASK_SECTION_COUNT: number = ASK_SECTIONS.length;

/** One option the ask can offer, with the session state that qualifies it. */
export interface AskOptionEntry {
  readonly id: string;
  readonly option: string;
  /** When this option is honest to offer. */
  readonly when: string;
  /** The predicate over session state, expressed as prose. */
  readonly guard: (session: DriveSession) => boolean;
  readonly note: string;
}

/** The option catalog. */
export const ASK_OPTIONS: readonly AskOptionEntry[] = [
  {
    id: 'keep-going',
    option: 'Keep going: the loop runs the next untried tactic on the stuck step.',
    when: 'The stuck step still has tactics it has not recorded.',
    guard: (session) => activeStepHasUntriedTactics(session),
    note: 'Offered only when it is true; an option that lies is worse than no option.',
  },
  {
    id: 'change-course',
    option: 'Change course: the goal or the scope adjusts, and the plan replans.',
    when: 'The stall suggests the goal itself was underspecified.',
    guard: (session) => session.stall.attempts >= 2,
    note: 'The replan keeps the same exit rule; only the road map changes.',
  },
  {
    id: 'drop-step',
    option: 'Drop the step: it leaves the plan with a documented blocker and the goal continues.',
    when: 'The stuck step is not the only road to the criteria.',
    guard: (session) => session.criteria.some((criterion) => !criterion.critical && !criterion.satisfied) || session.criteria.length === 0,
    note: 'Dropping never touches a critical criterion; the exit rule holds.',
  },
  {
    id: 'provide-input',
    option: 'Provide the missing input: the user supplies the credential, decision, or resource the step names.',
    when: 'The needed line names a concrete, user-side thing.',
    guard: (session) => activeStepExists(session),
    note: 'The most common real answer, and the fastest one.',
  },
  {
    id: 'stop-for-now',
    option: 'Stop for now: the session parks on this question and resumes when you return.',
    when: 'Always honest; time is a decision too.',
    guard: () => true,
    note: 'The park is stated, never silent; the resume reads the pending question first.',
  },
];

/** Derived count for registries and dashboards. */
export const ASK_OPTION_COUNT: number = ASK_OPTIONS.length;

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------

/** True when the session has an active step at all. */
export function activeStepExists(session: DriveSession): boolean {
  return activeStepOf(session) !== null;
}

/** The active step, or null when the session carries none. */
export function activeStepOf(session: DriveSession): DriveStep | null {
  if (session.activeStepId === null) return null;
  const found = session.steps.find((step) => step.id === session.activeStepId && step.status === 'active');
  return found === undefined ? null : found;
}

/** True when the active step still has ladder tactics it has not recorded as tried. */
export function activeStepHasUntriedTactics(session: DriveSession): boolean {
  const step = activeStepOf(session);
  if (step === null) return false;
  return step.tacticsTried.length < 4;
}

/** The stuck line, from the active step and its tactic record. */
export function askStuckLine(session: DriveSession): string {
  const step = activeStepOf(session);
  if (step === null) {
    return session.steps.length === 0
      ? 'Stuck at the start: the session has a goal but no plan yet.'
      : `Stuck: the plan has run out of steps and the goal is not verified yet (${session.label}).`;
  }
  const tried = step.tacticsTried.length > 0 ? ` Tried so far: ${step.tacticsTried.join(', ')}.` : '';
  return `Stuck on "${step.title}" (${step.why}).${tried}`;
}

/** The needed line, from the unverified critical criteria or the step why. */
export function askNeededLine(session: DriveSession): string {
  const step = activeStepOf(session);
  const unmetCritical = session.criteria.filter((criterion) => criterion.critical && !criterion.satisfied);
  if (unmetCritical.length > 0) {
    return `Needed: ${unmetCritical.map((criterion) => criterion.description).join('; ')}.`;
  }
  if (step !== null) {
    return `Needed: ${step.why.replace(/\.$/, '')} — the missing piece sits with you, not with the loop.`;
  }
  return 'Needed: a decision from you on where this goal goes next.';
}

/** The options the session may honestly offer, filtered by each guard, capped at three. */
export function askOptionsFor(session: DriveSession): readonly string[] {
  const options: string[] = [];
  for (const entry of ASK_OPTIONS) {
    if (options.length >= 3) break;
    if (entry.guard(session)) options.push(entry.option);
  }
  return options;
}

/** The composed blocked question: the ONE question the BLOCKED exit waits on. */
export function composeBlockedQuestion(session: DriveSession): string {
  const stuck = askStuckLine(session);
  const needed = askNeededLine(session);
  const options = askOptionsFor(session);
  const step = activeStepOf(session);
  const subject = step === null ? 'this goal' : `"${step.title}"`;
  const optionLines = options.length > 0
    ? ['', 'Your call. Here are the options:', ...options.map((option) => `- ${option}`)]
    : ['', 'Your call on how to proceed.'];
  return [
    stuck,
    needed,
    ...optionLines,
    '',
    `How do you want to handle ${subject}?`,
  ].join('\n');
}

/** True when the ask may fire at all: critical stalls only, never earlier. */
export function askAllowed(session: DriveSession): boolean {
  return session.stall.level === 'critical';
}

/** True when the composed block qualifies as the ONE question: exactly one question mark in the whole text. */
export function askIsSingleQuestion(text: string): boolean {
  const marks = text.split('').filter((ch) => ch === '?').length;
  return marks === 1;
}

/** The one-line journal entry for the ask. */
export function askLedgerLine(session: DriveSession): string {
  return `ask(${session.stall.attempts} attempts, last ${session.stall.lastTactic || 'none'}) on ${session.id}: one blocked question, loop waits`;
}

/** What the narrate carries when the ask fires, in the house voice. */
export const askNarrateLine: string =
  'This one is yours to call. The loop holds here until you answer.';

/** Pre-ask checklist, in order. */
export function askChecklist(session: DriveSession): readonly string[] {
  return [
    `Level check: the stall is ${session.stall.level}; the ask fires at critical only.`,
    `Stuck line: ${askStuckLine(session)}`,
    `Needed line: ${askNeededLine(session)}`,
    `Options honest: each one offered would actually change what happens next.`,
    `One question: the block ends with exactly one question mark.`,
    `Wait stated: the loop says it is holding, then stops ticking until the answer.`,
  ];
}

/** Prose operating point for hosts and dashboards. */
export function askDescribe(): string {
  return `${askName}: critical level; composes the ONE blocked question from ${ASK_SECTION_COUNT} sections and up to three honest options; the loop waits on the answer, and says so.`;
}

/** Contrast line for the tactic ladder documentation. */
export function askContrastWithDocument(): string {
  return 'The ask is for decisions; the document tactic is for waits. If the user answering would change what happens next, ask. If the answer is known and the world is slow, write the blocker card instead.';
}

/** Tone rules the composed question follows, as prose; the voice never changes to ask. */
export const askToneRules: readonly string[] = [
  'Substance first: the stuck line opens the block; no preamble, no softening.',
  'Short sentences; one idea per line.',
  'Specific beats impressive: real step titles, real criteria, real options.',
  'No pressure: "Your call" is a fact, not a nudge.',
  'No apology padding; a stall is a state, not a failure of character.',
];

/** The wait line the loop states right after the ask; the pause is announced, never silent. */
export const askWaitLine: string =
  'The loop holds here. Nothing runs until you answer.';

/** How the question travels: the session stores it in pendingQuestion and re-reads it verbatim on resume. */
export function askPendingCarry(session: DriveSession): string {
  if (session.pendingQuestion.length === 0) {
    return 'No question is pending; the loop is free to walk.';
  }
  return `Pending question carried verbatim: "${session.pendingQuestion.split('\n')[0]}" — the resume reads the whole block before any step runs.`;
}

/** Composed-question audit: which sections are present and whether the one-question rule holds. */
export function askSectionAudit(text: string): readonly { section: string; present: boolean; why: string }[] {
  const lines = text.split('\n');
  return [
    { section: 'stuck', present: lines[0].startsWith('Stuck'), why: 'The block opens with the freeze.' },
    { section: 'needed', present: lines.some((line) => line.startsWith('Needed:')), why: 'The needed line states the missing thing as a fact.' },
    { section: 'options', present: text.includes('Your call'), why: 'The options block is honest only with the call stated.' },
    { section: 'question', present: askIsSingleQuestion(text), why: 'Exactly one question mark in the whole text.' },
  ];
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_NOW = 1_737_679_200_000;

function exampleStep(overrides: Partial<DriveStep> & Pick<DriveStep, 'id' | 'title' | 'why'>): DriveStep {
  return {
    status: 'active',
    tacticsTried: ['retry', 'split', 'reroute', 'simplify'],
    attempts: 4,
    receipt: '',
    ...overrides,
  };
}

function exampleSession(steps: readonly DriveStep[], stallAttempts: number, lastTactic: string): DriveSession {
  return {
    id: 'goal-ex-ask',
    goal: 'Move the photo library to the new archive layout.',
    label: 'photo archive',
    status: 'running',
    scope: 'The local photo library directory only.',
    criteria: [],
    steps,
    activeStepId: steps.length > 0 ? steps[0].id : null,
    stall: { level: 'critical', attempts: stallAttempts, lastTactic: lastTactic },
    checkpoints: [],
    openedAt: EXAMPLE_NOW - 24_000_000,
    lastActedAt: EXAMPLE_NOW - 1_200_000,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

/** Worked example, positive: tactics spent, the user holds the missing decision. */
export const askExampleDecision = {
  session: exampleSession([
    exampleStep({
      id: 'step-5',
      title: 'Pick the archive layout for duplicates',
      why: 'The duplicates policy decides which copy the archive keeps.',
    }),
  ], 4, 'reorder'),
  note: 'composeBlockedQuestion reads: Stuck on "Pick the archive layout for duplicates" (The duplicates policy decides which copy the archive keeps.). Tried so far: retry, split, reroute, simplify. Needed: ... Options: stop-for-now and change-course qualify. The block ends with one question: How do you want to handle "Pick the archive layout for duplicates"?',
};

/** Worked example, positive: the plan ran out of steps before the criteria verified. */
export const askExamplePlanExhausted = {
  session: {
    ...exampleSession([], 2, 'simplify'),
    steps: [] as readonly DriveStep[],
    activeStepId: null,
  },
  note: 'With no active step and an unverified goal, askStuckLine reads: Stuck: the plan has run out of steps and the goal is not verified yet (photo archive). The question asks about the goal itself, not a step.',
};

/** Worked example, negative: the ask fires before the ladder is spent. */
export const askExampleNegative = {
  session: {
    ...exampleSession([
      exampleStep({
        id: 'step-2',
        title: 'Copy the library into the archive layout',
        why: 'The copy honors the layout the user picked.',
        tacticsTried: ['retry'],
        attempts: 1,
      }),
    ], 1, 'retry'),
    stall: { level: 'first', attempts: 1, lastTactic: 'retry' } as { level: 'first' | 'escalating' | 'critical' | 'none'; attempts: number; lastTactic: string },
  },
  note: 'askAllowed reads false at the first stall; the ladder owes a narrowed retry before any question. Asking here would train the user to run the loop by hand.',
};

/** Example composed question for the decision case, as the session would carry it. */
export const askExampleComposed: string = [
  'Stuck on "Pick the archive layout for duplicates" (The duplicates policy decides which copy the archive keeps.). Tried so far: retry, split, reroute, simplify.',
  'Needed: The duplicates policy decides which copy the archive keeps — the missing piece sits with you, not with the loop.',
  '',
  'Your call. Here are the options:',
  `- ${ASK_OPTIONS[1].option}`,
  `- ${ASK_OPTIONS[4].option}`,
  '',
  'How do you want to handle "Pick the archive layout for duplicates"?',
].join('\n');

/** Worked example, positive: the input case, where the user holds the credential. */
export const askExampleInput = {
  session: exampleSession([
    exampleStep({
      id: 'step-7',
      title: 'Restore the archive from the hosted backup',
      why: 'The restore needs the backup passphrase only the user holds.',
    }),
  ], 4, 'ask'),
  note: 'The needed line names the passphrase as the missing piece; provide-input is the honest lead option, and the wait line makes the hold explicit. The loop never collects the passphrase itself.',
};

/** Example resume mapping for each answer, as the host applies it. */
export const askResumeMapping: readonly { answer: string; statusAfter: string; note: string }[] = [
  { answer: 'keep going', statusAfter: 'running', note: 'the stuck step keeps its record; the next untried tactic applies' },
  { answer: 'change course', statusAfter: 'planning', note: 'the plan rebuilds inside the same exit rule; the goal text moves only if the user rewrote it' },
  { answer: 'provide input', statusAfter: 'running', note: 'pendingQuestion clears; the stuck step resumes with the input recorded in scope' },
  { answer: 'drop the step', statusAfter: 'running', note: 'the step leaves the plan with a blocker receipt; the goal continues' },
  { answer: 'stop for now', statusAfter: 'awaiting-user', note: 'the session parks; the resume reads the pending question first' },
];

/** Interpretation examples as data: what each answer asks the loop to do next. */
export const askOutcomeExamples: readonly { answer: string; reads: string }[] = [
  { answer: 'keep going', reads: 'the session re-enters running with a fresh tactic on the same step; the stall counter keeps its history' },
  { answer: 'change course', reads: 'the plan replans inside the same exit rule; the goal text moves only when the user rewrites it' },
  { answer: 'provide input', reads: 'the session resumes the stuck step with the input in hand; the question clears from pending' },
  { answer: 'drop the step', reads: 'the step leaves with a documented blocker; the criteria set is untouched and the goal continues' },
  { answer: 'stop for now', reads: 'the session parks on the pending question; the resume reads it first, verbatim' },
];

/** Example section audit for the composed decision question, as the host would run it. */
export const askExampleAudit = {
  text: askExampleComposed,
  audit: askSectionAudit(askExampleComposed),
  note: 'Four sections present, one question mark total; the block qualifies as the ONE question and may ride the BLOCKED exit.',
};
