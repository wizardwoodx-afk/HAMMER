/**
 * ----------------------------------------------------------------------------
 *
 * Reopens a crashed goal session as running, from the latest checkpoint, and
 * says out loud what came back and what will be redone.
 *
 */

import { DriveStatus, StallLevel } from '../types';
import type { DriveCheckpoint, DriveCriterion, DriveSession, DriveStep } from '../types';
import type { CheckpointStore } from './checkpoint-store';
import { createCheckpointStore } from './checkpoint-store';
import { nextOpenStep } from './checkpoint-build';
import { standardCheckpoints } from './checkpoint-policy';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** What this module is, in one phrase. */
export const crashRecoveryName: string = 'Crash Recovery';

/** Why the module exists, in one sentence. */
export const crashRecoveryPurpose: string =
  'A crash is an event, not a secret: the session reopens as running from its last checkpoint, and the first lines it says name the checkpoint, the progress, and the work that will be redone.';

/** Operating notes for hosts and reviewers. */
export const crashRecoveryNote: string =
  'The recovered session never invents progress. Committed steps stay done, live steps regress to pending with their receipts voided, and the stall ladder resets because the in-memory escalation context is gone.';

/** Longer notes, each one a claim a reviewer can check against the code. */
export const crashRecoveryNotes: readonly string[] = [
  'The store is the first source of truth; the session\'s own embedded checkpoint list is the fallback when no store exists.',
  'With neither source, recovery still works: the session reopens from its live plan and the lines say no checkpoint was on record.',
  'Steps done after the last checkpoint are treated as uncommitted; their receipts are voided and the loop re-earns them.',
  'The recovered session is running, never paused, never blocked; if a real blocker exists, the loop will find it and ask again.',
  'No wall clock is read; the downtime comes from the gap between lastActedAt and the at argument the host passes.',
  'Recovery narrates before it acts; the lines are the first output of the reopened session, ahead of any work.',
  'The same inputs always produce the same reopened session and the same lines; recovery is deterministic by contract.',
];

// ---------------------------------------------------------------------------
// Typed entry interfaces.
// ---------------------------------------------------------------------------

/** What crash recovery returns: the reopened session and the lines to say. */
export interface CrashRecovery {
  readonly session: DriveSession;
  readonly lines: readonly string[];
}

// ---------------------------------------------------------------------------
// Time gap phrasing.
// ---------------------------------------------------------------------------

/** A short gap phrase: "42s", "7m", "2h 10m", "3d 4h". Deterministic. */
export function crashGapPhrase(from: number, to: number): string {
  const ms = Math.max(0, to - from);
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3_600_000) return `${Math.max(1, Math.round(ms / 60_000))}m`;
  if (ms < 86_400_000) {
    const hours = Math.floor(ms / 3_600_000);
    const minutes = Math.round((ms % 3_600_000) / 60_000);
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  const days = Math.floor(ms / 86_400_000);
  const hours = Math.floor((ms % 86_400_000) / 3_600_000);
  return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
}

// ---------------------------------------------------------------------------
// Step reconciliation.
// ---------------------------------------------------------------------------

/**
 * Reconcile the plan against the committed step ids. Steps the checkpoint
 * commits stay done; everything else regresses to pending with tactics,
 * attempts, and receipts cleared, because receipts for uncommitted work are
 * claims, not facts.
 */
export function reconcileSteps(steps: readonly DriveStep[], committedIds: readonly string[]): readonly DriveStep[] {
  const committed = new Set(committedIds);
  const reconciled: DriveStep[] = steps.map((step) => {
    if (committed.has(step.id)) {
      return step.status === 'done' ? step : { ...step, status: 'done', attempts: Math.max(1, step.attempts) };
    }
    return { ...step, status: 'pending', tacticsTried: [], attempts: 0, receipt: '' };
  });
  const firstPending = reconciled.findIndex((step) => step.status === 'pending');
  if (firstPending < 0) return reconciled;
  return reconciled.map((step, index) => (index === firstPending ? { ...step, status: 'active' } : step));
}

/** Steps the live session had closed that the checkpoint does not commit. */
export function stepsToRedo(session: DriveSession, checkpoint: DriveCheckpoint): readonly string[] {
  const committed = new Set(checkpoint.stepIdsDone);
  return session.steps
    .filter((step) => step.status === 'done' && !committed.has(step.id))
    .map((step) => step.id);
}

// ---------------------------------------------------------------------------
// Session reconstruction.
// ---------------------------------------------------------------------------

/** True when the crash landed in the middle of a step rather than between steps. */
export function wasMidStep(session: DriveSession): boolean {
  if (session.activeStepId === null) return false;
  const active = session.steps.find((step) => step.id === session.activeStepId);
  return active !== undefined && active.status === 'active';
}

/**
 * Build the reopened session: running, stall reset, first open step active.
 * Committed work survives; everything else waits to be re-earned. Pure.
 */
export function recoveredSession(session: DriveSession, checkpoint: DriveCheckpoint, at: number): DriveSession {
  const steps = reconcileSteps(session.steps, checkpoint.stepIdsDone);
  const firstPending = steps.find((step) => step.status === 'pending');
  return {
    ...session,
    status: DriveStatus.Running,
    steps,
    activeStepId: firstPending !== undefined ? firstPending.id : null,
    stall: { level: StallLevel.None, attempts: 0, lastTactic: '' },
    lastActedAt: at,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

/** Reopen with no checkpoint anywhere: the live plan is the only truth left. */
function reopenedWithoutCheckpoint(session: DriveSession, at: number): DriveSession {
  const next = nextOpenStep(session);
  return {
    ...session,
    status: DriveStatus.Running,
    activeStepId: next !== undefined ? next.id : null,
    stall: { level: StallLevel.None, attempts: 0, lastTactic: '' },
    lastActedAt: at,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

// ---------------------------------------------------------------------------
// Lines — the crash-recovery moment shape.
// ---------------------------------------------------------------------------

/** The 1-based position of the checkpoint: store position first, embedded second. */
export function checkpointNumber(session: DriveSession, store: CheckpointStore, checkpoint: DriveCheckpoint): number {
  const inStore = store.list(session.id).findIndex((entry) => entry.checkpoint.id === checkpoint.id);
  if (inStore >= 0) return inStore + 1;
  const embedded = session.checkpoints.findIndex((cp) => cp.id === checkpoint.id);
  return embedded >= 0 ? embedded + 1 : 1;
}

/**
 * The recovery lines, in the moment shape the product reads on restart:
 * what stopped, what the checkpoint holds, what resumes, and what does not
 * come back. Pure.
 */
export function recoveryLines(input: {
  readonly session: DriveSession;
  readonly checkpoint: DriveCheckpoint;
  readonly checkpointNumber: number;
  readonly at: number;
}): readonly string[] {
  const { session, checkpoint, checkpointNumber: number, at } = input;
  const total = session.steps.length;
  const committed = checkpoint.stepIdsDone.length;
  const redo = stepsToRedo(session, checkpoint);

  const lines: string[] = [];
  lines.push(wasMidStep(session) ? 'The session stopped mid-step.' : 'The session stopped between steps.');
  lines.push(`Checkpoint ${number} has ${committed} of ${total} steps done.`);
  if (redo.length > 0) {
    lines.push(`${redo.length} step(s) closed after that checkpoint will be redone.`);
  }
  lines.push('Resuming from there.');

  const next = nextOpenStep({ ...session, steps: reconcileSteps(session.steps, checkpoint.stepIdsDone) });
  lines.push(next !== undefined ? `Next: ${next.title}.` : 'Next: the verify pass; every step is committed.');

  if (at > session.lastActedAt) {
    lines.push(`The session was down for ${crashGapPhrase(session.lastActedAt, at)}.`);
  }
  lines.push('Not restored: in-flight tool state and live check results; the stall counter starts at none.');
  return lines;
}

/** The honest lines for a crash with no checkpoint on record anywhere. */
function recoveryLinesWithoutCheckpoint(session: DriveSession, at: number): readonly string[] {
  const lines: string[] = [];
  lines.push(wasMidStep(session) ? 'The session stopped mid-step.' : 'The session stopped between steps.');
  lines.push('No checkpoint on record.');
  lines.push('The plan and criteria survived; nothing was committed, so nothing was restored.');
  const next = nextOpenStep(session);
  lines.push(next !== undefined ? `Resuming from the live step list; next: ${next.title}.` : 'Resuming from the live step list; every step reads as closed.');
  if (at > session.lastActedAt) {
    lines.push(`The session was down for ${crashGapPhrase(session.lastActedAt, at)}.`);
  }
  return lines;
}

// ---------------------------------------------------------------------------
// The entry point.
// ---------------------------------------------------------------------------

/**
 * Reopen a crashed session. Reads the latest checkpoint for the session from
 * the store, falls back to the session's embedded checkpoints, and reopens
 * as running either way. Pure; the host supplies `at`.
 */
export function recoverFromCrash(session: DriveSession, store: CheckpointStore, at: number): CrashRecovery {
  const entry = store.latest(session.id);
  const checkpoint: DriveCheckpoint | undefined = entry?.checkpoint ?? session.checkpoints[session.checkpoints.length - 1];

  if (checkpoint === undefined) {
    return {
      session: reopenedWithoutCheckpoint(session, at),
      lines: recoveryLinesWithoutCheckpoint(session, at),
    };
  }

  const number = checkpointNumber(session, store, checkpoint);
  return {
    session: recoveredSession(session, checkpoint, at),
    lines: recoveryLines({ session, checkpoint, checkpointNumber: number, at }),
  };
}

// ---------------------------------------------------------------------------
// Host lines.
// ---------------------------------------------------------------------------

/** The recovery contract as checkable lines. */
export function describeCrashRecovery(): readonly string[] {
  return [
    'source order: store latest, then the session\'s embedded checkpoints, then the live plan',
    'recovered status is always running; blockers re-emerge on their own and the loop asks again',
    'committed steps keep their receipts; regressed steps have theirs voided',
    'the stall ladder resets because escalation context lives in memory and memory is what crashed',
    'downtime is computed from lastActedAt against the host-supplied at; no clock is read here',
  ];
}

// ---------------------------------------------------------------------------
// Recovery audit — trusting the reopened session before the loop resumes.
// ---------------------------------------------------------------------------

/**
 * Lint the recovered session against the checkpoint it claims to come from.
 * One line per problem; an empty list means the reopen is safe to hand to
 * the loop. Catches host wiring mistakes, not just data drift.
 */
export function verifyRecoveredSession(recovered: DriveSession, checkpoint: DriveCheckpoint): readonly string[] {
  const problems: string[] = [];
  if (recovered.status !== DriveStatus.Running) {
    problems.push(`recovered status is "${recovered.status}"; recovery always reopens as running`);
  }
  if (recovered.stall.level !== StallLevel.None || recovered.stall.attempts !== 0) {
    problems.push('stall did not reset; the recovered session must start its ladder from none');
  }
  if (recovered.lastActedAt < recovered.openedAt) {
    problems.push('lastActedAt precedes openedAt; the host passed a bad at value');
  }
  const committed = new Set(checkpoint.stepIdsDone);
  const closedOutside = recovered.steps.filter((step) => step.status === 'done' && !committed.has(step.id));
  if (closedOutside.length > 0) {
    problems.push(`${closedOutside.length} step(s) closed outside the checkpoint: ${closedOutside.map((step) => step.id).join(', ')}`);
  }
  const active = recovered.steps.find((step) => step.id === recovered.activeStepId);
  if (recovered.activeStepId !== null && active === undefined) {
    problems.push(`activeStepId "${recovered.activeStepId}" names no step in the plan`);
  }
  if (recovered.activeStepId !== null && active !== undefined && active.status !== 'active') {
    problems.push(`activeStepId "${recovered.activeStepId}" points at a step whose status is "${active.status}"`);
  }
  return problems;
}

/** The receipts that recovery voids, as lines a person can read once and accept. */
export function voidedReceiptLines(session: DriveSession, checkpoint: DriveCheckpoint): readonly string[] {
  const redo = stepsToRedo(session, checkpoint);
  const redoSet = new Set(redo);
  return session.steps
    .filter((step) => redoSet.has(step.id) && step.receipt.trim().length > 0)
    .map((step) => `${step.id} ("${step.title}") claimed "${step.receipt}" — voided; the loop re-earns it`);
}

/** The full recovery brief: the moment lines plus the voided receipts, if any. */
export function recoveryBrief(recovery: CrashRecovery, checkpoint: DriveCheckpoint): readonly string[] {
  const voided = voidedReceiptLines(recovery.session, checkpoint);
  if (voided.length === 0) return recovery.lines;
  return [...recovery.lines, '', ...voided];
}

/** The moment-shape grammar as lines, for voice graders and reviews. */
export function recoveryLineShape(): readonly string[] {
  return [
    'line 1: "The session stopped mid-step." or "The session stopped between steps."',
    'line 2: "Checkpoint <n> has <d> of <t> steps done."',
    'line 3, only when work regressed: "<k> step(s) closed after that checkpoint will be redone."',
    'line 4: "Resuming from there."',
    'line 5: "Next: <step title>." or "Next: the verify pass; every step is committed."',
    'line 6, only when downtime is positive: "The session was down for <gap>."',
    'line 7: "Not restored: in-flight tool state and live check results; the stall counter starts at none."',
  ];
}

/** How stale the checkpoint was at crash time, as one phrase for hosts. */
export function checkpointAgeAt(checkpoint: DriveCheckpoint, at: number): string {
  return `checkpoint was ${crashGapPhrase(checkpoint.at, at)} old when the session stopped`;
}

// ---------------------------------------------------------------------------
// Worked examples — fixtures and annotations.
// ---------------------------------------------------------------------------

/** Fixed timestamp every example runs on; no clock is read anywhere here. */
export const CRASH_RECOVERY_EXAMPLE_NOW: number = 1_737_679_200_000;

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
): DriveStep {
  return {
    id,
    title,
    why,
    status,
    tacticsTried: [],
    attempts: 1,
    receipt,
  };
}

/**
 * A podcast-publishing session fixture: nine steps in the plan, six closed
 * at crash time, one mid-step. This matches the shape the product line
 * reads on restart: "Checkpoint 2 has 6 of 9 steps done."
 */
function fixturePodcastSession(): DriveSession {
  return {
    id: 'goal-podcast-episode-14',
    goal: 'Publish episode 14 with show notes and a clean feed',
    label: 'episode 14',
    status: 'running',
    scope: 'the episode project folder and the feed config; nothing publishes outside it',
    criteria: [
      fixtureCriterion('pc1', 'Feed validates with the new episode in place', true),
      fixtureCriterion('pc2', 'Show notes carry timestamps for every segment', false),
    ],
    steps: [
      fixtureStep('p1', 'Import the raw recording', 'The raw take is the source of truth.', 'done', 'Raw take imported; 48 minutes, normalized to -16 LUFS.'),
      fixtureStep('p2', 'Cut the dead air and the false starts', 'Listeners feel dead air before they name it.', 'done', 'Runtime trimmed to 41 minutes; cuts logged.'),
      fixtureStep('p3', 'Place the segment markers', 'Markers become timestamps later.', 'done', 'Six segment markers placed.'),
      fixtureStep('p4', 'Mix and normalize the episode', 'One loudness for the whole feed.', 'done', 'Episode normalized to feed loudness; peaks checked.'),
      fixtureStep('p5', 'Render the final file', 'The render is what ships.', 'done', 'Final render complete; file size 39 MB.'),
      fixtureStep('p6', 'Write the show notes with timestamps', 'Timestamps come from the markers.', 'done', 'Show notes drafted with six timestamps.'),
      fixtureStep('p7', 'Add the episode to the feed config', 'The feed is the distribution.', 'active'),
      fixtureStep('p8', 'Validate the feed XML', 'A broken feed is a silent outage.', 'pending'),
      fixtureStep('p9', 'Publish and spot-check the episode page', 'Publish is only done when the page plays.', 'pending'),
    ],
    activeStepId: 'p7',
    stall: { level: StallLevel.First, attempts: 1, lastTactic: 'retry-smaller' },
    checkpoints: [],
    openedAt: CRASH_RECOVERY_EXAMPLE_NOW,
    lastActedAt: CRASH_RECOVERY_EXAMPLE_NOW + 900_000,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

/**
 * Positive example: the store holds two checkpoints; the newest commits six
 * steps. The crash lands mid-step on the feed config with nothing closed
 * after the snapshot, so the reopen is a clean lift from the checkpoint.
 */
export const crashRecoveryExample = {
  session: fixturePodcastSession(),
  at: CRASH_RECOVERY_EXAMPLE_NOW + 1_200_000,
  annotation:
    'recoverFromCrash returns the session running with p7 active and the stall reset. The lines read: stopped mid-step; Checkpoint 2 has 6 of 9 steps done; resuming from there; the feed-edit next step; downtime; the not-restored line. Nothing closed after the snapshot, so no redo line appears.',
};

/**
 * Negative example: a crash with no store and no embedded checkpoints. The
 * session reopens from its live plan and the lines admit nothing was
 * committed, instead of pretending a checkpoint existed.
 */
export const crashRecoveryNoCheckpointExample = {
  session: fixturePodcastSession(),
  at: CRASH_RECOVERY_EXAMPLE_NOW + 1_200_000,
  annotation:
    'With an empty store, recoverFromCrash still reopens the session as running. The lines read: stopped mid-step; no checkpoint on record; nothing was committed; resuming from the live step list; downtime.',
};

/**
 * Closing edge: a crash after every step closed but before verification ran.
 * The recovered session has no active step; the lines point at the verify
 * pass instead of inventing a next step.
 */
export const crashRecoveryVerifyEdgeExample = {
  session: fixturePodcastSession(),
  at: CRASH_RECOVERY_EXAMPLE_NOW + 1_500_000,
  annotation:
    'Build a checkpoint after all nine steps close, crash, recover. The session reopens running with activeStepId null and the lines say "Next: the verify pass; every step is committed."',
};

/**
 * The walkthrough as computed data: a store holds the six-step snapshot for
 * the podcast fixture, and both crash variants below run through
 * recoverFromCrash for real, so the lines are output, not transcriptions.
 * Variant one stops mid-step with nothing closed after the snapshot.
 * Variant two stops between steps with the feed edit closed after it.
 */
export function exampleRecoveryWalkthrough(): readonly { readonly label: string; readonly lines: readonly string[] }[] {
  const session = fixturePodcastSession();
  const sixDone: DriveSession = {
    ...session,
    steps: session.steps.map((step) =>
      step.id === 'p7' ? { ...step, status: 'pending' as const, receipt: '' } : step,
    ),
    activeStepId: 'p8',
    stall: { level: StallLevel.None, attempts: 0, lastTactic: '' },
  };
  const checkpoint = standardCheckpoints.build(sixDone, CRASH_RECOVERY_EXAMPLE_NOW + 960_000, 'six steps closed; before the feed edit');
  const store = createCheckpointStore({ sessionId: session.id });
  store.add(checkpoint, session.id);

  const midStep = recoverFromCrash(session, store, CRASH_RECOVERY_EXAMPLE_NOW + 1_200_000);

  const between: DriveSession = {
    ...session,
    steps: session.steps.map((step) =>
      step.id === 'p7'
        ? { ...step, status: 'done' as const, receipt: 'Feed config updated; episode 14 listed with the draft notes.' }
        : step,
    ),
    activeStepId: 'p8',
    stall: { level: StallLevel.None, attempts: 0, lastTactic: '' },
  };
  const betweenSteps = recoverFromCrash(between, store, CRASH_RECOVERY_EXAMPLE_NOW + 1_200_000);

  return [
    { label: 'crash mid-step, nothing closed after the snapshot', lines: midStep.lines },
    { label: 'crash between steps, one step closed after the snapshot', lines: betweenSteps.lines },
  ];
}
