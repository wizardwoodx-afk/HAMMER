/**
 * ----------------------------------------------------------------------------
 *
 * The report shape for a closed step group: one receipt line, one next-step
 * line, forty words of budget. The loop narrates progress; this shape keeps
 * it from turning into an essay.
 *
 */

import type { DriveReportDetail, DriveReportShape, DriveSession, DriveStep } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** What this shape is, in one phrase. */
export const milestoneShapeName: string = 'Milestone Report Shape';

/** Why the shape exists, in one sentence. */
export const milestoneShapePurpose: string =
  'A milestone report proves a step closed and points at the next one, in two sentences a person can read without slowing down.';

/** Operating notes for hosts and reviewers. */
export const milestoneShapeNote: string =
  'The shape spends its budget on the receipt first and the next step second; when the detail omits one of them, the line says so plainly instead of padding.';

/** Longer notes, each one a claim a reviewer can check against the code. */
export const milestoneShapeNotes: readonly string[] = [
  'The receipt is quoted as the step produced it; the shape never paraphrases proof.',
  'The next-step line always appears, even when the detail carries no next; "choosing from the open steps" beats silence.',
  'When the detail carries no step number, the shape drops the Step prefix rather than guess one.',
  'Forty words is a ceiling, not a target; a three-word receipt stays three words.',
  'No exclamation marks: a milestone is a fact, and facts end in periods.',
  'A receipt that asserts without proof ("looks good", "should work") still narrates, but the voice lint flags it for the loop to re-verify.',
];

// ---------------------------------------------------------------------------
// Budget and wording constants.
// ---------------------------------------------------------------------------

/** Word ceiling for one milestone narration. */
export const MILESTONE_WORD_BUDGET: number = 40;

/** The sentence shapes with slots, exactly as the spec carries them. */
export const MILESTONE_LINE_SHAPES: readonly string[] = [
  'Step <n> done: <receipt>.',
  'Next: <next>.',
];

/**
 * Words that mark a receipt as a claim rather than proof. The narration
 * still runs; the lint reports the receipt so the loop re-verifies before
 * the next step starts.
 */
export const CLAIM_MARKERS: readonly string[] = [
  'looks good',
  'should work',
  'probably',
  'seems fine',
  'i think',
  'presumably',
  'in theory',
];

// ---------------------------------------------------------------------------
// Template mechanics.
// ---------------------------------------------------------------------------

/** Fill "<key>" slots in a line template with the given values. Pure. */
export function interpolateLine(template: string, slots: Readonly<Record<string, string>>): string {
  return template.replace(/<([a-z]+)>/g, (whole: string, key: string): string => {
    const value = slots[key];
    return value === undefined ? whole : value;
  });
}

/**
 * Strip trailing periods and whitespace so a quoted receipt and the sentence
 * around it never produce "..", ". .", or a missing period. The line
 * templates own the periods; clauses arrive bare.
 */
export function stripTrailingPeriod(text: string): string {
  return text.trim().replace(/[.\s]+$/, '');
}

// ---------------------------------------------------------------------------
// Wording helpers.
// ---------------------------------------------------------------------------

/** Count words the way a person does: whitespace-separated, no empties. */
export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter((word) => word.length > 0).length;
}

/**
 * Pull the step number out of the detail's step field. Accepts "3",
 * "Step 3", "step #3", and "Step 3 — title". Returns null when no number
 * leads the text; the shape will not invent one.
 */
export function stepNumberFrom(step: string | undefined): number | null {
  if (step === undefined) return null;
  const text = step.trim();
  const leading = /^(?:step\s*#?|#+)?(\d+)/i.exec(text);
  if (leading !== null) return Number(leading[1]);
  const afterWord = /(?:^|\s)step\s*#?(\d+)/i.exec(text);
  if (afterWord !== null) return Number(afterWord[1]);
  return null;
}

/** The receipt clause, quoted verbatim, or the honest fallback. No trailing period; the template owns it. */
export function receiptClause(detail: DriveReportDetail): string {
  const receipt = detail.receipt?.trim() ?? '';
  return receipt.length > 0 ? stripTrailingPeriod(receipt) : 'no receipt recorded';
}

/** The next-step clause, or the honest fallback that admits the loop decides. */
export function nextClause(detail: DriveReportDetail): string {
  const next = detail.next?.trim() ?? '';
  return next.length > 0 ? stripTrailingPeriod(next) : 'choosing from the open steps';
}

/** The slots the line templates need, computed once per detail. Pure. */
export function milestoneSlots(detail: DriveReportDetail): Readonly<Record<string, string>> {
  const number = stepNumberFrom(detail.step);
  return {
    n: number === null ? '' : String(number),
    receipt: receiptClause(detail),
    next: nextClause(detail),
  };
}

/** Build the milestone lines for one detail. Pure. */
export function milestoneLines(detail: DriveReportDetail): readonly string[] {
  const slots = milestoneSlots(detail);
  const number = stepNumberFrom(detail.step);
  const [first, second] = MILESTONE_LINE_SHAPES;
  const nextLine = interpolateLine(second ?? 'Next: <next>.', slots);
  if (number !== null) {
    return [interpolateLine(first ?? 'Step <n> done: <receipt>.', slots), nextLine];
  }
  if (detail.step !== undefined && /^step/i.test(detail.step.trim())) {
    return [`${detail.step.trim()}: ${slots['receipt'] ?? ''}.`, nextLine];
  }
  return [`Done: ${slots['receipt'] ?? ''}.`, nextLine];
}

// ---------------------------------------------------------------------------
// The shape.
// ---------------------------------------------------------------------------

/** The milestone report shape: receipt line, next line, forty words. */
export const milestoneShape: DriveReportShape = {
  id: 'report-milestone',
  name: 'Milestone Report',
  purpose: milestoneShapePurpose,
  events: ['milestone'],
  lines: MILESTONE_LINE_SHAPES,
  wordBudget: MILESTONE_WORD_BUDGET,
  note: milestoneShapeNote,
  compose: (detail: DriveReportDetail): string => milestoneLines(detail).join(' '),
};

// ---------------------------------------------------------------------------
// Budget checks and voice lint.
// ---------------------------------------------------------------------------

/** Word count of the narration this detail would produce. */
export function milestoneWordCount(detail: DriveReportDetail): number {
  return countWords(milestoneShape.compose(detail));
}

/** True when the narration would exceed the shape's budget. */
export function milestoneOverBudget(detail: DriveReportDetail): boolean {
  return milestoneWordCount(detail) > MILESTONE_WORD_BUDGET;
}

/** What the voice lint found in one composed narration. */
export interface NarrationVoiceReport {
  readonly words: number;
  readonly overBudget: boolean;
  readonly exclamationMarks: number;
  readonly claimMarkers: readonly string[];
}

/** Lint one narration against the shape's voice rules. Pure. */
export function milestoneVoiceLint(narration: string): NarrationVoiceReport {
  const exclamationMarks = (narration.match(/!/g) ?? []).length;
  const lower = narration.toLowerCase();
  return {
    words: countWords(narration),
    overBudget: countWords(narration) > MILESTONE_WORD_BUDGET,
    exclamationMarks,
    claimMarkers: CLAIM_MARKERS.filter((marker) => lower.includes(marker)),
  };
}

/**
 * Trim a receipt down to the words the budget can still carry. Keeps whole
 * words, cuts from the end, and appends nothing; a trimmed receipt reads as
 * an excerpt, which is exactly what it is.
 */
export function trimReceiptToWords(receipt: string, maxWords: number): string {
  const words = receipt.trim().split(/\s+/).filter((word) => word.length > 0);
  if (words.length <= maxWords) return words.join(' ');
  return words.slice(0, Math.max(0, maxWords)).join(' ');
}

/**
 * Compose under budget: when the raw narration overruns, trim the receipt
 * to fit and compose again. The next-step line is never sacrificed; the
 * receipt is the only part that shrinks.
 */
export function composeMilestoneWithinBudget(detail: DriveReportDetail): string {
  const narration = milestoneShape.compose(detail);
  if (!milestoneOverBudget(detail)) return narration;
  const receiptWords = countWords(receiptClause(detail));
  const overhead = milestoneWordCount(detail) - receiptWords;
  const roomForReceipt = Math.max(3, MILESTONE_WORD_BUDGET - overhead);
  const trimmed: DriveReportDetail = { ...detail, receipt: trimReceiptToWords(receiptClause(detail), roomForReceipt) };
  return milestoneShape.compose(trimmed);
}

/**
 * Collapse a multi-line receipt into the one line this shape narrates.
 * Newlines become "; " and the result is trimmed; inner content stays
 * exactly as the step wrote it.
 */
export function receiptOneLine(receipt: string): string {
  return receipt
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('; ');
}

/**
 * Build a milestone detail from a session and one closed step, with the
 * next open step after it supplying the next clause. A failed step ahead
 * counts as open work; the loop goes back to it before anything pending.
 * Index is zero-based; the narration reports one-based numbers because
 * people count from one.
 */
export function milestoneDetailFor(session: DriveSession, step: DriveStep, index: number): DriveReportDetail {
  const following = session.steps
    .slice(index + 1)
    .find((candidate) => candidate.status === 'pending' || candidate.status === 'active' || candidate.status === 'failed');
  return {
    event: 'milestone',
    goal: session.goal,
    step: String(index + 1),
    receipt: receiptOneLine(step.receipt),
    next: following !== undefined ? following.title : undefined,
  };
}

/**
 * Narrate a completed step group: one milestone line per detail, each one
 * held inside the shape's own budget. The group never merges receipts into
 * one sentence; separate steps earned separate receipts.
 */
export function milestoneGroupLines(details: readonly DriveReportDetail[]): readonly string[] {
  return details.map((detail) => composeMilestoneWithinBudget(detail));
}

/** The group narration as one block of text, for hosts that print one blob. */
export function milestoneGroupBlock(details: readonly DriveReportDetail[]): string {
  return milestoneGroupLines(details).join(' ');
}

// ---------------------------------------------------------------------------
// Host lines.
// ---------------------------------------------------------------------------

/** The shape contract as checkable lines. */
export function describeMilestoneShape(): readonly string[] {
  return [
    'events: milestone only',
    'budget: 40 words, receipt first, next step second',
    'step number comes from the detail; the shape never invents one',
    'missing receipt reads as "no receipt recorded"; missing next reads as "choosing from the open steps"',
    'overrun trims the receipt, never the next step',
    'compose is pure: same detail, same narration, every time',
  ];
}

// ---------------------------------------------------------------------------
// Worked examples — fixtures and annotations.
// ---------------------------------------------------------------------------

/** One goal string the examples share, so the narrations read as one session. */
export const MILESTONE_EXAMPLE_GOAL: string = 'Move the blog to the new host with zero lost posts';

/**
 * Positive example: number, receipt, and next all present. The narration
 * lands inside the budget with room to spare.
 */
export const milestoneExample = {
  detail: {
    event: 'milestone',
    goal: MILESTONE_EXAMPLE_GOAL,
    step: '3',
    receipt: 'Bundle built at 2.1 MB; smoke test passed on the staging URL.',
    next: 'Point DNS at the new host.',
  } as DriveReportDetail,
  annotation:
    'compose reads "Step 3 done: Bundle built at 2.1 MB; smoke test passed on the staging URL. Next: Point DNS at the new host." Every word carries a fact; nothing is padding.',
};

/**
 * Negative examples: the detail arrives missing pieces, or the receipt
 * misbehaves. Each fallback is a sentence the shape says on purpose.
 */
export const milestoneNegativeExamples = {
  missingReceipt: {
    detail: {
      event: 'milestone',
      goal: MILESTONE_EXAMPLE_GOAL,
      step: 'Step 4',
      next: 'Watch error rates for one hour.',
    } as DriveReportDetail,
    annotation:
      'The receipt line reads "Step 4 done: no receipt recorded." That line is a flag, not a filler; a milestone without proof should look wrong.',
  },
  missingNext: {
    detail: {
      event: 'milestone',
      goal: MILESTONE_EXAMPLE_GOAL,
      step: '2',
      receipt: 'Static bundle rebuilt; diff against the old bundle checked.',
    } as DriveReportDetail,
    annotation:
      'The next line reads "Next: choosing from the open steps." The loop keeps moving; the report admits the choice has not been made yet.',
  },
  unparseableStep: {
    detail: {
      event: 'milestone',
      goal: MILESTONE_EXAMPLE_GOAL,
      step: 'the DNS cutover',
      receipt: 'Records pointed at the new host; propagation watch started.',
    } as DriveReportDetail,
    annotation:
      'No number leads, so the shape drops the Step prefix and reads "Done: Records pointed at the new host; propagation watch started." Guessing a number would be lying with digits.',
  },
  claimyReceipt: {
    detail: {
      event: 'milestone',
      goal: MILESTONE_EXAMPLE_GOAL,
      step: '5',
      receipt: 'Cutover should work now.',
      next: 'Watch error rates for one hour.',
    } as DriveReportDetail,
    annotation:
      'The narration runs as written, and milestoneVoiceLint reports the "should work" claim marker. The shape narrates what the step said; the lint decides whether the loop trusts it.',
  },
  overrunReceipt: {
    detail: {
      event: 'milestone',
      goal: MILESTONE_EXAMPLE_GOAL,
      step: '1',
      receipt: 'Database exported; the dump holds 142 posts across 38 megabytes; the row counts matched on both tables; the checksum matched on the blob store; the export ran in four minutes.',
      next: 'Build the static bundle on the new host.',
    } as DriveReportDetail,
    annotation:
      'The raw narration passes the budget, so composeMilestoneWithinBudget trims the receipt to an excerpt and keeps the next-step line whole.',
  },
};

/** The narrations as computed data; every line is real compose output. */
export function exampleMilestoneNarrations(): readonly { readonly label: string; readonly narration: string; readonly words: number }[] {
  const rows: { label: string; detail: DriveReportDetail }[] = [
    { label: 'full detail', detail: milestoneExample.detail },
    { label: 'missing receipt', detail: milestoneNegativeExamples.missingReceipt.detail },
    { label: 'missing next', detail: milestoneNegativeExamples.missingNext.detail },
    { label: 'unparseable step', detail: milestoneNegativeExamples.unparseableStep.detail },
  ];
  return rows.map((row) => ({
    label: row.label,
    narration: milestoneShape.compose(row.detail),
    words: milestoneWordCount(row.detail),
  }));
}

/** The budget case as computed data: raw and trimmed narrations side by side. */
export function exampleMilestoneBudgetCase(): readonly { readonly label: string; readonly narration: string; readonly words: number }[] {
  const raw = milestoneShape.compose(milestoneNegativeExamples.overrunReceipt.detail);
  const trimmed = composeMilestoneWithinBudget(milestoneNegativeExamples.overrunReceipt.detail);
  return [
    { label: 'raw compose', narration: raw, words: countWords(raw) },
    { label: 'within budget', narration: trimmed, words: countWords(trimmed) },
  ];
}

/**
 * A small session fixture so the group example builds details from real
 * session state, the way the narration cadence will. Three steps closed,
 * one active; the fixture carries receipts a step actually could produce.
 */
const GROUP_FIXTURE_SESSION: DriveSession = {
  id: 'goal-photo-library',
  goal: 'Deduplicate the photo library and keep the originals',
  label: 'photo dedupe',
  status: 'running',
  scope: 'the photos folder on this machine only; nothing uploads',
  criteria: [],
  steps: [
    {
      id: 'ph1',
      title: 'Index the library',
      why: 'A dedupe without an index rewrites history.',
      status: 'done',
      tacticsTried: [],
      attempts: 1,
      receipt: 'Indexed 18,204 photos across 214 folders.',
    },
    {
      id: 'ph2',
      title: 'Hash every file',
      why: 'Bytes decide, not filenames.',
      status: 'done',
      tacticsTried: [],
      attempts: 1,
      receipt: 'Hashed all files; 611 duplicate groups found.',
    },
    {
      id: 'ph3',
      title: 'Move duplicates to the review folder',
      why: 'Nothing deletes without a look.',
      status: 'done',
      tacticsTried: [],
      attempts: 1,
      receipt: 'Moved 1,388 files to the review folder; originals untouched.',
    },
    {
      id: 'ph4',
      title: 'Review the largest groups',
      why: 'The biggest groups carry the most savings.',
      status: 'active',
      tacticsTried: [],
      attempts: 1,
      receipt: '',
    },
  ],
  activeStepId: 'ph4',
  stall: { level: 'none', attempts: 0, lastTactic: '' },
  checkpoints: [],
  openedAt: 1_737_679_200_000,
  lastActedAt: 1_737_679_260_000,
  closedAt: null,
  pendingQuestion: '',
  haltReason: '',
};

/** The group case as computed data: one narration per closed step. */
export function exampleMilestoneGroup(): readonly { readonly step: string; readonly narration: string; readonly words: number }[] {
  const closed = GROUP_FIXTURE_SESSION.steps
    .map((step, index) => ({ step, index }))
    .filter((row) => row.step.status === 'done');
  const details = closed.map((row) => milestoneDetailFor(GROUP_FIXTURE_SESSION, row.step, row.index));
  return milestoneGroupLines(details).map((narration, position) => ({
    step: closed[position]?.step.id ?? '',
    narration,
    words: countWords(narration),
  }));
}
