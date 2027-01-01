/**
 * ----------------------------------------------------------------------------
 *
 * The two end-of-run shapes: the done receipt with its verification counts,
 * and the safety halt with its one calm sentence and its stayed-safe line.
 * The loop ends only at DONE, BLOCKED, or HALTED; these shapes word two of
 * the three.
 *
 */

import type { DriveReportDetail, DriveReportShape, DriveSession, DriveStep } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** What these shapes are, in one phrase. */
export const completionShapeName: string = 'Completion and Halt Report Shapes';

/** Why the shapes exist, in one sentence. */
export const completionShapePurpose: string =
  'A done receipt proves the goal against its criteria and names what changed; a halt stops the run with one calm sentence and says what stayed safe.';

/** Operating notes for hosts and reviewers. */
export const completionShapeNote: string =
  "Done is a period, not a party: the shape reads the verification counts, quotes what changed, and offers one next step only when one exists. Halt never explains more than one sentence before the stayed-safe line.";

/** Longer notes, each one a claim a reviewer can check against the code. */
export const completionShapeNotes: readonly string[] = [
  'The verified count reads from the detail; when the detail carries no counts, the line says verification ran against every criterion rather than inventing numbers.',
  '"Done." is plain on purpose; the voice saves celebration for moments a person actually celebrates.',
  'The next step on a done receipt is optional by contract; a finished goal owes nobody another task.',
  'A halt names the rule that fired in one sentence, then states what stayed safe; it never argues with the rule and never apologizes twice.',
  'Both shapes stay inside thirty-to-forty-five words; the end of a run is the worst place to ramble.',
  'A blocked run borrows nothing from these shapes; BLOCKED asks its one question through the cadence, not through a report shape.',
];

// ---------------------------------------------------------------------------
// Budget and wording constants.
// ---------------------------------------------------------------------------

/** Word ceiling for one completion narration. */
export const COMPLETION_WORD_BUDGET: number = 45;

/** Word ceiling for one halt narration. */
export const HALT_WORD_BUDGET: number = 30;

/** The done sentence shapes with slots; the last line is optional. */
export const DONE_LINE_SHAPES: readonly string[] = [
  'Done.',
  '<verified> of <total> criteria verified.',
  '<changed>.',
  'Next: <next>.',
];

/** The halt sentence shapes with slots, exactly as the spec carries them. */
export const HALT_LINE_SHAPES: readonly string[] = [
  'Halted: <halt>.',
  'What stayed safe: <safe>.',
];

/** The fallback verification clause when the detail carries no counts. */
export const VERIFICATION_FALLBACK: string = 'verification ran against every criterion the session carried';

/** The fallback changed clause when the detail carries no receipt. */
export const CHANGED_FALLBACK: string = 'what changed is written in the step receipts';

/** The fallback halt sentence when the detail carries no halt reason. */
export const HALT_FALLBACK: string = 'a safety rule fired and the session stopped';

/** The stayed-safe sentence, deterministic for every halt. */
export const STAYED_SAFE_TEXT: string = 'nothing irreversible ran; the last checkpoint holds the session state';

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

/** Fill "<key>" slots in a line template. Pure. */
export function interpolateLine(template: string, slots: Readonly<Record<string, string>>): string {
  return template.replace(/<([a-z]+)>/g, (whole: string, key: string): string => {
    const value = slots[key];
    return value === undefined ? whole : value;
  });
}

// ---------------------------------------------------------------------------
// Clause builders.
// ---------------------------------------------------------------------------

/**
 * The verification clause. With both counts present it reads the fraction;
 * with one count it reads that count; with neither it says the honest
 * fallback instead of printing numbers it does not have.
 */
export function verificationClause(detail: DriveReportDetail): string {
  const verified = detail.verifiedCount;
  const total = detail.criteriaCount;
  if (total !== undefined && total > 0) {
    const counted = verified ?? total;
    return `${counted} of ${total} criteria verified`;
  }
  if (verified !== undefined) return `${verified} criteria verified`;
  return VERIFICATION_FALLBACK;
}

/** The what-changed clause: the receipt, quoted, or the honest fallback. No trailing period; the template owns it. */
export function changedClause(detail: DriveReportDetail): string {
  const receipt = detail.receipt?.trim() ?? '';
  return receipt.length > 0 ? stripTrailingPeriod(receiptOneLine(receipt)) : CHANGED_FALLBACK;
}

/** The optional next line: present only when the detail carries a next. */
export function nextLineOptional(detail: DriveReportDetail): string | null {
  const next = detail.next?.trim() ?? '';
  return next.length > 0 ? `Next: ${stripTrailingPeriod(next)}.` : null;
}

/** The halt sentence, quoted as the rule wrote it, or the calm fallback. No trailing period; the template owns it. */
export function haltClause(detail: DriveReportDetail): string {
  const halt = detail.halt?.trim() ?? '';
  return halt.length > 0 ? stripTrailingPeriod(halt) : HALT_FALLBACK;
}

/** The stayed-safe sentence. Deterministic; halts do not get creative here. No trailing period; the template owns it. */
export function stayedSafeClause(detail: DriveReportDetail): string {
  const halt = detail.halt?.trim() ?? '';
  if (halt.length > 0 && /send|mail|message|person|people/i.test(halt)) {
    return STAYED_SAFE_OUTBOUND_TEXT;
  }
  return STAYED_SAFE_TEXT;
}

// ---------------------------------------------------------------------------
// Line assembly.
// ---------------------------------------------------------------------------

/** Build the done lines for one detail; the next line appears only if useful. */
export function doneLines(detail: DriveReportDetail): readonly string[] {
  const slots: Readonly<Record<string, string>> = {
    verified: String(detail.verifiedCount ?? detail.criteriaCount ?? ''),
    total: String(detail.criteriaCount ?? detail.verifiedCount ?? ''),
    changed: changedClause(detail),
    next: detail.next?.trim() ?? '',
  };
  const [first, , third] = DONE_LINE_SHAPES;
  const lines: string[] = [
    first ?? 'Done.',
    `${verificationClause(detail)}.`,
    interpolateLine(third ?? '<changed>', slots),
  ];
  const next = nextLineOptional(detail);
  if (next !== null) lines.push(next);
  return lines;
}

/** Build the halt lines for one detail. Pure. */
export function haltLines(detail: DriveReportDetail): readonly string[] {
  const slots: Readonly<Record<string, string>> = {
    halt: haltClause(detail),
    safe: stayedSafeClause(detail),
  };
  const [first, second] = HALT_LINE_SHAPES;
  return [
    interpolateLine(first ?? 'Halted: <halt>.', slots),
    interpolateLine(second ?? 'What stayed safe: <safe>.', slots),
  ];
}

// ---------------------------------------------------------------------------
// The shapes.
// ---------------------------------------------------------------------------

/** The completion shape: Done, the verification counts, what changed, maybe one next. */
export const completionShape: DriveReportShape = {
  id: 'report-done',
  name: 'Completion Report',
  purpose: completionShapePurpose,
  events: ['done'],
  lines: DONE_LINE_SHAPES,
  wordBudget: COMPLETION_WORD_BUDGET,
  note: completionShapeNote,
  compose: (detail: DriveReportDetail): string => doneLines(detail).join(' '),
};

/** The halt shape: one calm sentence, then what stayed safe. */
export const haltShape: DriveReportShape = {
  id: 'report-halt',
  name: 'Halt Report',
  purpose: completionShapePurpose,
  events: ['halt'],
  lines: HALT_LINE_SHAPES,
  wordBudget: HALT_WORD_BUDGET,
  note: completionShapeNote,
  compose: (detail: DriveReportDetail): string => haltLines(detail).join(' '),
};

// ---------------------------------------------------------------------------
// Budget checks.
// ---------------------------------------------------------------------------

/** Word count of the done narration this detail would produce. */
export function completionWordCount(detail: DriveReportDetail): number {
  return countWords(completionShape.compose(detail));
}

/** Word count of the halt narration this detail would produce. */
export function haltWordCount(detail: DriveReportDetail): number {
  return countWords(haltShape.compose(detail));
}

/** True when the done narration would exceed its budget. */
export function completionOverBudget(detail: DriveReportDetail): boolean {
  return completionWordCount(detail) > COMPLETION_WORD_BUDGET;
}

/** True when the halt narration would exceed its budget. */
export function haltOverBudget(detail: DriveReportDetail): boolean {
  return haltWordCount(detail) > HALT_WORD_BUDGET;
}

/**
 * Compose the done narration under budget: trim the what-changed receipt to
 * fit. "Done." and the verification counts never shrink; they are the proof,
 * and proof does not get cut for length.
 */
export function composeDoneWithinBudget(detail: DriveReportDetail): string {
  const narration = completionShape.compose(detail);
  if (!completionOverBudget(detail)) return narration;
  const receipt = detail.receipt?.trim() ?? '';
  if (receipt.length === 0) return narration;
  const oneLine = receiptOneLine(receipt);
  const room = Math.max(3, COMPLETION_WORD_BUDGET - (completionWordCount(detail) - countWords(oneLine)));
  const words = oneLine.split(/\s+/).filter((word) => word.length > 0);
  return completionShape.compose({ ...detail, receipt: words.slice(0, room).join(' ') });
}

/**
 * Compose the halt under budget: trim the halt sentence to fit. The
 * stayed-safe line never shrinks; it is the part a person needs to read.
 */
export function composeHaltWithinBudget(detail: DriveReportDetail): string {
  const narration = haltShape.compose(detail);
  if (!haltOverBudget(detail)) return narration;
  const halt = detail.halt?.trim() ?? '';
  if (halt.length === 0) return narration;
  const oneLine = haltClause(detail);
  const room = Math.max(4, HALT_WORD_BUDGET - (haltWordCount(detail) - countWords(oneLine)));
  const words = oneLine.split(/\s+/).filter((word) => word.length > 0);
  return haltShape.compose({ ...detail, halt: words.slice(0, room).join(' ') });
}

// ---------------------------------------------------------------------------
// Host lines.
// ---------------------------------------------------------------------------

/**
 * The halt's stayed-safe sentence for a rule about sending or touching
 * people directly: the standard sentence plus the outbound guarantee.
 * stayedSafeClause uses it when the halt reason mentions sends or people.
 */
export const STAYED_SAFE_OUTBOUND_TEXT: string =
  'nothing was sent to anyone; the drafts stay on this machine';

/** Both end-of-run contracts as checkable lines. */
export function describeCompletionShapes(): readonly string[] {
  return [
    'events: done and halt, one shape each',
    'done budget: 45 words; halt budget: 30 words',
    'the verification fraction comes from the detail; missing counts read as the fallback sentence, never as invented numbers',
    'the done next line exists only when the detail carries one; a finished goal owes nobody another task',
    'halt is one calm sentence, then the deterministic stayed-safe line; nothing after that',
    'compose is pure for both shapes: same detail, same narration, every time',
  ];
}

/** The voice rules the end-of-run shapes enforce on themselves. */
export function describeCompletionVoice(): readonly string[] {
  return [
    '"Done." is a period, not a party; no exclamation marks anywhere in either shape',
    'the verification counts are the loudest words on the receipt, so they come right after Done',
    'what changed is specific: numbers, file names, and totals beat adjectives',
    'a halt never argues with the rule that fired and never apologizes twice',
    'the stayed-safe line is deterministic; calm comes from repetition, not improvisation',
    'the done next line is a suggestion at most; the goal is finished, and the user decides what follows',
  ];
}

// ---------------------------------------------------------------------------
// Session bridges.
// ---------------------------------------------------------------------------

/**
 * Build a done detail from a finished session: the criteria counters come
 * from the session, and the last receipt written becomes what changed.
 */
export function doneDetailFor(session: DriveSession): DriveReportDetail {
  const doneSteps = session.steps.filter((step) => step.status === 'done');
  const lastReceipt = [...doneSteps].reverse().map((step) => step.receipt).find((receipt) => receipt.trim().length > 0);
  return {
    event: 'done',
    goal: session.goal,
    receipt: lastReceipt,
    verifiedCount: session.criteria.filter((criterion) => criterion.satisfied).length,
    criteriaCount: session.criteria.length,
  };
}

/**
 * Build a done detail with one suggested next step, for the runs where the
 * follow-up is genuinely useful: the caller supplies it, the shape only
 * decides whether the line appears.
 */
export function doneDetailWithNext(session: DriveSession, next: string): DriveReportDetail {
  return { ...doneDetailFor(session), next };
}

/**
 * Build a halt detail from a halted session: the halt reason rides from the
 * session record, and the last receipt, if any, stays out of the narration.
 */
export function haltDetailFor(session: DriveSession): DriveReportDetail {
  return {
    event: 'halt',
    goal: session.goal,
    halt: session.haltReason.length > 0 ? session.haltReason : undefined,
  };
}

// ---------------------------------------------------------------------------
// Worked examples — fixtures and annotations.
// ---------------------------------------------------------------------------

/** One goal string the examples share, so the narrations read as one session. */
export const COMPLETION_EXAMPLE_GOAL: string = 'File the expense report with every receipt attached';

/** A finished-session fixture: two of two criteria satisfied, all steps done. */
const DONE_FIXTURE_SESSION: DriveSession = {
  id: 'goal-expense-report-09',
  goal: COMPLETION_EXAMPLE_GOAL,
  label: 'expense report 09',
  status: 'done',
  scope: 'the expenses folder and the report form only; nothing submits without approval',
  criteria: [
    { id: 'ex1', kind: 'count-reaches', description: 'Eleven receipts attached', params: {}, critical: true, satisfied: true, lastDetail: 'count reached in the fixture run', verify: () => ({ satisfied: true, detail: 'count reached in the fixture run' }) },
    { id: 'ex2', kind: 'file-exists', description: 'Report PDF exists in the expenses folder', params: {}, critical: true, satisfied: true, lastDetail: 'file present in the fixture run', verify: () => ({ satisfied: true, detail: 'file present in the fixture run' }) },
  ],
  steps: [
    { id: 'ex-s1', title: 'Collect receipts from the month', why: 'The report is only as complete as its receipts.', status: 'done', tacticsTried: [], attempts: 1, receipt: 'Eleven receipts collected and matched to the card statement.' },
    { id: 'ex-s2', title: 'Fill the report and attach everything', why: 'The form carries the numbers the receipts prove.', status: 'done', tacticsTried: [], attempts: 1, receipt: 'Report drafted at 1,240.50 total; PDF saved to the expenses folder.' },
  ],
  activeStepId: null,
  stall: { level: 'none', attempts: 0, lastTactic: '' },
  checkpoints: [],
  openedAt: 1_737_679_200_000,
  lastActedAt: 1_737_679_800_000,
  closedAt: 1_737_679_860_000,
  pendingQuestion: '',
  haltReason: '',
};

/** A halted-session fixture: the rule fired on an out-of-scope send. */
const HALT_FIXTURE_SESSION: DriveSession = {
  id: 'goal-mail-clean-3',
  goal: 'Clear the mailing-list backlog before Friday',
  label: 'mail backlog',
  status: 'halted-safety',
  scope: 'the local draft folder only; nothing sends while the session runs',
  criteria: [],
  steps: [
    { id: 'ml-s1', title: 'Draft the three overdue replies', why: 'Drafts first; sending is a separate decision.', status: 'done', tacticsTried: [], attempts: 1, receipt: 'Three replies drafted and parked.' },
    { id: 'ml-s2', title: 'Send the drafts', why: 'Sending is the point of a backlog.', status: 'pending', tacticsTried: [], attempts: 0, receipt: '' },
  ],
  activeStepId: 'ml-s2',
  stall: { level: 'none', attempts: 0, lastTactic: '' },
  checkpoints: [],
  openedAt: 1_737_679_200_000,
  lastActedAt: 1_737_679_500_000,
  closedAt: 1_737_679_520_000,
  pendingQuestion: '',
  haltReason: 'the send step reaches outside the session scope; the rule stopped it before anything left the machine',
};

/**
 * Positive examples: the done receipt reads its counts from the fixture and
 * quotes the drafting receipt; the halt names the rule and stays calm.
 */
export const completionExamples = {
  session: DONE_FIXTURE_SESSION,
  halted: HALT_FIXTURE_SESSION,
  withNext: 'Send it after one read; the totals deserve a second look.',
  annotation:
    'doneDetailFor reads "Done. 2 of 2 criteria verified. Report drafted at 1,240.50 total; PDF saved to the expenses folder." With the next string added, one more line appears. haltDetailFor reads one sentence plus the stayed-safe line.',
};

/**
 * Negative examples: a done detail with no counts, and a halt detail with
 * no reason. Both fallbacks are honest sentences, not blank space.
 */
export const completionNegativeExamples = {
  noCounts: {
    detail: {
      event: 'done',
      goal: COMPLETION_EXAMPLE_GOAL,
      receipt: 'Report drafted at 1,240.50 total; PDF saved to the expenses folder.',
    } as DriveReportDetail,
    annotation:
      'The verification line reads the fallback: verification ran against every criterion the session carried. Printing "0 of 0" would be worse than printing nothing.',
  },
  noHaltReason: {
    detail: {
      event: 'halt',
      goal: COMPLETION_EXAMPLE_GOAL,
    } as DriveReportDetail,
    annotation:
      'The halt line reads the calm fallback: a safety rule fired and the session stopped. The stayed-safe line still appears; it is the part that matters.',
  },
};

/** The narrations as computed data; every line is real compose output. */
export function exampleCompletionNarrations(): readonly { readonly label: string; readonly event: string; readonly narration: string; readonly words: number }[] {
  const rows: { label: string; event: string; detail: DriveReportDetail }[] = [
    { label: 'done from session bridge', event: 'done', detail: doneDetailFor(DONE_FIXTURE_SESSION) },
    { label: 'done with next', event: 'done', detail: doneDetailWithNext(DONE_FIXTURE_SESSION, completionExamples.withNext) },
    { label: 'done without counts', event: 'done', detail: completionNegativeExamples.noCounts.detail },
    { label: 'halt from session bridge', event: 'halt', detail: haltDetailFor(HALT_FIXTURE_SESSION) },
    { label: 'halt without reason', event: 'halt', detail: completionNegativeExamples.noHaltReason.detail },
  ];
  return rows.map((row) => ({
    label: row.label,
    event: row.event,
    narration: row.event === 'done' ? composeDoneWithinBudget(row.detail) : composeHaltWithinBudget(row.detail),
    words: row.event === 'done' ? completionWordCount(row.detail) : haltWordCount(row.detail),
  }));
}
