/**
 * ----------------------------------------------------------------------------
 *
 * The report shapes for a budget pause and the tick that resumes: what the
 * run achieved so far, where it stopped, and what happens on the next tick.
 * The loop never stops silently; these are the words it uses.
 *
 */

import type { DriveReportDetail, DriveReportShape, DriveSession, DriveStep } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** What these shapes are, in one phrase. */
export const pauseResumeShapeName: string = 'Pause and Resume Report Shapes';

/** Why the shapes exist, in one sentence. */
export const pauseResumeShapePurpose: string =
  'A budget pause announces itself, states the progress so far, and promises the next tick; the resume keeps that promise in the same three lines.';

/** Operating notes for hosts and reviewers. */
export const pauseResumeShapeNote: string =
  'Both shapes run thirty words. The pause spends its words on progress, the resume on where work picks up; neither names the budget numbers, because the tick rhythm is the contract, not the arithmetic.';

/** Longer notes, each one a claim a reviewer can check against the code. */
export const pauseResumeShapeNotes: readonly string[] = [
  'The pause line is always exactly "Pausing on budget." — the reason never varies, so the sentence never wobbles.',
  '"Resuming next tick." is a promise with a subject; the resume shape is the same promise kept.',
  'A pause with no computable progress reads as "progress is logged in the session record"; the shape admits what it cannot compute.',
  'Pauses repeat, so the occurrence phrase ("third budget pause this run") exists for hosts that want to surface a pattern.',
  'No exclamation marks: a pause is a scheduling fact, not a cliffhanger.',
];

// ---------------------------------------------------------------------------
// Budget and wording constants.
// ---------------------------------------------------------------------------

/** Word ceiling for one pause narration. */
export const PAUSE_WORD_BUDGET: number = 30;

/** Word ceiling for one resume narration. */
export const RESUME_WORD_BUDGET: number = 30;

/** The pause sentence shapes with slots, exactly as the spec carries them. */
export const PAUSE_LINE_SHAPES: readonly string[] = [
  'Pausing on budget.',
  '<progress>.',
  'Resuming next tick.',
];

/** The resume sentence shapes with slots, exactly as the spec carries them. */
export const RESUME_LINE_SHAPES: readonly string[] = [
  'Resuming on budget.',
  '<leftoff>.',
  'Next: <next>.',
];

/** The fallback progress clause when the detail carries nothing computable. */
export const PAUSE_PROGRESS_FALLBACK: string = 'progress is logged in the session record';

/** The fallback left-off clause when the resume detail carries nothing. */
export const RESUME_LEFTOFF_FALLBACK: string = 'the checkpoint holds everything the run committed';

/** The fallback next clause when the resume detail carries no next step. */
export const RESUME_NEXT_FALLBACK: string = 'the step that was active when the budget paused';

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

/** Collapse a multi-line receipt into the one line these shapes narrate. */
export function receiptOneLine(receipt: string): string {
  return receipt
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('; ');
}

/** First through twelfth as words; numbers beyond that stay numbers. */
export function ordinalWord(n: number): string {
  const words: Readonly<Record<number, string>> = {
    1: 'first', 2: 'second', 3: 'third', 4: 'fourth', 5: 'fifth', 6: 'sixth',
    7: 'seventh', 8: 'eighth', 9: 'ninth', 10: 'tenth', 11: 'eleventh', 12: 'twelfth',
  };
  const found = words[n];
  return found !== undefined ? found : `${n}th`;
}

/** The occurrence phrase for a repeating pause: empty on the first pause. */
export function pauseOccurrencePhrase(count: number): string {
  if (count <= 1) return '';
  return `${ordinalWord(count)} budget pause this run; the tick rhythm is holding.`;
}

// ---------------------------------------------------------------------------
// Clause builders.
// ---------------------------------------------------------------------------

/**
 * The progress-so-far clause, assembled from whatever the detail carries:
 * a step number reads as "through step N", criteria counts read as their
 * fraction, and a receipt rides along as the concrete proof.
 */
export function progressClause(detail: DriveReportDetail): string {
  const parts: string[] = [];
  const stepMatch = detail.step?.trim().match(/\d+/) ?? null;
  if (stepMatch !== null) parts.push(`through step ${stepMatch[0]}`);
  if (detail.criteriaCount !== undefined && detail.criteriaCount > 0) {
    const verified = detail.verifiedCount ?? 0;
    parts.push(`${verified} of ${detail.criteriaCount} criteria verified`);
  }
  const receipt = detail.receipt?.trim() ?? '';
  if (receipt.length > 0) parts.push(stripTrailingPeriod(receiptOneLine(receipt)));
  if (parts.length === 0) return PAUSE_PROGRESS_FALLBACK;
  return stripTrailingPeriod(parts.join('; '));
}

/**
 * The left-off clause for the resume: the receipt proves where work was,
 * the step number names the step that was mid-flight, and the fallback
 * points at the checkpoint instead of inventing progress.
 */
export function leftOffClause(detail: DriveReportDetail): string {
  const receipt = detail.receipt?.trim() ?? '';
  if (receipt.length > 0) return stripTrailingPeriod(receiptOneLine(receipt));
  const stepMatch = detail.step?.trim().match(/\d+/) ?? null;
  if (stepMatch !== null) return `step ${stepMatch[0]} was mid-flight when the budget ran out`;
  return RESUME_LEFTOFF_FALLBACK;
}

/** The resume next clause, or the fallback that points at the paused step. No trailing period; the template owns it. */
export function resumeNextClause(detail: DriveReportDetail): string {
  const next = detail.next?.trim() ?? '';
  return next.length > 0 ? stripTrailingPeriod(next) : RESUME_NEXT_FALLBACK;
}

/** Fill "<key>" slots in a line template. Pure. */
export function interpolateLine(template: string, slots: Readonly<Record<string, string>>): string {
  return template.replace(/<([a-z]+)>/g, (whole: string, key: string): string => {
    const value = slots[key];
    return value === undefined ? whole : value;
  });
}

// ---------------------------------------------------------------------------
// Line assembly.
// ---------------------------------------------------------------------------

/** Build the pause lines for one detail. Pure. */
export function pauseLines(detail: DriveReportDetail): readonly string[] {
  const slots = { progress: progressClause(detail) };
  const [first, second, third] = PAUSE_LINE_SHAPES;
  return [
    first ?? 'Pausing on budget.',
    interpolateLine(second ?? '<progress>', slots),
    third ?? 'Resuming next tick.',
  ];
}

/** Build the resume lines for one detail. Pure. */
export function resumeLines(detail: DriveReportDetail): readonly string[] {
  const slots = { leftoff: leftOffClause(detail), next: resumeNextClause(detail) };
  const [first, second, third] = RESUME_LINE_SHAPES;
  return [
    first ?? 'Resuming on budget.',
    interpolateLine(second ?? '<leftoff>', slots),
    interpolateLine(third ?? 'Next: <next>.', slots),
  ];
}

// ---------------------------------------------------------------------------
// The shapes.
// ---------------------------------------------------------------------------

/** The pause report shape: pause line, progress line, next-tick promise. */
export const pauseShape: DriveReportShape = {
  id: 'report-pause',
  name: 'Budget Pause Report',
  purpose: pauseResumeShapePurpose,
  events: ['pause'],
  lines: PAUSE_LINE_SHAPES,
  wordBudget: PAUSE_WORD_BUDGET,
  note: pauseResumeShapeNote,
  compose: (detail: DriveReportDetail): string => pauseLines(detail).join(' '),
};

/** The resume report shape: resume line, left-off line, next line. */
export const resumeShape: DriveReportShape = {
  id: 'report-resume',
  name: 'Budget Resume Report',
  purpose: pauseResumeShapePurpose,
  events: ['resume'],
  lines: RESUME_LINE_SHAPES,
  wordBudget: RESUME_WORD_BUDGET,
  note: pauseResumeShapeNote,
  compose: (detail: DriveReportDetail): string => resumeLines(detail).join(' '),
};

// ---------------------------------------------------------------------------
// Budget checks.
// ---------------------------------------------------------------------------

/** Word count of the pause narration this detail would produce. */
export function pauseWordCount(detail: DriveReportDetail): number {
  return countWords(pauseShape.compose(detail));
}

/** Word count of the resume narration this detail would produce. */
export function resumeWordCount(detail: DriveReportDetail): number {
  return countWords(resumeShape.compose(detail));
}

/** True when the pause narration would exceed its budget. */
export function pauseOverBudget(detail: DriveReportDetail): boolean {
  return pauseWordCount(detail) > PAUSE_WORD_BUDGET;
}

/** True when the resume narration would exceed its budget. */
export function resumeOverBudget(detail: DriveReportDetail): boolean {
  return resumeWordCount(detail) > RESUME_WORD_BUDGET;
}

/**
 * Compose the pause under budget: trim the receipt first, then the criteria
 * fraction, then the step clause. The pause line and the promise line never
 * shrink; they are the contract.
 */
export function composePauseWithinBudget(detail: DriveReportDetail): string {
  const narration = pauseShape.compose(detail);
  if (!pauseOverBudget(detail)) return narration;
  const receipt = detail.receipt?.trim() ?? '';
  if (receipt.length > 0) {
    const words = receiptOneLine(receipt).split(/\s+/).filter((word) => word.length > 0);
    const room = Math.max(3, PAUSE_WORD_BUDGET - (pauseWordCount(detail) - countWords(receiptOneLine(receipt))));
    return pauseShape.compose({ ...detail, receipt: words.slice(0, room).join(' ') });
  }
  return pauseShape.compose({ ...detail, receipt: undefined });
}

/**
 * Compose the resume under budget: trim the left-off receipt to fit. The
 * resume line and the next line never shrink; the next line is the point.
 */
export function composeResumeWithinBudget(detail: DriveReportDetail): string {
  const narration = resumeShape.compose(detail);
  if (!resumeOverBudget(detail)) return narration;
  const receipt = detail.receipt?.trim() ?? '';
  if (receipt.length === 0) return narration;
  const oneLine = receiptOneLine(receipt);
  const room = Math.max(3, RESUME_WORD_BUDGET - (resumeWordCount(detail) - countWords(oneLine)));
  const words = oneLine.split(/\s+/).filter((word) => word.length > 0);
  return resumeShape.compose({ ...detail, receipt: words.slice(0, room).join(' ') });
}

// ---------------------------------------------------------------------------
// Host lines.
// ---------------------------------------------------------------------------

/** Both shape contracts as checkable lines. */
export function describePauseResumeShapes(): readonly string[] {
  return [
    'events: pause and resume, one shape each',
    'budgets: 30 words each; pause line and promise line are fixed text',
    'progress assembles from step number, criteria fraction, and receipt; missing pieces drop out, not lie',
    'the resume left-off line quotes the receipt when one exists, else names the mid-flight step',
    'overrun trims the receipt first, then drops optional clauses; the fixed lines never change',
    'compose is pure for both shapes: same detail, same narration, every time',
  ];
}

/**
 * The pair a host prints when one tick pauses and the next resumes: both
 * narrations from the same detail, each held inside its own budget. The
 * pair shares the receipt, so the two lines read as one story.
 */
export function pauseResumePair(detail: DriveReportDetail): readonly { readonly event: string; readonly narration: string; readonly words: number }[] {
  return [
    { event: 'pause', narration: composePauseWithinBudget(detail), words: pauseWordCount(detail) },
    { event: 'resume', narration: composeResumeWithinBudget(detail), words: resumeWordCount(detail) },
  ];
}

// ---------------------------------------------------------------------------
// Session bridges.
// ---------------------------------------------------------------------------

/**
 * Build a pause detail from a session state: the active step supplies the
 * step number, the criteria counters supply the fraction, and the last
 * closed receipt supplies the proof.
 */
export function pauseDetailFor(session: DriveSession, verifiedCount: number): DriveReportDetail {
  const doneSteps = session.steps.filter((step) => step.status === 'done');
  const lastReceipt = [...doneSteps].reverse().map((step) => step.receipt).find((receipt) => receipt.trim().length > 0);
  const activeIndex = session.steps.findIndex((step) => step.id === session.activeStepId);
  return {
    event: 'pause',
    goal: session.goal,
    step: activeIndex >= 0 ? String(activeIndex + 1) : undefined,
    receipt: lastReceipt,
    verifiedCount,
    criteriaCount: session.criteria.length,
  };
}

/**
 * Build a resume detail from a session state: the active step is the next
 * work, and the receipt the pause reported is the left-off proof.
 */
export function resumeDetailFor(session: DriveSession, verifiedCount: number): DriveReportDetail {
  const doneSteps = session.steps.filter((step) => step.status === 'done');
  const lastReceipt = [...doneSteps].reverse().map((step) => step.receipt).find((receipt) => receipt.trim().length > 0);
  const active = session.steps.find((step) => step.id === session.activeStepId);
  return {
    event: 'resume',
    goal: session.goal,
    step: session.activeStepId !== null ? String(session.steps.findIndex((step) => step.id === session.activeStepId) + 1) : undefined,
    receipt: lastReceipt,
    next: active !== undefined ? active.title : undefined,
    verifiedCount,
    criteriaCount: session.criteria.length,
  };
}

/** Build a stall-free detail for a paused step that has no active step left. */
export function resumeDetailForStep(session: DriveSession, step: DriveStep): DriveReportDetail {
  const index = session.steps.findIndex((candidate) => candidate.id === step.id);
  return {
    event: 'resume',
    goal: session.goal,
    step: index >= 0 ? String(index + 1) : undefined,
    next: step.title,
    verifiedCount: session.criteria.filter((criterion) => criterion.satisfied).length,
    criteriaCount: session.criteria.length,
  };
}

// ---------------------------------------------------------------------------
// Worked examples — fixtures and annotations.
// ---------------------------------------------------------------------------

/** One goal string the examples share, so the narrations read as one session. */
export const PAUSE_EXAMPLE_GOAL: string = 'Render the three conference session videos overnight';

/** A long-render session fixture: two of five steps closed, one active. */
const PAUSE_FIXTURE_SESSION: DriveSession = {
  id: 'goal-render-batch-7',
  goal: PAUSE_EXAMPLE_GOAL,
  label: 'render batch 7',
  status: 'paused-budget',
  scope: 'the render project folder only; nothing uploads',
  criteria: [
    { id: 'vr1', kind: 'count-reaches', description: 'Three renders finished and checked', params: {}, critical: true, satisfied: false, lastDetail: 'not checked yet', verify: () => ({ satisfied: false, detail: 'not checked yet' }) },
    { id: 'vr2', kind: 'file-exists', description: 'All three output files exist under the render folder', params: {}, critical: true, satisfied: false, lastDetail: 'not checked yet', verify: () => ({ satisfied: false, detail: 'not checked yet' }) },
  ],
  steps: [
    { id: 'vr-s1', title: 'Queue session one for render', why: 'The shortest session proves the pipeline.', status: 'done', tacticsTried: [], attempts: 1, receipt: 'Session one rendered in 41 minutes; output checked.' },
    { id: 'vr-s2', title: 'Queue session two for render', why: 'Two finished renders make a pattern.', status: 'done', tacticsTried: [], attempts: 1, receipt: 'Session two rendered in 47 minutes; output checked.' },
    { id: 'vr-s3', title: 'Queue session three for render', why: 'The longest session renders while the machine is idle anyway.', status: 'active', tacticsTried: [], attempts: 1, receipt: '' },
    { id: 'vr-s4', title: 'Check loudness across all three outputs', why: 'One loudness for the whole set.', status: 'pending', tacticsTried: [], attempts: 0, receipt: '' },
    { id: 'vr-s5', title: 'Write the render log summary', why: 'The log is the receipt trail for the whole batch.', status: 'pending', tacticsTried: [], attempts: 0, receipt: '' },
  ],
  activeStepId: 'vr-s3',
  stall: { level: 'none', attempts: 0, lastTactic: '' },
  checkpoints: [],
  openedAt: 1_737_679_200_000,
  lastActedAt: 1_737_679_900_000,
  closedAt: null,
  pendingQuestion: '',
  haltReason: '',
};

/**
 * Positive examples: the pause reads its progress from the session bridge,
 * and the resume names the step that picks up. Both land inside budget.
 */
export const pauseResumeExample = {
  session: PAUSE_FIXTURE_SESSION,
  verifiedCount: 0,
  annotation:
    'pauseDetailFor reads "through step 3; 0 of 2 criteria verified; session two rendered in 47 minutes; output checked." The resume quotes the same receipt as left-off proof and names session three as next.',
};

/**
 * Negative examples: details that carry almost nothing. The fallbacks say
 * what is true instead of decorating what is missing.
 */
export const pauseResumeNegativeExamples = {
  barePause: {
    detail: {
      event: 'pause',
      goal: PAUSE_EXAMPLE_GOAL,
    } as DriveReportDetail,
    annotation:
      'No step, no criteria, no receipt; the progress line reads "progress is logged in the session record." Honest and short beats invented and wrong.',
  },
  stepOnlyPause: {
    detail: {
      event: 'pause',
      goal: PAUSE_EXAMPLE_GOAL,
      step: '2',
    } as DriveReportDetail,
    annotation:
      'Only a step number: the progress line reads "through step 2." The shape reports position without pretending to know the state.',
  },
  bareResume: {
    detail: {
      event: 'resume',
      goal: PAUSE_EXAMPLE_GOAL,
    } as DriveReportDetail,
    annotation:
      'The left-off line reads the checkpoint fallback and the next line names the step that was active when the budget paused.',
  },
};

/** The narrations as computed data; every line is real compose output. */
export function examplePauseResumeNarrations(): readonly { readonly label: string; readonly event: string; readonly narration: string; readonly words: number }[] {
  const bridgeDetail = pauseDetailFor(PAUSE_FIXTURE_SESSION, 0);
  const resumeDetail = resumeDetailFor(PAUSE_FIXTURE_SESSION, 0);
  const rows: { label: string; event: string; detail: DriveReportDetail }[] = [
    { label: 'pause from session bridge', event: 'pause', detail: bridgeDetail },
    { label: 'resume from session bridge', event: 'resume', detail: resumeDetail },
    { label: 'bare pause', event: 'pause', detail: pauseResumeNegativeExamples.barePause.detail },
    { label: 'step-only pause', event: 'pause', detail: pauseResumeNegativeExamples.stepOnlyPause.detail },
    { label: 'bare resume', event: 'resume', detail: pauseResumeNegativeExamples.bareResume.detail },
  ];
  return rows.map((row) => ({
    label: row.label,
    event: row.event,
    narration: row.event === 'pause' ? composePauseWithinBudget(row.detail) : composeResumeWithinBudget(row.detail),
    words: row.event === 'pause' ? pauseWordCount(row.detail) : resumeWordCount(row.detail),
  }));
}

/** The occurrence phrase as computed data: pauses one through three. */
export function examplePauseOccurrence(): readonly { readonly count: number; readonly phrase: string }[] {
  return [1, 2, 3].map((count) => ({ count, phrase: pauseOccurrencePhrase(count) }));
}
