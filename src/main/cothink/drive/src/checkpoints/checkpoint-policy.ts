/**
 * ----------------------------------------------------------------------------
 *
 * The default checkpoint rhythm for goal sessions: every three closed steps,
 * always before a risky step, with idempotency keys so the store can refuse
 * duplicates instead of hoarding them.
 *
 */

import { buildCheckpoint, doneStepIds, hash6, nextOpenStep } from './checkpoint-build';
import type {
  DriveCheckpoint,
  DriveCheckpointPolicy,
  DriveCriterion,
  DriveSession,
  DriveStep,
} from '../types';
import { StallLevel } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** What this policy is, in one phrase. */
export const standardCheckpointsName: string = 'Standard Checkpoints';

/** Why this operating point exists, in one sentence. */
export const standardCheckpointsPurpose: string =
  'Long jobs must survive their own crashes, so the session commits progress on a fixed rhythm and always before a step that could do damage.';

/** Operating notes for hosts and reviewers. */
export const standardCheckpointsNote: string =
  'Every third closed step earns a checkpoint; a risky next step earns one immediately; keys are idempotent, so rebuilding the same snapshot twice is a no-op in the store.';

/** Longer notes, each one a claim a reviewer can check against the code. */
export const checkpointPolicyNotes: readonly string[] = [
  'The key format cp-<stepCount>-<hash6> hashes session id, goal, and step count only; it never reads the wall clock, so the same progress always yields the same key.',
  'The policy owns the key format and stamps it over the builder\'s neutral chk- id; the builder stays generic and the policy stays swappable.',
  'beforeRisky fires only on the step the loop would work next, not on distant steps; a risk three steps out gets its checkpoint three steps from now.',
  'A risky step that also lands on the 3-step rhythm reports the scheduled reason first; one checkpoint covers both.',
  'Zero closed steps means nothing to commit, so the rhythm never fires on an empty session.',
];

// ---------------------------------------------------------------------------
// Tunings the spec reads from; keeps build honest without self-reference.
// ---------------------------------------------------------------------------

/** Closed steps between scheduled checkpoints. */
const STANDARD_EVERY_STEPS: number = 3;

/** Whether a risky next step triggers an immediate checkpoint. */
const STANDARD_BEFORE_RISKY: boolean = true;

/** Whether checkpoints carry idempotency keys. */
const STANDARD_IDEMPOTENCY_KEYS: boolean = true;

// ---------------------------------------------------------------------------
// Risk markers — the catalog beforeRisky reads.
// ---------------------------------------------------------------------------

/** One marker: a substring that signals the next step deserves a checkpoint. */
export interface RiskyMarker {
  readonly marker: string;
  /** What kind of risk the marker flags, in a few words. */
  readonly meaning: string;
}

/**
 * Markers are matched as plain substrings over "title + why", lowercased.
 * The list is calibrated so each entry is specific enough that ordinary
 * step wording does not trip it by accident; when in doubt, checkpoint.
 */
export const RISKY_MARKERS: readonly RiskyMarker[] = [
  { marker: 'delete', meaning: 'removes data that may not come back' },
  { marker: 'remove', meaning: 'removes data or configuration' },
  { marker: 'purge', meaning: 'bulk removal, usually without an undo' },
  { marker: 'drop', meaning: 'database or table removal' },
  { marker: 'wipe', meaning: 'erases a drive, folder, or device' },
  { marker: 'overwrite', meaning: 'replaces existing content in place' },
  { marker: 'revoke', meaning: 'invalidates credentials or grants' },
  { marker: 'rotate keys', meaning: 'credential rotation that can lock out access' },
  { marker: 'migrate', meaning: 'moves data or schema; rollback is work' },
  { marker: 'cutover', meaning: 'switches traffic or the system of record' },
  { marker: 'dns', meaning: 'touches routing; mistakes propagate for hours' },
  { marker: 'deploy', meaning: 'pushes a build somewhere real' },
  { marker: 'publish', meaning: 'makes content public' },
  { marker: 'production', meaning: 'acts on the live system, not staging' },
  { marker: 'send', meaning: 'sends mail or messages to people' },
  { marker: 'email', meaning: 'sends mail to people' },
  { marker: 'unsubscribe', meaning: 'changes a person\'s subscriptions' },
  { marker: 'charge', meaning: 'moves money' },
  { marker: 'payment', meaning: 'moves money' },
  { marker: 'sudo', meaning: 'runs with superuser rights' },
  { marker: 'admin', meaning: 'acts through an administrative surface' },
  { marker: 'force', meaning: 'bypasses a guard the system normally applies' },
  { marker: 'reset', meaning: 'returns state to a blank or default' },
  { marker: 'format', meaning: 'erases storage' },
  { marker: 'uninstall', meaning: 'removes installed software' },
  { marker: 'disable', meaning: 'turns off a protection or a service' },
];

/** True when the step's title or why trips any marker in the catalog. */
export function isRiskyStep(step: DriveStep): boolean {
  const text = `${step.title} ${step.why}`.toLowerCase();
  return RISKY_MARKERS.some((entry) => text.includes(entry.marker));
}

/** Markers the step trips, in catalog order; empty when the step is routine. */
export function riskMarkersFor(step: DriveStep): readonly RiskyMarker[] {
  const text = `${step.title} ${step.why}`.toLowerCase();
  return RISKY_MARKERS.filter((entry) => text.includes(entry.marker));
}

// ---------------------------------------------------------------------------
// Idempotency keys.
// ---------------------------------------------------------------------------

/**
 * The policy's idempotency key for a session snapshot:
 * cp-<stepCount>-<hash6>, where the hash covers session id, goal, and step
 * count. Same session at the same progress always rebuilds the same key;
 * the wall clock never enters it.
 */
export function checkpointKeyFor(session: DriveSession): string {
  const stepCount = doneStepIds(session).length;
  return `cp-${stepCount}-${hash6(`${session.id}|${session.goal}|${stepCount}`)}`;
}

/** True when two checkpoint ids refer to the same logical snapshot. */
export function sameCheckpointKey(left: string, right: string): boolean {
  return left === right;
}

// ---------------------------------------------------------------------------
// Due logic.
// ---------------------------------------------------------------------------

/** Why a checkpoint is due, or that it is not. */
export interface CheckpointDue {
  readonly due: boolean;
  readonly reason: 'scheduled' | 'before-risky' | 'none';
  /** One human line a host can show; empty when nothing is due. */
  readonly detail: string;
}

/** Decide whether the session owes a checkpoint right now. Pure. */
export function shouldCheckpoint(
  session: DriveSession,
  policy: Pick<DriveCheckpointPolicy, 'everySteps' | 'beforeRisky'> = {
    everySteps: STANDARD_EVERY_STEPS,
    beforeRisky: STANDARD_BEFORE_RISKY,
  },
): CheckpointDue {
  const done = doneStepIds(session).length;
  const scheduledDue = done > 0 && done % policy.everySteps === 0;
  if (scheduledDue) {
    return {
      due: true,
      reason: 'scheduled',
      detail: `${done} steps closed, which lands on the every-${policy.everySteps} rhythm`,
    };
  }
  const active = nextOpenStep(session);
  if (policy.beforeRisky && active !== undefined && isRiskyStep(active)) {
    const markers = riskMarkersFor(active).map((entry) => entry.marker).join(', ');
    return {
      due: true,
      reason: 'before-risky',
      detail: `next step "${active.title}" trips the marker(s): ${markers}`,
    };
  }
  return { due: false, reason: 'none', detail: '' };
}

/** Closed steps remaining before the next scheduled checkpoint; 0 when due now. */
export function stepsUntilNextCheckpoint(
  session: DriveSession,
  everySteps: number = STANDARD_EVERY_STEPS,
): number {
  const done = doneStepIds(session).length;
  if (done === 0) return everySteps;
  return everySteps - (done % everySteps);
}

/** The due decision as one human line, always written, even when nothing is due. */
export function explainDue(session: DriveSession): string {
  const due = shouldCheckpoint(session);
  if (due.due) return `Checkpoint due (${due.reason}): ${due.detail}.`;
  return `No checkpoint due; ${stepsUntilNextCheckpoint(session)} more closed step(s) until the rhythm fires.`;
}

/**
 * Walk the whole plan and list every risky step with the markers it trips.
 * A pre-flight brief uses this to show the user where the checkpoints will
 * land before the loop starts moving.
 */
export function riskAudit(session: DriveSession): readonly { readonly stepId: string; readonly title: string; readonly markers: readonly string[] }[] {
  return session.steps
    .map((step) => ({
      stepId: step.id,
      title: step.title,
      markers: riskMarkersFor(step).map((entry) => entry.marker),
    }))
    .filter((row) => row.markers.length > 0);
}

/** The risky steps ahead of the session, in plan order, as brief lines. */
export function beforeRiskyQueue(session: DriveSession): readonly string[] {
  return riskAudit(session).map(
    (row) => `${row.stepId}: "${row.title}" trips ${row.markers.join(', ')}`,
  );
}

/**
 * Preview what the policy's build will stamp: the builder's neutral id and
 * the key that will replace it. Hosts show this before writing a checkpoint.
 */
export function checkpointKeyPreview(session: DriveSession, at: number, note: string): { readonly neutralId: string; readonly key: string } {
  const neutral = buildCheckpoint(session, at, note);
  return { neutralId: neutral.id, key: checkpointKeyFor(session) };
}

/** The marker catalog as review lines; each marker with the risk it flags. */
export function describeRiskyMarkers(): readonly string[] {
  return RISKY_MARKERS.map((entry) => `${entry.marker} — ${entry.meaning}`);
}

// ---------------------------------------------------------------------------
// Projection — the keys the rest of the plan will produce.
// ---------------------------------------------------------------------------

/** One projected checkpoint: the key and why the plan will produce it. */
export interface ProjectedCheckpoint {
  readonly key: string;
  readonly reason: 'scheduled' | 'before-risky';
  /** The closed-step count the session will carry when this key fires. */
  readonly atStepCount: number;
}

/**
 * Project the checkpoint keys the rest of the plan will produce, in the
 * order the loop will reach them. The projection assumes no failures and no
 * skips; it is a forecast for briefs and store sizing, not a promise.
 */
export function projectedCheckpointKeys(session: DriveSession): readonly ProjectedCheckpoint[] {
  const done = doneStepIds(session).length;
  const total = session.steps.length;
  const projected: { key: string; reason: ProjectedCheckpoint['reason']; atStepCount: number }[] = [];

  for (let count = done + 1; count <= total; count++) {
    if (count % STANDARD_EVERY_STEPS === 0) {
      projected.push({
        key: `cp-${count}-${hash6(`${session.id}|${session.goal}|${count}`)}`,
        reason: 'scheduled',
        atStepCount: count,
      });
    }
  }

  const open = session.steps.filter(
    (step) => step.status === 'pending' || step.status === 'active' || step.status === 'failed',
  );
  open.forEach((step, index) => {
    const landingCount = done + index + 1;
    if (!isRiskyStep(step)) return;
    if (landingCount % STANDARD_EVERY_STEPS === 0) return; // a scheduled key already covers it
    projected.push({
      key: `cp-${landingCount}-${hash6(`${session.id}|${session.goal}|${landingCount}`)}`,
      reason: 'before-risky',
      atStepCount: landingCount,
    });
  });

  return projected.sort((left, right) => left.atStepCount - right.atStepCount);
}

/** How many checkpoints the rest of the plan will write, scheduled plus risky. */
export function expectedCheckpointCount(session: DriveSession): number {
  return projectedCheckpointKeys(session).length;
}

/** The key grammar as lines, for host docs and review checklists. */
export function explainKeyFormat(): readonly string[] {
  return [
    'cp-<stepCount>-<hash6>',
    'stepCount: closed steps at build time; a plain integer, zero allowed',
    'hash6: six base36 characters of FNV-1a over "<sessionId>|<goal>|<stepCount>"',
    'stability: no wall clock in the hash, so the same progress always rebuilds the same key',
    'collision behavior: the store treats an equal key as the same snapshot and refuses the duplicate',
  ];
}

// ---------------------------------------------------------------------------
// The policy spec.
// ---------------------------------------------------------------------------

/** The standard checkpoint policy: every 3 steps, before risky, idempotent keys. */
export const standardCheckpoints: DriveCheckpointPolicy = {
  id: 'standard-checkpoints',
  name: 'Standard Checkpoints',
  purpose: standardCheckpointsPurpose,
  note: standardCheckpointsNote,
  everySteps: STANDARD_EVERY_STEPS,
  beforeRisky: STANDARD_BEFORE_RISKY,
  idempotencyKeys: STANDARD_IDEMPOTENCY_KEYS,
  build: (session: DriveSession, at: number, note: string): DriveCheckpoint => {
    const snapshot = buildCheckpoint(session, at, note);
    if (!STANDARD_IDEMPOTENCY_KEYS) return snapshot;
    return { ...snapshot, id: checkpointKeyFor(session) };
  },
};

// ---------------------------------------------------------------------------
// Host lines.
// ---------------------------------------------------------------------------

/** The operating point as checkable lines. */
export function describeStandardCheckpoints(): string {
  return `every ${STANDARD_EVERY_STEPS} closed steps, checkpoint before risky steps: ${STANDARD_BEFORE_RISKY}, idempotency keys: ${STANDARD_IDEMPOTENCY_KEYS}, key format cp-<stepCount>-<hash6>`;
}

/** The full contract as a list a reviewer can walk. */
export function policyContract(): readonly string[] {
  return [
    `rhythm: build a checkpoint when closed steps hit a multiple of ${STANDARD_EVERY_STEPS}`,
    'risky: build immediately when the next open step trips a marker in RISKY_MARKERS',
    'keys: cp-<stepCount>-<hash6> over session id, goal, and step count; stable across rebuilds',
    'dedupe: the store refuses a second entry with a key it already holds',
    'purity: build is a pure function of session, at, and note',
  ];
}

// ---------------------------------------------------------------------------
// Worked examples — fixtures and annotations.
// ---------------------------------------------------------------------------

/** Fixed timestamp every example runs on; no clock is read anywhere here. */
export const CHECKPOINT_POLICY_EXAMPLE_NOW: number = 1_737_679_200_000;

/** One criterion fixture with a canned verifier; deterministic by construction. */
function fixtureCriterion(id: string, description: string, satisfied: boolean): DriveCriterion {
  const detail = satisfied ? 'checked in the fixture run; it passed' : 'not checked yet';
  return {
    id,
    kind: 'custom-check',
    description,
    params: {},
    critical: false,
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

/** Assemble a release-prep session fixture; every canonical field is present. */
function fixtureReleaseSession(doneCount: number, activeTitle: string, activeWhy: string): DriveSession {
  const titles: readonly { readonly title: string; readonly why: string }[] = [
    { title: 'Cut the release notes from the changelog', 'why': 'Notes written after the tag are notes nobody reads.' },
    { title: 'Tag the release candidate', 'why': 'The tag is the handle every later step pulls.' },
    { title: 'Build the signed artifact', 'why': 'Unsigned builds get rejected by the updater.' },
    { title: 'Smoke test on the staging machine', 'why': 'Staging catches the boring failures first.' },
    { title: 'Point DNS at the new release', 'why': 'Traffic follows the records.' },
    { title: 'Watch error rates for one hour', 'why': 'A release is real when it stays quiet.' },
  ];
  const steps: DriveStep[] = titles.map((entry, index) => {
    if (index < doneCount) {
      return fixtureStep(`rs${index + 1}`, entry.title, entry.why, 'done', `${entry.title} closed with a receipt in the fixture.`);
    }
    if (index === doneCount) {
      return fixtureStep(`rs${index + 1}`, activeTitle, activeWhy, 'active');
    }
    return fixtureStep(`rs${index + 1}`, entry.title, entry.why, 'pending');
  });
  return {
    id: 'goal-release-2-4',
    goal: 'Ship release 2.4 with signed artifacts and notes',
    label: 'release 2.4',
    status: 'running',
    scope: 'the release repo, the signing key, and the staging machine',
    criteria: [
      fixtureCriterion('rc1', 'Artifact verifies against the signing key', false),
      fixtureCriterion('rc2', 'Release notes list every user-facing change', true),
    ],
    steps,
    activeStepId: doneCount < titles.length ? `rs${doneCount + 1}` : null,
    stall: { level: StallLevel.None, attempts: 0, lastTactic: '' },
    checkpoints: [],
    openedAt: CHECKPOINT_POLICY_EXAMPLE_NOW,
    lastActedAt: CHECKPOINT_POLICY_EXAMPLE_NOW + 120_000,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

/**
 * Positive example: three steps closed, next step is routine. The rhythm
 * fires; the policy's build stamps key cp-3-<hash6> over the neutral id.
 */
export const standardCheckpointsExample = {
  session: fixtureReleaseSession(3, 'Smoke test on the staging machine', 'Staging catches the boring failures first.'),
  at: CHECKPOINT_POLICY_EXAMPLE_NOW + 180_000,
  note: 'three steps closed on the rhythm',
  annotation:
    'shouldCheckpoint reports due with reason "scheduled". standardCheckpoints.build returns a checkpoint whose id is cp-3-<hash6>; rebuilding at the same step count yields the identical key.',
};

/**
 * Negative example: four steps closed, next step routine. Off the rhythm and
 * nothing risky ahead, so no checkpoint is due; two more steps until one is.
 */
export const standardCheckpointsNotDueExample = {
  session: fixtureReleaseSession(4, 'Watch error rates for one hour', 'A release is real when it stays quiet.'),
  annotation:
    'shouldCheckpoint reports reason "none" and stepsUntilNextCheckpoint reports 2. Building one anyway is harmless; the store dedupes by key, but the rhythm exists to keep the store sparse.',
};

/**
 * Risky example: four steps closed, but the next step points DNS at the new
 * release. beforeRisky fires immediately; the checkpoint lands before the
 * records change, not after.
 */
export const standardCheckpointsRiskyExample = {
  session: fixtureReleaseSession(4, 'Point DNS at the new release', 'Traffic follows the records.'),
  at: CHECKPOINT_POLICY_EXAMPLE_NOW + 240_000,
  note: 'before the DNS cutover',
  annotation:
    'shouldCheckpoint reports due with reason "before-risky" and names the "dns" marker. The build stamps key cp-4-<hash6>, distinct from the cp-3 key because the step count moved.',
};

/**
 * Fresh edge: nothing closed yet. The rhythm never fires on an empty
 * session, and stepsUntilNextCheckpoint reports the full interval.
 */
export const standardCheckpointsFreshExample = {
  session: fixtureReleaseSession(0, 'Cut the release notes from the changelog', 'Notes written after the tag are notes nobody reads.'),
  annotation:
    'shouldCheckpoint reports reason "none" and checkpointKeyFor still computes cp-0-<hash6>; the store accepts it, but the loop has nothing to commit, so nothing builds one.',
};
