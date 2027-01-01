/**
 * ----------------------------------------------------------------------------
 *
 * Turns a live goal session into a checkpoint snapshot: which steps closed,
 * which are still open, and the three-to-five-line resume card a cold restart
 * needs before it picks the work back up.
 *
 */

import { stableHash } from '../foundation';
import { StallLevel } from '../types';
import type {
  DriveCheckpoint,
  DriveCriterion,
  DriveSession,
  DriveStep,
  StallLevelValue,
} from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** What this module is, in one phrase. */
export const checkpointBuildName: string = 'Checkpoint Snapshot Builder';

/** Why the module exists, in one sentence. */
export const checkpointBuildPurpose: string =
  'A checkpoint is the smallest honest snapshot of a goal session: which steps closed, which are still open, and the few lines a restart needs to continue without guessing.';

/** Operating notes for hosts and reviewers. */
export const checkpointBuildNote: string =
  'The builder stamps a neutral snapshot id; the checkpoint policy owns the idempotency key format and stamps its key over the neutral id at build time.';

/** Longer notes, each one a real claim a reviewer can check. */
export const checkpointBuildNotes: readonly string[] = [
  'A resume card carries three to five lines: goal, next step, criteria state, and then stall state and last receipt only when they have something to say.',
  'Open means pending, active, or failed; skipped steps are neither done nor open, so they appear in no id list.',
  'Everything here is pure: same session, same at, same note, same checkpoint, byte for byte.',
  'Receipts are copied as written; the builder never edits what a step produced.',
  'A checkpoint that cannot be explained in five lines is hiding something; trim the card, not the truth.',
];

// ---------------------------------------------------------------------------
// Card contract.
// ---------------------------------------------------------------------------

/** A resume card never carries fewer than three lines: goal, next, criteria. */
export const RESUME_CARD_MIN_LINES: number = 3;

/** A resume card never carries more than five lines; attention is the budget. */
export const RESUME_CARD_MAX_LINES: number = 5;

// ---------------------------------------------------------------------------
// Typed entry interfaces.
// ---------------------------------------------------------------------------

/** The five slots a resume card can fill, in assembly order. */
export interface ResumeCardParts {
  readonly goal: string;
  readonly next: string;
  readonly criteria: string;
  /** Present only when the session is actually stalled. */
  readonly stall: string | null;
  /** Present only when at least one step has closed with a receipt. */
  readonly receipt: string | null;
}

/** Counts a host can show beside a checkpoint without reading the card. */
export interface CheckpointBuildDiagnostics {
  readonly doneCount: number;
  readonly openCount: number;
  readonly skippedCount: number;
  readonly cardLines: number;
  readonly hasActiveStep: boolean;
  readonly stallLevel: StallLevelValue;
}

// ---------------------------------------------------------------------------
// Hashing.
// ---------------------------------------------------------------------------

/** Six base36 characters of FNV-1a; enough to disambiguate checkpoint keys. */
export function hash6(input: string): string {
  return (stableHash(input) >>> 0).toString(36).padStart(7, '0').slice(-6);
}

/** Strip trailing periods and whitespace so parenthetical clauses compose cleanly. */
export function stripTrailingPeriod(text: string): string {
  return text.trim().replace(/[.\s]+$/, '');
}

// ---------------------------------------------------------------------------
// Session reading helpers.
// ---------------------------------------------------------------------------

/** Ids of steps whose status is done, in plan order. */
export function doneStepIds(session: DriveSession): readonly string[] {
  return session.steps.filter((step) => step.status === 'done').map((step) => step.id);
}

/**
 * Ids of steps that still owe work: pending, active, or failed. A failed step
 * is open because the loop does not abandon quietly; it retries or asks.
 */
export function openStepIds(session: DriveSession): readonly string[] {
  return session.steps
    .filter((step) => step.status === 'pending' || step.status === 'active' || step.status === 'failed')
    .map((step) => step.id);
}

/** Ids of skipped steps; they count in the plan total but in no id list. */
export function skippedStepIds(session: DriveSession): readonly string[] {
  return session.steps.filter((step) => step.status === 'skipped').map((step) => step.id);
}

/** The step the loop would work next: the active one, else the first pending, else the first failed. */
export function nextOpenStep(session: DriveSession): DriveStep | undefined {
  const open = session.steps.filter(
    (step) => step.status === 'pending' || step.status === 'active' || step.status === 'failed',
  );
  return open.find((step) => step.status === 'active') ?? open.find((step) => step.status === 'pending') ?? open[0];
}

/** Number of acceptance criteria currently marked satisfied. */
export function satisfiedCriteriaCount(session: DriveSession): number {
  return session.criteria.filter((criterion) => criterion.satisfied).length;
}

/** One progress phrase hosts and narrations reuse: "3 of 9 steps done, 2 of 5 criteria verified." */
export function sessionProgressPhrase(session: DriveSession): string {
  const done = doneStepIds(session).length;
  const total = session.steps.length;
  const verified = satisfiedCriteriaCount(session);
  const criteriaTotal = session.criteria.length;
  return `${done} of ${total} steps done, ${verified} of ${criteriaTotal} criteria verified`;
}

// ---------------------------------------------------------------------------
// Resume card lines.
// ---------------------------------------------------------------------------

/** Line 1: the goal, verbatim. */
export function goalLine(session: DriveSession): string {
  return `Goal: ${session.goal}`;
}

/** Line 2: the step the loop works next, with its reason in parentheses. */
export function nextStepLine(session: DriveSession): string {
  const next = nextOpenStep(session);
  if (!next) return 'Next: no open steps left; move to verification and the final receipt.';
  return `Next: ${next.title} (${stripTrailingPeriod(next.why)})`;
}

/** Line 3: criteria state, honest about what is not yet verified. */
export function criteriaLine(session: DriveSession): string {
  const verified = satisfiedCriteriaCount(session);
  const total = session.criteria.length;
  return `Criteria: ${verified} of ${total} verified`;
}

/** Line 4, only when stalled: level, attempts, and the last tactic tried. */
export function stallLine(session: DriveSession): string {
  const stall = session.stall;
  if (stall.level === StallLevel.None) return 'Stall: none';
  const tactic = stall.lastTactic.length > 0 ? stall.lastTactic : 'no tactic recorded';
  return `Stall: ${stall.level} after ${stall.attempts} attempt(s); last tactic ${tactic}`;
}

/** Line 5, only when something has closed: the last receipt, trimmed to one line. */
export function lastReceiptLine(session: DriveSession): string {
  const doneSteps = session.steps.filter((step) => step.status === 'done');
  for (let i = doneSteps.length - 1; i >= 0; i--) {
    const receipt = doneSteps[i]?.receipt.trim() ?? '';
    if (receipt.length > 0) return `Last receipt: ${receipt}`;
  }
  return 'Last receipt: none yet; nothing has closed with proof';
}

// ---------------------------------------------------------------------------
// Card assembly.
// ---------------------------------------------------------------------------

/** Compute all five slots; the assembly rule decides which ones make the card. */
export function resumeCardParts(session: DriveSession): ResumeCardParts {
  return {
    goal: goalLine(session),
    next: nextStepLine(session),
    criteria: criteriaLine(session),
    stall: session.stall.level === StallLevel.None ? null : stallLine(session),
    receipt: doneStepIds(session).length > 0 ? lastReceiptLine(session) : null,
  };
}

/**
 * Assemble the three-to-five-line resume card. Goal, next step, and criteria
 * always appear; stall and last receipt earn their line only when present.
 */
export function resumeCardFor(session: DriveSession): readonly string[] {
  const parts = resumeCardParts(session);
  const card: string[] = [parts.goal, parts.next, parts.criteria];
  if (parts.stall !== null) card.push(parts.stall);
  if (parts.receipt !== null) card.push(parts.receipt);
  return card.slice(0, RESUME_CARD_MAX_LINES);
}

// ---------------------------------------------------------------------------
// Snapshot build.
// ---------------------------------------------------------------------------

/**
 * The builder's neutral snapshot id: chk-<stepCount>-<hash6>, deterministic in
 * session id, timestamp, and note. The policy key cp-<stepCount>-<hash6> is
 * stamped on top by the policy's build, which owns the key format.
 */
export function snapshotIdFor(session: DriveSession, at: number, note: string): string {
  const stepCount = doneStepIds(session).length;
  return `chk-${stepCount}-${hash6(`${session.id}|${at}|${note}`)}`;
}

/** Build one checkpoint snapshot from the session as it stands at `at`. */
export function buildCheckpoint(session: DriveSession, at: number, note: string): DriveCheckpoint {
  return {
    id: snapshotIdFor(session, at, note),
    at,
    note,
    resumeCard: resumeCardFor(session),
    stepIdsDone: doneStepIds(session),
    stepIdsOpen: openStepIds(session),
  };
}

// ---------------------------------------------------------------------------
// Diagnostics and host lines.
// ---------------------------------------------------------------------------

/** Counts beside the checkpoint, computed from the same snapshot inputs. */
export function checkpointDiagnostics(session: DriveSession): CheckpointBuildDiagnostics {
  return {
    doneCount: doneStepIds(session).length,
    openCount: openStepIds(session).length,
    skippedCount: skippedStepIds(session).length,
    cardLines: resumeCardFor(session).length,
    hasActiveStep: nextOpenStep(session)?.status === 'active',
    stallLevel: session.stall.level,
  };
}

/** One summary line for a stored checkpoint, used by stores and crash logs. */
export function checkpointSummaryLine(checkpoint: DriveCheckpoint, totalSteps: number): string {
  const done = checkpoint.stepIdsDone.length;
  return `Checkpoint ${checkpoint.id}: ${done} of ${totalSteps} steps done at ${checkpoint.at} (${checkpoint.note})`;
}

/** The build contract as checkable lines, for host screens and reviews. */
export function describeCheckpointBuild(): readonly string[] {
  return [
    `card lines: ${RESUME_CARD_MIN_LINES} to ${RESUME_CARD_MAX_LINES}, goal first, receipt last`,
    'open = pending + active + failed; skipped steps live in neither id list',
    'neutral id: chk-<stepCount>-<hash6> (policy stamps cp-<stepCount>-<hash6> over it)',
    'pure build: same session, at, and note always produce the same checkpoint',
  ];
}

// ---------------------------------------------------------------------------
// Consistency lint — trusting a checkpoint before resuming from it.
// ---------------------------------------------------------------------------

/** True when the step counts as committed work at this checkpoint. */
export function checkpointCoversStep(checkpoint: DriveCheckpoint, stepId: string): boolean {
  return checkpoint.stepIdsDone.includes(stepId);
}

/**
 * Steps the live session marks done that the checkpoint does not commit.
 * These are the steps a crash recovery will redo; they closed after the
 * snapshot was taken.
 */
export function stepsRegressedBy(checkpoint: DriveCheckpoint, session: DriveSession): readonly string[] {
  const committed = new Set(checkpoint.stepIdsDone);
  return session.steps
    .filter((step) => step.status === 'done' && !committed.has(step.id))
    .map((step) => step.id);
}

/**
 * Lint one checkpoint against the session it claims to snapshot. Returns one
 * line per problem found; an empty list means the checkpoint is safe to
 * resume from. Pure, and cheap enough to run before every restore.
 */
export function lintCheckpoint(checkpoint: DriveCheckpoint, session: DriveSession): readonly string[] {
  const problems: string[] = [];
  const knownIds = new Set(session.steps.map((step) => step.id));
  const doneIds = new Set(session.steps.filter((step) => step.status === 'done').map((step) => step.id));

  for (const id of checkpoint.stepIdsDone) {
    if (!knownIds.has(id)) problems.push(`stepIdsDone lists "${id}", which is not a step of this session`);
  }
  for (const id of checkpoint.stepIdsOpen) {
    if (!knownIds.has(id)) problems.push(`stepIdsOpen lists "${id}", which is not a step of this session`);
    if (doneIds.has(id)) problems.push(`stepIdsOpen lists "${id}", which the live session already marks done`);
  }
  for (const id of checkpoint.stepIdsDone) {
    if (checkpoint.stepIdsOpen.includes(id)) {
      problems.push(`"${id}" appears in both stepIdsDone and stepIdsOpen`);
    }
  }
  if (checkpoint.resumeCard.length < RESUME_CARD_MIN_LINES) {
    problems.push(`resume card carries ${checkpoint.resumeCard.length} lines; the contract floor is ${RESUME_CARD_MIN_LINES}`);
  }
  if (checkpoint.resumeCard.length > RESUME_CARD_MAX_LINES) {
    problems.push(`resume card carries ${checkpoint.resumeCard.length} lines; the contract ceiling is ${RESUME_CARD_MAX_LINES}`);
  }
  if (checkpoint.note.trim().length === 0) {
    problems.push('note is empty; a checkpoint without a why is a rumor');
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Worked examples — fixtures and annotations.
// ---------------------------------------------------------------------------

/** Fixed timestamp every example runs on; no clock is read anywhere here. */
export const CHECKPOINT_BUILD_EXAMPLE_NOW: number = 1_737_679_200_000;

/** One criterion fixture with a canned verifier; deterministic by construction. */
function fixtureCriterion(id: string, description: string, satisfied: boolean): DriveCriterion {
  const detail = satisfied ? 'checked in the fixture run; it passed' : 'not checked yet';
  return {
    id,
    kind: 'custom-check',
    description,
    params: {},
    critical: true,
    satisfied,
    lastDetail: detail,
    verify: () => ({ satisfied, detail }),
  };
}

/** One step fixture; receipt stays empty for work that has not closed. */
function fixtureStep(
  id: string,
  title: string,
  why: string,
  status: DriveStep['status'],
  receipt = '',
  attempts = 1,
): DriveStep {
  return {
    id,
    title,
    why,
    status,
    tacticsTried: status === 'failed' ? ['retry-smaller'] : [],
    attempts,
    receipt,
  };
}

/**
 * Assemble a session fixture from the parts above; every field of the
 * canonical DriveSession is present, so the examples compile against the
 * real contract rather than a slice of it.
 */
function fixtureSession(input: {
  readonly id: string;
  readonly goal: string;
  readonly label: string;
  readonly status: DriveSession['status'];
  readonly scope: string;
  readonly criteria: readonly DriveCriterion[];
  readonly steps: readonly DriveStep[];
  readonly activeStepId: string | null;
  readonly stall: DriveSession['stall'];
  readonly checkpoints: readonly DriveCheckpoint[];
}): DriveSession {
  return {
    ...input,
    openedAt: CHECKPOINT_BUILD_EXAMPLE_NOW,
    lastActedAt: CHECKPOINT_BUILD_EXAMPLE_NOW + 60_000,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

/**
 * Positive example: a mid-flight host-migration session. Two of four steps
 * are done, one is active, criteria stand at two of three, nothing stalled.
 * The card comes out at four lines; stall has nothing to say.
 */
export const checkpointBuildExample = {
  session: fixtureSession({
    id: 'goal-blog-migration',
    goal: 'Move the blog to the new host with zero lost posts',
    label: 'blog migration',
    status: 'running',
    scope: 'blog repo, DNS panel, and the new host account only',
    criteria: [
      fixtureCriterion('c1', 'All 142 posts reachable on the new host', true),
      fixtureCriterion('c2', 'Old host returns redirects for every post URL', false),
      fixtureCriterion('c3', 'Lighthouse performance score at 90 or above', false),
    ],
    steps: [
      fixtureStep('s1', 'Freeze writes and export the database', 'Nothing new lands mid-move.', 'done', 'Database exported; 142 posts, 38 MB dump verified by row count.'),
      fixtureStep('s2', 'Build the static bundle on the new host', 'The bundle is the artifact everything else points at.', 'done', 'Bundle built at 2.1 MB; smoke test passed on staging URL.'),
      fixtureStep('s3', 'Point DNS at the new host', 'Traffic follows the records.', 'active'),
      fixtureStep('s4', 'Watch error rates for one hour', 'Cutover is only real when it stays quiet.', 'pending'),
    ],
    activeStepId: 's3',
    stall: { level: StallLevel.None, attempts: 0, lastTactic: '' },
    checkpoints: [],
  }),
  at: CHECKPOINT_BUILD_EXAMPLE_NOW + 90_000,
  note: 'two steps closed; checkpointing before the DNS cutover',
  expectedCardLines: 4,
  annotation:
    'Run buildCheckpoint(session, at, note). The id is chk-2-<hash6>; the card reads goal, next step (DNS), criteria 1 of 3, and the bundle receipt. Stall is silent because its level is none.',
};

/**
 * Negative example: the fresh and the stalled ends of the range. A fresh
 * session trims to the three-line minimum; a stalled session earns all five.
 */
export const checkpointBuildEdgeCases = {
  freshSession: fixtureSession({
    id: 'goal-tax-folder',
    goal: 'Collect every tax document into one folder',
    label: 'tax folder',
    status: 'running',
    scope: 'local documents folder and the two bank web sites named in the plan',
    criteria: [fixtureCriterion('c1', 'Folder holds 11 documents named by month', false)],
    steps: [fixtureStep('s1', 'List the expected documents', 'A list beats a memory.', 'active')],
    activeStepId: 's1',
    stall: { level: StallLevel.None, attempts: 0, lastTactic: '' },
    checkpoints: [],
  }),
  stalledSession: fixtureSession({
    id: 'goal-inbox-zero',
    goal: 'Bring the inbox to zero and keep the replies sane',
    label: 'inbox zero',
    status: 'running',
    scope: 'the local mail store only; nothing sends without approval',
    criteria: [fixtureCriterion('c1', 'Inbox holds zero messages older than seven days', false)],
    steps: [
      fixtureStep('s1', 'Archive everything older than ninety days', 'The bulk leaves first.', 'done', '412 messages archived; folder sizes logged.'),
      fixtureStep('s2', 'Draft replies to the eight flagged threads', 'Flagged threads deserve words, not silence.', 'failed', '', 3),
    ],
    activeStepId: 's2',
    stall: { level: StallLevel.Escalating, attempts: 3, lastTactic: 'retry-smaller' },
    checkpoints: [],
  }),
  annotation:
    'Run resumeCardFor on each. The fresh session yields three lines (goal, next, criteria; no receipt, no stall). The stalled session yields five, including the escalating-stall line and the archive receipt.',
};

/**
 * Closing edge: a session whose last step just closed. No open steps remain,
 * so the next-step line points at verification instead of a step, and the
 * card stays at four lines. This is the checkpoint a crash on the verify
 * pass would resume from.
 */
export const checkpointBuildClosingCase = {
  session: fixtureSession({
    id: 'goal-backup-rotation',
    goal: 'Rotate the backup drives and verify the newest full backup',
    label: 'backup rotation',
    status: 'verifying',
    scope: 'the two backup drives named in the plan; nothing outside them',
    criteria: [
      fixtureCriterion('c1', 'Newest full backup restores without errors', true),
      fixtureCriterion('c2', 'Old drive wiped with a logged pass', true),
    ],
    steps: [
      fixtureStep('s1', 'Label and shelf the retiring drive', 'Drives without labels become mystery hardware.', 'done', 'Drive B-7 labeled, shelved in slot 4.'),
      fixtureStep('s2', 'Wipe the retiring drive and log the pass', 'A wipe without a log is a guess.', 'done', 'Single-pass wipe logged at 21:04; serial recorded.'),
    ],
    activeStepId: null,
    stall: { level: StallLevel.None, attempts: 0, lastTactic: '' },
    checkpoints: [],
  }),
  at: CHECKPOINT_BUILD_EXAMPLE_NOW + 240_000,
  note: 'all steps closed; checkpoint before the verify pass',
  expectedCardLines: 4,
  annotation:
    'Run buildCheckpoint(session, at, note). stepIdsOpen is empty and the card says "Next: no open steps left; move to verification and the final receipt." lintCheckpoint returns no problems against this session.',
};
