/**
 * ----------------------------------------------------------------------------
 *
 * The report shape for a stuck step: what failed, which attempt this is,
 * and what the loop tries next. One breath long, never apologetic.
 *
 */

import type { DriveReportDetail, DriveReportShape, DriveSession, DriveStep } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** What this shape is, in one phrase. */
export const stallShapeName: string = 'Stall Report Shape';

/** Why the shape exists, in one sentence. */
export const stallShapePurpose: string =
  'A stall report names the failure, counts the attempt, and says what the loop tries next, so a stuck step reads as progress in progress, not as silence.';

/** Operating notes for hosts and reviewers. */
export const stallShapeNote: string =
  'Thirty-five words, no apologies, no spinning. The loop reports the stall every time the tactic changes; the escalation ladder lives in the loop policy, not here.';

/** Longer notes, each one a claim a reviewer can check against the code. */
export const stallShapeNotes: readonly string[] = [
  'The attempt number comes from the stall text when it carries one ("attempt 2", "2nd attempt"); otherwise the shape reports attempt 1.',
  'A missing failure description reads as "the usual approach stopped landing"; the shape never invents a technical cause.',
  'The trying clause always appears; a stall report without a next move is a dead end, and the loop does not do dead ends.',
  'Stalls repeat by nature, so every line stays fresh enough to read five times in a row.',
  'No exclamation marks: a stall is weather, not drama.',
];

// ---------------------------------------------------------------------------
// Budget and wording constants.
// ---------------------------------------------------------------------------

/** Word ceiling for one stall narration. */
export const STALL_WORD_BUDGET: number = 35;

/** The sentence shapes with slots, exactly as the spec carries them. */
export const STALL_LINE_SHAPES: readonly string[] = [
  'Step <n> stalled (attempt <k>).',
  '<stall>.',
  'Trying <next>.',
];

/** The fallback failure description when the detail carries none. */
export const STALL_FALLBACK_TEXT: string = 'the usual approach stopped landing';

/** The fallback trying clause when the detail carries no next tactic. */
export const TRY_FALLBACK_TEXT: string = 'the next tactic on the ladder';

// ---------------------------------------------------------------------------
// Attempt parsing and labeling.
// ---------------------------------------------------------------------------

/**
 * Pull the attempt number out of the stall text. Accepts "attempt 3",
 * "third attempt" style ordinals for 1 through 12, and bare "3rd attempt".
 * Returns 1 when nothing matches; a first attempt is still an attempt.
 */
export function attemptFromStall(stall: string | undefined): number {
  if (stall === undefined) return 1;
  const text = stall.trim();
  const numeric = /attempt\s*#?(\d+)/i.exec(text);
  if (numeric !== null) return Math.max(1, Number(numeric[1]));
  const ordinal = /(\d+)\s*(?:st|nd|rd|th)\s+attempt/i.exec(text);
  if (ordinal !== null) return Math.max(1, Number(ordinal[1]));
  const words: Readonly<Record<string, number>> = {
    first: 1, second: 2, third: 3, fourth: 4, fifth: 5,
    sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
    eleventh: 11, twelfth: 12,
  };
  const wordMatch = /(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)\s+attempt/i.exec(text);
  if (wordMatch !== null) {
    const key = (wordMatch[1] ?? '').toLowerCase();
    const found = words[key];
    if (found !== undefined) return found;
  }
  return 1;
}

/** Label an attempt the way English does: 1st, 2nd, 3rd, 4th, 11th, 21st. */
export function attemptLabel(attempt: number): string {
  const safe = Math.max(1, Math.round(attempt));
  const mod100 = safe % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${safe}th`;
  switch (safe % 10) {
    case 1: return `${safe}st`;
    case 2: return `${safe}nd`;
    case 3: return `${safe}rd`;
    default: return `${safe}th`;
  }
}

/**
 * Where the attempt sits on the escalation ladder, as one plain phrase.
 * The loop owns the thresholds; this only words the position.
 */
export function escalationPhrase(attempt: number, askAfter: number): string {
  if (attempt <= 1) return 'first try on this step';
  if (attempt < askAfter) return 'escalating retries';
  if (attempt === askAfter) return 'one try past the ask threshold';
  return 'well past the ask threshold; the user question comes next';
}

// ---------------------------------------------------------------------------
// Wording helpers.
// ---------------------------------------------------------------------------

/** Count words the way a person does: whitespace-separated, no empties. */
export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter((word) => word.length > 0).length;
}

/** Collapse trailing periods and whitespace; the line templates own the periods. */
export function stripTrailingPeriod(text: string): string {
  return text.trim().replace(/[.\s]+$/, '');
}

/** The failure clause, quoted as the loop wrote it, or the honest fallback. No trailing period; the template owns it. */
export function stallClause(detail: DriveReportDetail): string {
  const stall = detail.stall?.trim() ?? '';
  return stall.length > 0 ? stripTrailingPeriod(stall) : STALL_FALLBACK_TEXT;
}

/** The trying clause, or the ladder fallback. No trailing period; the template owns it. */
export function tryingClause(detail: DriveReportDetail): string {
  const next = detail.next?.trim() ?? '';
  return next.length > 0 ? stripTrailingPeriod(next) : TRY_FALLBACK_TEXT;
}

/** The slots the line templates need, computed once per detail. Pure. */
export function stallSlots(detail: DriveReportDetail): Readonly<Record<string, string>> {
  const number = detail.step?.trim().match(/\d+/) ?? null;
  return {
    n: number !== null ? (number[0] ?? '') : '',
    k: String(attemptFromStall(detail.stall)),
    stall: stallClause(detail),
    next: tryingClause(detail),
  };
}

/** Fill "<key>" slots in a line template. Pure. */
export function interpolateLine(template: string, slots: Readonly<Record<string, string>>): string {
  return template.replace(/<([a-z]+)>/g, (whole: string, key: string): string => {
    const value = slots[key];
    return value === undefined ? whole : value;
  });
}

/**
 * Build the stall lines for one detail. Pure. When the detail carries no
 * step number, the line says "The step" rather than printing a bare gap.
 */
export function stallLines(detail: DriveReportDetail): readonly string[] {
  const slots = stallSlots(detail);
  const stepNumber = slots['n'] ?? '';
  const attempt = slots['k'] ?? '1';
  const [, second, third] = STALL_LINE_SHAPES;
  const first = stepNumber.length > 0
    ? `Step ${stepNumber} stalled (attempt ${attempt}).`
    : `The step stalled (attempt ${attempt}).`;
  return [
    first,
    interpolateLine(second ?? '<stall>', slots),
    interpolateLine(third ?? 'Trying <next>.', slots),
  ];
}

// ---------------------------------------------------------------------------
// The shape.
// ---------------------------------------------------------------------------

/** The stall report shape: attempt line, failure line, trying line. */
export const stallShape: DriveReportShape = {
  id: 'report-stall',
  name: 'Stall Report',
  purpose: stallShapePurpose,
  events: ['stall'],
  lines: STALL_LINE_SHAPES,
  wordBudget: STALL_WORD_BUDGET,
  note: stallShapeNote,
  compose: (detail: DriveReportDetail): string => stallLines(detail).join(' '),
};

// ---------------------------------------------------------------------------
// Budget checks and host lines.
// ---------------------------------------------------------------------------

/** Word count of the narration this detail would produce. */
export function stallWordCount(detail: DriveReportDetail): number {
  return countWords(stallShape.compose(detail));
}

/** True when the narration would exceed the shape's budget. */
export function stallOverBudget(detail: DriveReportDetail): boolean {
  return stallWordCount(detail) > STALL_WORD_BUDGET;
}

/**
 * Compose under budget: when the raw narration overruns, trim the failure
 * clause to fit. The attempt line and the trying line never shrink; a stall
 * report without its next move is not worth printing.
 */
export function composeStallWithinBudget(detail: DriveReportDetail): string {
  const narration = stallShape.compose(detail);
  if (!stallOverBudget(detail)) return narration;
  const stallWords = countWords(stallClause(detail));
  const overhead = stallWordCount(detail) - stallWords;
  const roomForStall = Math.max(3, STALL_WORD_BUDGET - overhead);
  const words = stallClause(detail).trim().split(/\s+/).filter((word) => word.length > 0);
  const trimmed = words.slice(0, roomForStall).join(' ');
  return stallShape.compose({ ...detail, stall: trimmed });
}

/** The shape contract as checkable lines. */
export function describeStallShape(): readonly string[] {
  return [
    'events: stall only',
    'budget: 35 words; attempt line, failure line, trying line, in that order',
    'attempt number parses from the stall text; bare "stalled" reports attempt 1',
    'overrun trims the failure clause; attempt and trying lines never shrink',
    'compose is pure: same detail, same narration, every time',
  ];
}

/** The voice rules this shape enforces on itself, as checkable lines. */
export function describeStallVoice(): readonly string[] {
  return [
    'no apologies and no spinning; the failure is stated once, plainly',
    'no exclamation marks anywhere in the narration',
    'specific beats impressive: file names, counts, and error text beat adjectives',
    'the trying clause is a concrete tactic, never "keep trying"',
    'every stall report could be read five times in a row without going stale',
  ];
}

// ---------------------------------------------------------------------------
// Repeat heat — the same step stalling tick after tick.
// ---------------------------------------------------------------------------

/**
 * How many consecutive stall details, reading from the newest, name the
 * same step. A heat of one is a normal stall; a heat of three or more means
 * the report stays one line but the ladder is moving underneath it.
 */
export function stallHeat(details: readonly DriveReportDetail[]): number {
  let heat = 0;
  for (let i = details.length - 1; i >= 0; i--) {
    const step = details[i]?.step?.trim() ?? '';
    if (step.length === 0) break;
    const previous = details[i - 1]?.step?.trim() ?? '';
    if (i === details.length - 1) {
      heat = 1;
      continue;
    }
    if (previous === step) heat += 1;
    else break;
  }
  return heat;
}

/** The repeat note a host can append when heat climbs; empty at heat 1. */
export function stallHeatNote(details: readonly DriveReportDetail[]): string {
  const heat = stallHeat(details);
  if (heat <= 1) return '';
  return `Same step, ${heat} stall reports running; the ladder is moving underneath the one-line report.`;
}

/** The shape contract as checkable lines, duplicated none. */
export const STALL_SHAPE_CHECKLIST: readonly string[] = [
  'one stall report per tactic change, not per tick',
  'the attempt number in the narration always matches the session stall counter',
  'a stall on a risky step still reports through this shape; the checkpoint policy handles the snapshot',
  'the report never suggests the user is at fault; the tactic failed, not the person',
  'heat of three or more is the cue for the loop to consider the user question, not for the report to grow',
];

// ---------------------------------------------------------------------------
// Worked examples — fixtures and annotations.
// ---------------------------------------------------------------------------

/** One goal string the examples share, so the narrations read as one session. */
export const STALL_EXAMPLE_GOAL: string = 'Back up the photo library to the local drive';

/**
 * Positive example: the stall text carries its attempt, and the loop has
 * already picked the next tactic. Twenty words, one breath.
 */
export const stallExample = {
  detail: {
    event: 'stall',
    goal: STALL_EXAMPLE_GOAL,
    step: '4',
    stall: 'Attempt 2: the drive dropped offline mid-copy; remount failed twice.',
    next: 'copy in smaller batches with a checksum after each batch.',
  } as DriveReportDetail,
  annotation:
    'compose reads "Step 4 stalled (attempt 2). Attempt 2: the drive dropped offline mid-copy; remount failed twice. Trying copy in smaller batches with a checksum after each batch." Facts, count, next move; nothing else.',
};

/**
 * Negative examples: the detail arrives thin. The fallbacks are sentences
 * the shape says on purpose, not blanks it leaves behind.
 */
export const stallNegativeExamples = {
  bareStall: {
    detail: {
      event: 'stall',
      goal: STALL_EXAMPLE_GOAL,
      step: '2',
      stall: 'the copy loop timed out at the same file three runs in a row.',
      next: 'skip the file, park it on the failed list, and finish the rest.',
    } as DriveReportDetail,
    annotation:
      'No attempt in the text, so the line reads "attempt 1". The park-and-continue tactic shows up verbatim in the trying clause.',
  },
  noStallText: {
    detail: {
      event: 'stall',
      goal: STALL_EXAMPLE_GOAL,
      step: 'Step 3',
      next: 'run the copy with verbose logging to find the failing file.',
    } as DriveReportDetail,
    annotation:
      'The failure line reads the fallback: "The usual approach stopped landing." Inventing a cause would be lying with specifics.',
  },
  noNext: {
    detail: {
      event: 'stall',
      goal: STALL_EXAMPLE_GOAL,
      step: '5',
      stall: 'Attempt 3: the checksum pass disagrees with the copy pass on two files.',
    } as DriveReportDetail,
    annotation:
      'The trying line reads "Trying the next tactic on the ladder." The ladder owns the real choice; the report just admits it is coming.',
  },
};

/**
 * A session fixture with a stalled step, so the session bridge example
 * builds its detail from real state the way the narration cadence will.
 */
const STALL_FIXTURE_SESSION: DriveSession = {
  id: 'goal-backup-run-42',
  goal: STALL_EXAMPLE_GOAL,
  label: 'backup run 42',
  status: 'running',
  scope: 'the local backup drive only; nothing uploads anywhere',
  criteria: [],
  steps: [
    {
      id: 'bk1',
      title: 'Snapshot the library manifest',
      why: 'The manifest decides what a complete run means.',
      status: 'done',
      tacticsTried: [],
      attempts: 1,
      receipt: 'Manifest frozen at 18,204 files, 1.9 TB.',
    },
    {
      id: 'bk2',
      title: 'Copy the changed files',
      why: 'Incremental first; the bulk only moves when it must.',
      status: 'failed',
      tacticsTried: ['retry-smaller'],
      attempts: 2,
      receipt: '',
    },
    {
      id: 'bk3',
      title: 'Verify the copied set',
      why: 'A copy without verification is a hope.',
      status: 'pending',
      tacticsTried: [],
      attempts: 0,
      receipt: '',
    },
  ],
  activeStepId: 'bk2',
  stall: { level: 'first', attempts: 2, lastTactic: 'retry-smaller' },
  checkpoints: [],
  openedAt: 1_737_679_200_000,
  lastActedAt: 1_737_679_400_000,
  closedAt: null,
  pendingQuestion: '',
  haltReason: '',
};

/**
 * Build a stall detail from a session and its stuck step. The attempt
 * number is parsed by the shape from the stall text; the failure clause
 * carries the step's stated reason, and the trying clause names the last
 * tactic the loop has queued.
 */
export function stallDetailFor(session: DriveSession, step: DriveStep, attempt: number, lastTactic: string): DriveReportDetail {
  const index = session.steps.findIndex((candidate) => candidate.id === step.id);
  return {
    event: 'stall',
    goal: session.goal,
    step: String(index + 1),
    stall: `Attempt ${attempt} failed the same way: ${step.why}`,
    next: lastTactic.length > 0 ? `${lastTactic}, adjusted to the failure just observed` : undefined,
  };
}

/** The narrations as computed data; every line is real compose output. */
export function exampleStallNarrations(): readonly { readonly label: string; readonly narration: string; readonly words: number }[] {
  const rows: { label: string; detail: DriveReportDetail }[] = [
    { label: 'full detail', detail: stallExample.detail },
    { label: 'bare stall', detail: stallNegativeExamples.bareStall.detail },
    { label: 'no stall text', detail: stallNegativeExamples.noStallText.detail },
    { label: 'no next', detail: stallNegativeExamples.noNext.detail },
  ];
  return rows.map((row) => ({
    label: row.label,
    narration: stallShape.compose(row.detail),
    words: stallWordCount(row.detail),
  }));
}

/** The session bridge as computed data: the fixture's stuck step, narrated. */
export function exampleStallFromSession(): readonly { readonly narration: string; readonly words: number; readonly position: string }[] {
  const stuck = STALL_FIXTURE_SESSION.steps.find((step) => step.status === 'failed');
  if (stuck === undefined) return [];
  const detail = stallDetailFor(STALL_FIXTURE_SESSION, stuck, STALL_FIXTURE_SESSION.stall.attempts, STALL_FIXTURE_SESSION.stall.lastTactic);
  const narration = composeStallWithinBudget(detail);
  return [
    {
      narration,
      words: countWords(narration),
      position: escalationPhrase(STALL_FIXTURE_SESSION.stall.attempts, 3),
    },
  ];
}

/** The repeat case as computed data: three tick reports for the same step. */
export function exampleStallRepeatCase(): readonly { readonly narration: string; readonly heat: number; readonly heatNote: string }[] {
  const base = stallNegativeExamples.bareStall.detail;
  const ticks: DriveReportDetail[] = [
    { ...base, stall: 'the copy loop timed out at the same file three runs in a row.' },
    { ...base, stall: 'attempt 2. The retry hit the same timeout at the same file.' },
    { ...base, stall: 'attempt 3. The smaller-batch copy still times out at the same file.' },
  ];
  return ticks.map((detail) => {
    const prefix = ticks.slice(0, ticks.indexOf(detail) + 1);
    const narration = composeStallWithinBudget(detail);
    return { narration, heat: stallHeat(prefix), heatNote: stallHeatNote(prefix) };
  });
}
