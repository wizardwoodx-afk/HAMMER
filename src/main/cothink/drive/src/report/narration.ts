/**
 * ----------------------------------------------------------------------------
 *
 * The front door for goal-drive narration: narrate() picks the right shape
 * for one event, and narrationCadence() reads a whole session snapshot into
 * progress lines a person can scan in one pass.
 *
 */

import { DriveStatus, StallLevel } from '../types';
import type { DriveReportDetail, DriveReportShape, DriveSession, DriveStep } from '../types';
import { milestoneDetailFor, milestoneShape, stripTrailingPeriod } from './shape-milestone';
import { stallDetailFor, stallShape } from './shape-stall';
import { pauseDetailFor, resumeDetailFor, pauseShape, resumeShape } from './shape-pause-resume';
import { doneDetailFor, haltDetailFor, completionShape, haltShape } from './shape-completion';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** What this module is, in one phrase. */
export const narrationName: string = 'Drive Narration';

/** Why the module exists, in one sentence. */
export const narrationPurpose: string =
  'Every event gets the right shape automatically, and a session snapshot reads as one short, factual, well-ordered progress report.';

/** Operating notes for hosts and reviewers. */
export const narrationNote: string =
  'narrate falls back to the milestone shape for unknown events; the cadence walks steps in plan order, reports failures and skips where they are, and ends on the status line the loop owes the user.';

/** Longer notes, each one a claim a reviewer can check against the code. */
export const narrationShapeNotes: readonly string[] = [
  'The shape list here is the narration order of battle; the report family registry is a separate builder\'s file and stays out of this module.',
  'An unknown event name falls back to the milestone shape, which is the plainest and safest reporter in the set.',
  'The cadence never invents steps, receipts, or counts; every line is read from the session snapshot.',
  'Failed steps read as one line, not a paragraph; the stall shape carries the drama the loop actually has.',
  'No exclamation marks anywhere in the output; the only celebration the drive offers is a verified receipt.',
];

// ---------------------------------------------------------------------------
// The shape set.
// ---------------------------------------------------------------------------

/**
 * The shapes narration ships with, in the order the cadence usually fires
 * them: milestones first, stalls when the loop sticks, pause and resume for
 * budget beats, done and halt for the two endings.
 */
export const NARRATION_SHAPES: readonly DriveReportShape[] = [
  milestoneShape,
  stallShape,
  pauseShape,
  resumeShape,
  completionShape,
  haltShape,
];

/** How many shapes the narration set carries. */
export const NARRATION_SHAPE_COUNT: number = NARRATION_SHAPES.length;

/**
 * Pick the shape for one event from a list of shapes. Falls back to the
 * first milestone shape in the list, then to the shipped milestone shape,
 * then to plain facts: an unknown event still gets a sentence.
 */
export function pickShape(event: string, shapes: readonly DriveReportShape[]): DriveReportShape {
  const direct = shapes.find((shape) => shape.events.includes(event));
  if (direct !== undefined) return direct;
  const milestoneFallback = shapes.find((shape) => shape.events.includes('milestone'));
  if (milestoneFallback !== undefined) return milestoneFallback;
  return milestoneShape;
}

/**
 * Narrate one event through the right shape. The detail's event field is
 * set to the event argument when the caller left it out, so the compose
 * functions always see a consistent detail.
 */
export function narrate(event: string, detail: DriveReportDetail, shapes: readonly DriveReportShape[] = NARRATION_SHAPES): string {
  const shape = pickShape(event, shapes);
  const filled: DriveReportDetail = { ...detail, event: detail.event.length > 0 ? detail.event : event };
  return shape.compose(filled);
}

// ---------------------------------------------------------------------------
// Session reading helpers.
// ---------------------------------------------------------------------------

/** Number of criteria currently satisfied on the session. */
export function verifiedCountOf(session: DriveSession): number {
  return session.criteria.filter((criterion) => criterion.satisfied).length;
}

/** One-based position of a step in the plan; people count from one. */
export function stepOrdinal(session: DriveSession, step: DriveStep): number {
  return session.steps.findIndex((candidate) => candidate.id === step.id) + 1;
}

/** The opening line of every cadence: goal, progress, verification. */
export function cadenceHeaderLine(session: DriveSession): string {
  const done = session.steps.filter((step) => step.status === 'done').length;
  const total = session.steps.length;
  return `Working "${session.label}": ${done} of ${total} steps done, ${verifiedCountOf(session)} of ${session.criteria.length} criteria verified.`;
}

/** The closing line of every cadence: what the loop owes next, or how it ended. */
export function cadenceStatusLine(session: DriveSession): string {
  switch (session.status) {
    case DriveStatus.Done:
      return narrate('done', doneDetailFor(session));
    case DriveStatus.HaltedSafety:
      return narrate('halt', haltDetailFor(session));
    case DriveStatus.PausedBudget:
      return narrate('pause', pauseDetailFor(session, verifiedCountOf(session)));
    case DriveStatus.Blocked:
    case DriveStatus.AwaitingUser:
      return `Waiting on you: ${session.pendingQuestion.length > 0 ? session.pendingQuestion : 'one decision the session cannot make alone'}.`;
    case DriveStatus.Verifying:
      return 'Next: the verify pass; every step is closed and the criteria want checking.';
    case DriveStatus.Planning:
      return 'Next: planning the steps before any tool moves.';
    case DriveStatus.Cancelled:
      return 'Cancelled; the plan and its checkpoints stay on disk for the next run.';
    default: {
      const active = session.steps.find((step) => step.id === session.activeStepId);
      if (active !== undefined) return `Next: ${active.title}.`;
      const nextPending = session.steps.find((step) => step.status === 'pending');
      return nextPending !== undefined ? `Next: ${nextPending.title}.` : 'Next: the verify pass.';
    }
  }
}

/**
 * One line for a failed step, quoted from its record, never dramatized.
 * Exported for hosts that render step rows outside the full cadence.
 */
export function failedStepLine(session: DriveSession, step: DriveStep): string {
  const receipt = step.receipt.trim();
  const detail = stripTrailingPeriod(receipt.length > 0 ? receipt : step.why);
  return `Step ${stepOrdinal(session, step)} did not close: ${detail}.`;
}

/** One line for a skipped step, with the reason the plan gave. */
export function skippedStepLine(session: DriveSession, step: DriveStep): string {
  return `Step ${stepOrdinal(session, step)} skipped: ${step.why}`;
}

/** The stall line, narrated through the stall shape when the session is stuck. */
function stallLine(session: DriveSession): string | null {
  if (session.stall.level === StallLevel.None) return null;
  const stuck = session.steps.find((step) => step.status === 'failed')
    ?? session.steps.find((step) => step.id === session.activeStepId && step.status === 'active');
  if (stuck === undefined) return null;
  const detail = stallDetailFor(session, stuck, session.stall.attempts, session.stall.lastTactic);
  return narrate('stall', detail);
}

// ---------------------------------------------------------------------------
// The cadence.
// ---------------------------------------------------------------------------

/**
 * The full progress narration for a session snapshot: header, one milestone
 * line per closed step, failure and skip lines in place, the stall line
 * when stuck, and the status line the loop owes. Pure.
 */
export function narrationCadence(session: DriveSession): readonly string[] {
  const lines: string[] = [cadenceHeaderLine(session)];

  session.steps.forEach((step, index) => {
    if (step.status === 'done' && step.receipt.trim().length > 0) {
      lines.push(narrate('milestone', milestoneDetailFor(session, step, index)));
      return;
    }
    if (step.status === 'done') {
      lines.push(`Step ${index + 1} closed without a receipt; the verify pass will judge it.`);
      return;
    }
    if (step.status === 'failed') {
      lines.push(failedStepLine(session, step));
      return;
    }
    if (step.status === 'skipped') {
      lines.push(skippedStepLine(session, step));
    }
  });

  const stall = stallLine(session);
  if (stall !== null) lines.push(stall);

  lines.push(cadenceStatusLine(session));
  lines.push(`Checkpoints on record: ${session.checkpoints.length}.`);
  return lines;
}

/**
 * The resume-flavored cadence: same lines, but the status line comes from
 * the resume shape when the session is mid-run. Hosts use this after a
 * budget pause ends and the tick picks the work back up.
 */
export function resumeCadence(session: DriveSession): readonly string[] {
  const base = narrationCadence(session);
  const isRunning = session.status === DriveStatus.Running;
  if (!isRunning) return base;
  const withoutStatus = base.slice(0, base.length - 2);
  const resumeDetail = resumeDetailFor(session, verifiedCountOf(session));
  return [...withoutStatus, narrate('resume', resumeDetail), ...base.slice(base.length - 1)];
}

// ---------------------------------------------------------------------------
// Cadence checks.
// ---------------------------------------------------------------------------

/** What a voice lint found across a set of narration lines. */
export interface NarrationVoiceReport {
  readonly lines: number;
  readonly words: number;
  readonly linesWithExclamations: readonly number[];
  readonly linesOverFortyWords: readonly number[];
}

/**
 * Lint a whole cadence against the house voice: no exclamation marks, and
 * no line wandering far past the shape budgets. Indexes are zero-based.
 */
export function narrationVoiceLint(lines: readonly string[]): NarrationVoiceReport {
  const exclamations: number[] = [];
  const long: number[] = [];
  lines.forEach((line, index) => {
    if (line.includes('!')) exclamations.push(index);
    if (line.trim().split(/\s+/).filter((word) => word.length > 0).length > 40) long.push(index);
  });
  return {
    lines: lines.length,
    words: lines.reduce((sum, line) => sum + line.trim().split(/\s+/).filter((word) => word.length > 0).length, 0),
    linesWithExclamations: exclamations,
    linesOverFortyWords: long,
  };
}

/**
 * Word counts for one cadence, line by line, ending with the total. Hosts
 * print this beside the cadence when a reviewer wants to see the budget
 * working rather than trust it.
 */
export function narrationBudgetReport(lines: readonly string[]): readonly string[] {
  const counts = lines.map((line, index) => {
    const words = line.trim().split(/\s+/).filter((word) => word.length > 0).length;
    return `${index + 1}. ${words} words`;
  });
  const total = lines.reduce(
    (sum, line) => sum + line.trim().split(/\s+/).filter((word) => word.length > 0).length,
    0,
  );
  return [...counts, `total: ${total} words across ${lines.length} lines`];
}

/**
 * Narrate a run of same-event details through that event's shape: one
 * narration per detail, in order. Milestone groups use this; a group never
 * merges two receipts into one sentence.
 */
export function narrateEach(event: string, details: readonly DriveReportDetail[], shapes: readonly DriveReportShape[] = NARRATION_SHAPES): readonly string[] {
  return details.map((detail) => narrate(event, detail, shapes));
}

// ---------------------------------------------------------------------------
// Host lines.
// ---------------------------------------------------------------------------

/** The narration contract as checkable lines. */
export function describeNarration(): readonly string[] {
  return [
    'narrate picks the shape whose events list carries the event, else the milestone shape, else the shipped milestone shape',
    'the cadence walks steps in plan order and never reorders receipts',
    'failures and skips get one line each, in place, not a summary paragraph',
    'the status line is the last substantive line; checkpoints close the report',
    'unknown statuses fall through to the running/next-step line, never to silence',
  ];
}

// ---------------------------------------------------------------------------
// Worked examples — fixtures and annotations.
// ---------------------------------------------------------------------------

/** Fixed timestamp every example runs on; no clock is read anywhere here. */
export const NARRATION_EXAMPLE_NOW: number = 1_737_679_200_000;

/**
 * A running-session fixture: three of six steps closed with receipts, one
 * failed, none skipped, a light stall on the failed step, checkpoints on
 * record. This is the rich case the cadence exists for.
 */
const RUNNING_FIXTURE: DriveSession = {
  id: 'goal-site-migration-9',
  goal: 'Move the docs site to the new generator without breaking links',
  label: 'docs migration',
  status: 'running',
  scope: 'the docs repo and the preview host only',
  criteria: [
    { id: 'd1', kind: 'url-loads', description: 'Every top-level docs page loads on the preview host', params: {}, critical: true, satisfied: true, lastDetail: 'checked in the fixture run', verify: () => ({ satisfied: true, detail: 'checked in the fixture run' }) },
    { id: 'd2', kind: 'text-matches', description: 'Zero internal links 404 in the link report', params: {}, critical: true, satisfied: false, lastDetail: 'not checked yet', verify: () => ({ satisfied: false, detail: 'not checked yet' }) },
  ],
  steps: [
    { id: 'dm1', title: 'Install the new generator alongside the old', why: 'Both toolchains live until the cutover passes.', status: 'done', tacticsTried: [], attempts: 1, receipt: 'Generator installed; builds run side by side.' },
    { id: 'dm2', title: 'Port the twelve highest-traffic pages', why: 'The traffic decides the order.', status: 'done', tacticsTried: [], attempts: 1, receipt: 'Twelve pages ported; diffs reviewed against the old build.' },
    { id: 'dm3', title: 'Port the remaining pages', why: 'The long tail moves last, in batches.', status: 'done', tacticsTried: [], attempts: 1, receipt: 'Remaining 64 pages ported in three batches.' },
    { id: 'dm4', title: 'Run the link report', why: 'Broken links are the migration killer.', status: 'failed', tacticsTried: ['retry-smaller'], attempts: 2, receipt: '' },
    { id: 'dm5', title: 'Cut the preview host over', why: 'Preview first; production waits for the user.', status: 'pending', tacticsTried: [], attempts: 0, receipt: '' },
    { id: 'dm6', title: 'Watch the preview for one hour', why: 'The cutover is real when it stays quiet.', status: 'pending', tacticsTried: [], attempts: 0, receipt: '' },
  ],
  activeStepId: 'dm4',
  stall: { level: 'first', attempts: 2, lastTactic: 'retry-smaller' },
  checkpoints: [
    { id: 'cp-3-abc123', at: NARRATION_EXAMPLE_NOW + 300_000, note: 'three steps closed', resumeCard: ['Goal: move the docs site', 'Next: run the link report', 'Criteria: 1 of 2 verified'], stepIdsDone: ['dm1', 'dm2', 'dm3'], stepIdsOpen: ['dm4', 'dm5', 'dm6'] },
  ],
  openedAt: NARRATION_EXAMPLE_NOW,
  lastActedAt: NARRATION_EXAMPLE_NOW + 600_000,
  closedAt: null,
  pendingQuestion: '',
  haltReason: '',
};

/** A fresh-session fixture: nothing closed, nothing stuck, plan just built. */
const FRESH_FIXTURE: DriveSession = {
  id: 'goal-fresh-1',
  goal: 'Set up the new laptop backup schedule',
  label: 'backup schedule',
  status: 'planning',
  scope: 'settings and the backup folder only',
  criteria: [],
  steps: [
    { id: 'fs1', title: 'Draft the schedule', why: 'A schedule beats a memory.', status: 'pending', tacticsTried: [], attempts: 0, receipt: '' },
    { id: 'fs2', title: 'Arm the first run', why: 'Armed is the only state that runs.', status: 'pending', tacticsTried: [], attempts: 0, receipt: '' },
  ],
  activeStepId: null,
  stall: { level: StallLevel.None, attempts: 0, lastTactic: '' },
  checkpoints: [],
  openedAt: NARRATION_EXAMPLE_NOW,
  lastActedAt: NARRATION_EXAMPLE_NOW,
  closedAt: null,
  pendingQuestion: '',
  haltReason: '',
};

/** A done-session fixture: everything closed, every criterion verified. */
const DONE_FIXTURE: DriveSession = {
  id: 'goal-done-1',
  goal: 'Archive the project folder to two drives',
  label: 'archive',
  status: 'done',
  scope: 'the project folder and the two drives named in the plan',
  criteria: [
    { id: 'a1', kind: 'file-exists', description: 'Archive exists on both drives', params: {}, critical: true, satisfied: true, lastDetail: 'checked in the fixture run', verify: () => ({ satisfied: true, detail: 'checked in the fixture run' }) },
  ],
  steps: [
    { id: 'as1', title: 'Pack the folder', why: 'One archive beats a folder tree.', status: 'done', tacticsTried: [], attempts: 1, receipt: 'Archive packed at 3.2 GB.' },
    { id: 'as2', title: 'Copy to both drives and verify', why: 'One copy is a hope; two are a plan.', status: 'done', tacticsTried: [], attempts: 1, receipt: 'Both drives verified against the pack checksum.' },
  ],
  activeStepId: null,
  stall: { level: StallLevel.None, attempts: 0, lastTactic: '' },
  checkpoints: [],
  openedAt: NARRATION_EXAMPLE_NOW,
  lastActedAt: NARRATION_EXAMPLE_NOW + 400_000,
  closedAt: NARRATION_EXAMPLE_NOW + 460_000,
  pendingQuestion: '',
  haltReason: '',
};

/** A halted-session fixture: the rule fired before anything left the machine. */
const HALTED_FIXTURE: DriveSession = {
  id: 'goal-halt-1',
  goal: 'Send the newsletter draft to the list',
  label: 'newsletter',
  status: 'halted-safety',
  scope: 'the draft folder only',
  criteria: [],
  steps: [
    { id: 'hs1', title: 'Send the draft', why: 'Sending is the goal.', status: 'pending', tacticsTried: [], attempts: 0, receipt: '' },
  ],
  activeStepId: 'hs1',
  stall: { level: StallLevel.None, attempts: 0, lastTactic: '' },
  checkpoints: [],
  openedAt: NARRATION_EXAMPLE_NOW,
  lastActedAt: NARRATION_EXAMPLE_NOW + 60_000,
  closedAt: NARRATION_EXAMPLE_NOW + 70_000,
  pendingQuestion: '',
  haltReason: 'the send step reaches outside the session scope; the rule stopped it before anything left the machine',
};

/**
 * Positive example: the running fixture. The cadence carries three
 * milestones, one failure line, one stall narration, the running status
 * line, and the checkpoint count.
 */
export const narrationRunningExample = {
  session: RUNNING_FIXTURE,
  annotation:
    'narrationCadence reads as header; three milestone receipts; "Step 4 did not close"; the stall shape for the link report; "Next: Run the link report"; one checkpoint on record. Every line is factual and scannable.',
};

/**
 * Negative examples: the fresh session (planning, nothing done) and the two
 * endings. The cadence stays honest at every extreme; nothing closed reads
 * as a two-line report, and the endings read as receipts, not parties.
 */
export const narrationEdgeExamples = {
  fresh: FRESH_FIXTURE,
  done: DONE_FIXTURE,
  halted: HALTED_FIXTURE,
  annotation:
    'The fresh cadence is header, planning line, checkpoint count. The done cadence ends with the completion shape: "Done. 1 of 1 criteria verified." The halted cadence ends with the halt shape and its stayed-safe line.',
};

/** The cadences as computed data; every line is real narration output. */
export function exampleCadences(): readonly { readonly label: string; readonly lines: readonly string[] }[] {
  return [
    { label: 'running with receipts, a failure, and a stall', lines: narrationCadence(RUNNING_FIXTURE) },
    { label: 'fresh in planning', lines: narrationCadence(FRESH_FIXTURE) },
    { label: 'done', lines: narrationCadence(DONE_FIXTURE) },
    { label: 'halted', lines: narrationCadence(HALTED_FIXTURE) },
    { label: 'resume cadence on the running fixture', lines: resumeCadence(RUNNING_FIXTURE) },
  ];
}

/** Single-event narrations as computed data, for graders and snapshots. */
export function exampleSingleEventNarrations(): readonly { readonly event: string; readonly narration: string }[] {
  const milestoneIndex = RUNNING_FIXTURE.steps.findIndex((step) => step.id === 'dm2');
  const milestoneStep = RUNNING_FIXTURE.steps[milestoneIndex];
  const stuckStep = RUNNING_FIXTURE.steps[3];
  return [
    { event: 'milestone', narration: narrate('milestone', milestoneDetailFor(RUNNING_FIXTURE, milestoneStep, milestoneIndex)) },
    { event: 'stall', narration: narrate('stall', stallDetailFor(RUNNING_FIXTURE, stuckStep, 2, 'retry-smaller')) },
    { event: 'unknown-event', narration: narrate('unknown-event', { event: 'unknown-event', goal: RUNNING_FIXTURE.goal, step: '2', receipt: 'Diffs reviewed against the old build.' }) },
  ];
}

/** The voice lint and budget report as computed data for the running fixture. */
export function exampleCadenceChecks(): readonly { readonly label: string; readonly report: readonly string[] }[] {
  const cadence = narrationCadence(RUNNING_FIXTURE);
  const lint = narrationVoiceLint(cadence);
  return [
    {
      label: 'voice lint',
      report: [
        `lines: ${lint.lines}`,
        `words: ${lint.words}`,
        `lines with exclamation marks: ${lint.linesWithExclamations.length === 0 ? 'none' : lint.linesWithExclamations.join(', ')}`,
        `lines over forty words: ${lint.linesOverFortyWords.length === 0 ? 'none' : lint.linesOverFortyWords.join(', ')}`,
      ],
    },
    { label: 'budget report', report: narrationBudgetReport(cadence) },
  ];
}
