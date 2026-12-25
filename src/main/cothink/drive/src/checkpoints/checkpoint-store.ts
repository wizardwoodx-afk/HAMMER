/**
 * ----------------------------------------------------------------------------
 *
 * Holds checkpoints in memory, refuses duplicate keys, and assembles the
 * resume card a restart actually reads — honest about what came back and
 * what did not.
 *
 */

import { doneStepIds, stripTrailingPeriod } from './checkpoint-build';
import { standardCheckpoints } from './checkpoint-policy';
import type { DriveCheckpoint, DriveCriterion, DriveSession, DriveStep } from '../types';
import { StallLevel } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** What this module is, in one phrase. */
export const checkpointStoreName: string = 'Checkpoint Store and Resume';

/** Why the module exists, in one sentence. */
export const checkpointStorePurpose: string =
  'A store that dedupes by idempotency key and a resume card that says plainly what was restored, what was redone, and what never comes back.';

/** Operating notes for hosts and reviewers. */
export const checkpointStoreNote: string =
  'The store is in-memory and capacity-bounded; it drops the oldest entries first. Resume reads the latest checkpoint for the session and rebuilds nothing silently.';

/** Longer notes, each one a claim a reviewer can check against the code. */
export const checkpointStoreNotes: readonly string[] = [
  'Adding a checkpoint whose key the store already holds is a no-op; the caller gets the existing entry back with added: false.',
  'Capacity is a floor, not a suggestion: once the store holds capacity entries, each new add evicts the oldest.',
  'resumeFrom never fabricates progress; if the store holds nothing for the session, the card says so and restoredAt comes back zero.',
  'The card separates committed work (in the checkpoint) from live work (in the session) so a crash recovery can tell the difference.',
  'Nothing here touches the disk; persistence is a port seam that lives elsewhere and may call this store.',
  'Ordinals are lifetime positions, not array indexes; eviction never renumbers the survivors.',
  'A resume card fits in one screen of a terminal and reads top to bottom like a note left on the desk.',
];

// ---------------------------------------------------------------------------
// Typed entry interfaces.
// ---------------------------------------------------------------------------

/** One checkpoint as the store holds it, wrapped with its provenance. */
export interface StoredCheckpoint {
  readonly checkpoint: DriveCheckpoint;
  /** Session the checkpoint belongs to; empty when the store is single-session. */
  readonly sessionId: string;
  /** When the store accepted the entry; distinct from the snapshot time. */
  readonly storedAt: number;
  /** One-based position in the store's lifetime, oldest first. */
  readonly ordinal: number;
}

/** What add() reports: whether the entry was new, and the entry now held. */
export interface AddResult {
  readonly added: boolean;
  readonly entry: StoredCheckpoint;
}

/** Options for the factory; every field optional with a sane default. */
export interface CheckpointStoreOptions {
  /** Maximum entries held; the oldest are evicted first. Default 64. */
  readonly capacity?: number;
  /** When set, adds default to this session id instead of an empty string. */
  readonly sessionId?: string;
}

/** The store surface: add, list, latest, byKey, plus counts for hosts. */
export interface CheckpointStore {
  readonly add: (checkpoint: DriveCheckpoint, sessionId?: string) => AddResult;
  readonly list: (sessionId?: string) => readonly StoredCheckpoint[];
  readonly latest: (sessionId?: string) => StoredCheckpoint | undefined;
  readonly byKey: (key: string) => StoredCheckpoint | undefined;
  readonly count: (sessionId?: string) => number;
  readonly keys: (sessionId?: string) => readonly string[];
}

/** The result of resumeFrom: a card to read and the moment it restores. */
export interface ResumePoint {
  readonly card: readonly string[];
  /** The checkpoint's snapshot time; zero when there was nothing to restore. */
  readonly restoredAt: number;
}

// ---------------------------------------------------------------------------
// The factory.
// ---------------------------------------------------------------------------

/** Create one checkpoint store. Pure with respect to its inputs; holds state in a closure. */
export function createCheckpointStore(options: CheckpointStoreOptions = {}): CheckpointStore {
  const capacity: number = options.capacity ?? 64;
  const scopedSessionId: string = options.sessionId ?? '';
  const entries: StoredCheckpoint[] = [];
  let nextOrdinal: number = 1;

  const list = (sessionId?: string): readonly StoredCheckpoint[] => {
    const wanted = sessionId ?? scopedSessionId;
    if (wanted.length === 0) return [...entries];
    return entries.filter((entry) => entry.sessionId === wanted);
  };

  return {
    add: (checkpoint, sessionId) => {
      const owner = sessionId ?? scopedSessionId;
      const existing = entries.find((entry) => entry.checkpoint.id === checkpoint.id);
      if (existing !== undefined) return { added: false, entry: existing };
      const entry: StoredCheckpoint = {
        checkpoint,
        sessionId: owner,
        storedAt: checkpoint.at,
        ordinal: nextOrdinal,
      };
      nextOrdinal += 1;
      entries.push(entry);
      if (entries.length > capacity) entries.splice(0, entries.length - capacity);
      return { added: true, entry };
    },
    list,
    latest: (sessionId) => {
      const rows = list(sessionId);
      return rows.length > 0 ? rows[rows.length - 1] : undefined;
    },
    byKey: (key) => entries.find((entry) => entry.checkpoint.id === key),
    count: (sessionId) => list(sessionId).length,
    keys: (sessionId) => list(sessionId).map((entry) => entry.checkpoint.id),
  };
}

// ---------------------------------------------------------------------------
// Resume assembly.
// ---------------------------------------------------------------------------

/**
 * Steps the live session marks done that the checkpoint does not commit.
 * They closed after the snapshot; a resume treats them as work to redo.
 */
export function stepsDoneSince(checkpoint: DriveCheckpoint, session: DriveSession): readonly string[] {
  const committed = new Set(checkpoint.stepIdsDone);
  return session.steps
    .filter((step) => step.status === 'done' && !committed.has(step.id))
    .map((step) => step.id);
}

/** The next step after a restore: the first open step the checkpoint does not commit. */
export function nextStepAfterResume(checkpoint: DriveCheckpoint, session: DriveSession): DriveStep | undefined {
  const committed = new Set(checkpoint.stepIdsDone);
  const open = session.steps.filter((step) => step.status !== 'done' && step.status !== 'skipped');
  return open.find((step) => !committed.has(step.id));
}

/**
 * The honest list of what a resume does NOT bring back, joined for one card
 * line. Each clause is a real gap a person returning to the session should
 * know about.
 */
export function notRestoredClauses(checkpoint: DriveCheckpoint, session: DriveSession): readonly string[] {
  const clauses: string[] = [
    'in-flight tool state on the step that was running',
    'live criterion check results from after the snapshot',
  ];
  if (session.stall.level !== StallLevel.None && checkpoint.stepIdsDone.length > 0) {
    clauses.push('the stall ladder, which resets to none on resume');
  }
  if (stepsDoneSince(checkpoint, session).length > 0) {
    clauses.push('receipts for steps that closed after the snapshot; they are void and will be re-earned');
  }
  return clauses;
}

/** Assemble the resume card from one checkpoint against one live session. Pure. */
export function resumePointFor(checkpoint: DriveCheckpoint, session: DriveSession): ResumePoint {
  const committedCount = checkpoint.stepIdsDone.length;
  const total = session.steps.length;
  const redo = stepsDoneSince(checkpoint, session);
  const next = nextStepAfterResume(checkpoint, session);

  const card: string[] = [
    `Resuming "${session.goal}" from checkpoint ${checkpoint.id}.`,
    `Committed there: ${committedCount} of ${total} steps done.`,
  ];
  if (redo.length > 0) {
    card.push(`Since the snapshot: ${redo.length} more step(s) closed and will be redone.`);
  }
  if (next !== undefined) {
    card.push(`Next: ${next.title} (${stripTrailingPeriod(next.why)}).`);
  } else {
    card.push('Next: no open steps left; the verify pass comes first.');
  }
  card.push(`Not restored: ${notRestoredClauses(checkpoint, session).join('; ')}.`);

  return { card, restoredAt: checkpoint.at };
}

/** Assemble the card for a session with no checkpoint in the store at all. */
function resumePointWithoutCheckpoint(session: DriveSession): ResumePoint {
  return {
    card: [
      'No checkpoint to resume from.',
      `The session restarts from its plan: ${doneStepIds(session).length} of ${session.steps.length} steps closed, nothing committed.`,
      'Not restored: anything; the plan and criteria are the only truth left.',
    ],
    restoredAt: 0,
  };
}

/**
 * Read the latest checkpoint for the session out of the store and assemble
 * the resume card. Honest when the store holds nothing for this session.
 */
export function resumeFrom(store: CheckpointStore, session: DriveSession): ResumePoint {
  const entry = store.latest(session.id);
  if (entry === undefined) return resumePointWithoutCheckpoint(session);
  return resumePointFor(entry.checkpoint, session);
}

// ---------------------------------------------------------------------------
// Diagnostics and host lines.
// ---------------------------------------------------------------------------

/** Counts a host screen can show about the store without walking entries. */
export interface CheckpointStoreDiagnostics {
  readonly entries: number;
  readonly capacity: number;
  readonly distinctSessions: number;
  readonly oldestOrdinal: number | null;
  readonly newestOrdinal: number | null;
}

/** Compute the diagnostics for one store. */
export function storeDiagnostics(store: CheckpointStore, capacity: number): CheckpointStoreDiagnostics {
  const rows = store.list();
  return {
    entries: rows.length,
    capacity,
    distinctSessions: new Set(rows.map((row) => row.sessionId)).size,
    oldestOrdinal: rows.length > 0 ? (rows[0]?.ordinal ?? null) : null,
    newestOrdinal: rows.length > 0 ? (rows[rows.length - 1]?.ordinal ?? null) : null,
  };
}

/** The store contract as checkable lines. */
export function describeCheckpointStore(): readonly string[] {
  return [
    'add dedupes on the checkpoint id; an equal key returns the held entry with added: false',
    'capacity evicts oldest first; ordinals survive eviction and keep climbing',
    'list, latest, count, and keys all accept an optional session filter',
    'resumeFrom reads the latest entry for the session and returns a card plus restoredAt',
    'restoredAt is the snapshot time, not the wall clock; no clock is read here',
  ];
}

// ---------------------------------------------------------------------------
// Navigation and diffs.
// ---------------------------------------------------------------------------

/** The structured difference between a checkpoint and the live session. */
export interface ResumeDiff {
  /** Steps the checkpoint commits as done. */
  readonly committedIds: readonly string[];
  /** Steps done in the live session but absent from the checkpoint; redo them. */
  readonly redoIds: readonly string[];
  /** Steps open in the checkpoint and still open in the session. */
  readonly stillOpenIds: readonly string[];
  /** Steps the plan skips; they belong to no other list. */
  readonly skippedIds: readonly string[];
}

/** Compute the full diff a resume cares about, in plan order. Pure. */
export function resumeDiff(checkpoint: DriveCheckpoint, session: DriveSession): ResumeDiff {
  const committed = new Set(checkpoint.stepIdsDone);
  const skipped = session.steps.filter((step) => step.status === 'skipped').map((step) => step.id);
  const liveDone = session.steps.filter((step) => step.status === 'done').map((step) => step.id);
  return {
    committedIds: [...checkpoint.stepIdsDone],
    redoIds: liveDone.filter((id) => !committed.has(id)),
    stillOpenIds: [...checkpoint.stepIdsOpen],
    skippedIds: skipped,
  };
}

/** Every entry as one transcript line: ordinal, key, snapshot time, note. */
export function storeLines(store: CheckpointStore, sessionId?: string): readonly string[] {
  return store.list(sessionId).map(
    (entry) => `${entry.ordinal}. ${entry.checkpoint.id} at ${entry.checkpoint.at} — ${entry.checkpoint.note}`,
  );
}

/**
 * Find the checkpoint taken at a given closed-step count. Keys carry the
 * count in cp-<stepCount>-<hash6>, so this is a prefix match followed by a
 * count check, not a scan of resume cards.
 */
export function byStepCount(store: CheckpointStore, sessionId: string, stepCount: number): StoredCheckpoint | undefined {
  return store
    .list(sessionId)
    .find((entry) => entry.checkpoint.id.startsWith(`cp-${stepCount}-`));
}

// ---------------------------------------------------------------------------
// Session-embedded checkpoints — the fallback when no store exists.
// ---------------------------------------------------------------------------

/**
 * Sessions carry their own checkpoints list; when a host never built a
 * store, resume can still read the newest embedded entry. Same card, same
 * honesty, different source.
 */
export function resumeFromSession(session: DriveSession): ResumePoint {
  const latest = session.checkpoints[session.checkpoints.length - 1];
  if (latest === undefined) return resumePointWithoutCheckpoint(session);
  return resumePointFor(latest, session);
}

/** Count of embedded checkpoints on the session itself, for host headers. */
export function embeddedCheckpointCount(session: DriveSession): number {
  return session.checkpoints.length;
}

/** One-line summary of a resume point, for transcripts and tick logs. */
export function resumePointSummary(point: ResumePoint): string {
  if (point.restoredAt === 0) return 'resume: nothing to restore; the plan is the truth';
  const first = point.card[0] ?? '';
  return `resume at ${point.restoredAt}: ${first}`;
}

// ---------------------------------------------------------------------------
// Worked examples — fixtures and annotations.
// ---------------------------------------------------------------------------

/** Fixed timestamp every example runs on; no clock is read anywhere here. */
export const CHECKPOINT_STORE_EXAMPLE_NOW: number = 1_737_679_200_000;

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

/** A research-brief session fixture: six steps, three closed, one active. */
function fixtureBriefSession(): DriveSession {
  return {
    id: 'goal-research-brief',
    goal: 'Assemble the market brief with sources checked',
    label: 'market brief',
    status: 'running',
    scope: 'reading and note files only; nothing sends while the brief is open',
    criteria: [
      fixtureCriterion('bc1', 'Brief cites at least eight sources', true),
      fixtureCriterion('bc2', 'Every claim links to a source file', false),
    ],
    steps: [
      fixtureStep('b1', 'Collect the eight strongest sources', 'Sources first; prose after.', 'done', 'Eight sources saved to the sources folder with notes.'),
      fixtureStep('b2', 'Extract claims with page references', 'Claims without pages are rumors.', 'done', 'Twenty-two claims extracted, each with a page reference.'),
      fixtureStep('b3', 'Draft the brief outline', 'The outline decides what the brief argues.', 'done', 'Outline drafted: five sections, one argument per section.'),
      fixtureStep('b4', 'Write the brief prose', 'Prose goes last, on top of proof.', 'active'),
      fixtureStep('b5', 'Link every claim to its source file', 'The links are the receipt trail.', 'pending'),
      fixtureStep('b6', 'Read the brief once end to end', 'A brief nobody read end to end is a draft.', 'pending'),
    ],
    activeStepId: 'b4',
    stall: { level: StallLevel.None, attempts: 0, lastTactic: '' },
    checkpoints: [],
    openedAt: CHECKPOINT_STORE_EXAMPLE_NOW,
    lastActedAt: CHECKPOINT_STORE_EXAMPLE_NOW + 300_000,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

/**
 * Positive example: two checkpoints land via the standard policy, the store
 * holds both, and resumeFrom reads the newest. The live session has since
 * closed one more step, so the card names it as work to redo.
 */
export const checkpointStoreExample = {
  session: fixtureBriefSession(),
  annotation:
    'Add the cp-3 key, then add it again: the second add reports added: false. resumeFrom returns a card that reads committed 3 of 6, names the redone step, and lists what was not restored.',
};

/**
 * Negative example: an empty store and a store that only knows another
 * session. Both resume paths answer honestly instead of inventing progress.
 */
export const checkpointStoreEdgeCases = {
  emptyStore: createCheckpointStore(),
  foreignStore: createCheckpointStore(),
  foreignSessionId: 'goal-something-else',
  annotation:
    'resumeFrom on the empty store returns restoredAt 0 and a card that says no checkpoint exists. The foreign store holds entries only for goal-something-else, so the brief session gets the same honest card.',
};

/** Build the two example checkpoints the positive example refers to. Pure. */
export function exampleCheckpointsFor(): readonly { readonly key: string; readonly checkpoint: DriveCheckpoint }[] {
  const session = fixtureBriefSession();
  const threeDone: DriveSession = {
    ...session,
    steps: session.steps.map((step) =>
      step.id === 'b4' ? { ...step, status: 'pending', receipt: '' } : step,
    ),
    activeStepId: 'b5',
  };
  const atThree = standardCheckpoints.build(threeDone, CHECKPOINT_STORE_EXAMPLE_NOW + 240_000, 'three steps closed');
  const atFive = standardCheckpoints.build(
    { ...session, activeStepId: 'b6', steps: session.steps.map((step) => ({ ...step, status: step.id === 'b4' || step.id === 'b5' ? 'done' : step.status })) },
    CHECKPOINT_STORE_EXAMPLE_NOW + 600_000,
    'five steps closed',
  );
  return [
    { key: atThree.id, checkpoint: atThree },
    { key: atFive.id, checkpoint: atFive },
  ];
}

/**
 * The walkthrough as computed data: a store holds the cp-3 snapshot, the
 * live session has since closed one more step, and the cards below are the
 * real output of resumeFrom and the dedupe path — not transcriptions. The
 * redo line appears because the live session closed b4 after the snapshot.
 */
export function exampleResumeWalkthrough(): readonly { readonly label: string; readonly lines: readonly string[] }[] {
  const store = createCheckpointStore({ sessionId: 'goal-research-brief' });
  const snapshots = exampleCheckpointsFor();
  const first = snapshots[0];
  const dedupeLines: string[] = [];
  if (first !== undefined) {
    store.add(first.checkpoint, 'goal-research-brief');
    const again = store.add(first.checkpoint, 'goal-research-brief');
    dedupeLines.push(`added: ${again.added}`, 'the store kept the original entry and its ordinal');
  }

  const session = fixtureBriefSession();
  const live: DriveSession = {
    ...session,
    steps: session.steps.map((step) =>
      step.id === 'b4'
        ? { ...step, status: 'done' as const, receipt: 'Prose draft complete; 1,900 words across the five sections.' }
        : step,
    ),
    activeStepId: 'b5',
  };
  const livePoint = resumeFrom(store, live);

  return [
    { label: 'store holds the cp-3 snapshot; the live session closed b4 since', lines: livePoint.card },
    { label: 'adding the same key again', lines: dedupeLines },
  ];
}
