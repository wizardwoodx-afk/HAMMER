/**
 * ----------------------------------------------------------------------------
 *
 * One ladder for every stall: first gets a narrow retry, escalating gets the reshapers in order, critical gets the one question. A tried tactic is never offered twice.
 *
 */

import type { DriveSession, DriveStep, DriveTactic, StallLevelValue } from '../types';
import { retryTactic } from './tactic-retry';
import { splitTactic } from './tactic-split';
import { rerouteTactic } from './tactic-reroute';
import { simplifyTactic } from './tactic-simplify';
import { batchTactic } from './tactic-batch';
import { reorderTactic } from './tactic-reorder';
import { askTactic } from './tactic-ask';

/** Display name. */
export const ladderName: string = 'Escalation Ladder';

/** What this module is for. */
export const ladderPurpose: string = 'Maps each stall level to its tactics in a fixed order, and picks the first tactic the stalled step has not already tried.';

/** The ladder's shape, in prose. */
export const ladderShape: string = 'First stalls get a narrowed retry. Escalating stalls get the reshapers in order: split, reroute, simplify, batch, reorder. Critical stalls get the one question. Nothing repeats.';

/** How the ladder fails when tuned badly. */
export const ladderFailureMode: string = 'A ladder that repeats a tried tactic burns ticks on known dead ends; a ladder that skips levels hides honest escalation; both are checked here, in one place.';

/** Operator note. */
export const ladderNote: string = 'The order is not a ranking of cleverness; it is a ranking of cheapness. Each rung costs less than the honest alternative of stopping early.';

/** What the ladder refuses to do, as one prose line per refusal. */
export const ladderRefusals: readonly string[] = [
  'Never offers a tactic the stalled step already carries in its tried record.',
  'Never skips a level; escalation is earned one rung at a time.',
  'Never mutates the table; callers get a copy, so no host can reorder the ladder by accident.',
  'Never leaves a pick empty; when the rung is spent, the ask tactic takes the handoff.',
];

// ---------------------------------------------------------------------------
// The ladder table.
// ---------------------------------------------------------------------------

/** The ladder by stall level: fixed order, never reordered at runtime. */
export const LADDER_TABLE: Readonly<Record<StallLevelValue, readonly DriveTactic[]>> = {
  none: [],
  first: [retryTactic],
  escalating: [splitTactic, rerouteTactic, simplifyTactic, batchTactic, reorderTactic],
  critical: [askTactic],
};

/** One rung of the ladder, with the reason it sits where it sits. */
export interface LadderRungNote {
  readonly level: StallLevelValue;
  readonly tacticId: string;
  readonly order: number;
  readonly whyHere: string;
  readonly cost: string;
}

/** Why each rung is where it is, in ladder order. */
export const LADDER_RUNG_NOTES: readonly LadderRungNote[] = [
  { level: 'first', tacticId: 'retry', order: 1, whyHere: 'Most stalls die on a narrowed second pass; spend the cheap fix first.', cost: 'One rerun, same step shape.' },
  { level: 'escalating', tacticId: 'split', order: 1, whyHere: 'Reshaping the step is the first honest escalation once the aim has been narrowed.', cost: 'One step becomes two; the plan grows.' },
  { level: 'escalating', tacticId: 'reroute', order: 2, whyHere: 'When the shape is right and the road is wrong, swap roads before shrinking ambition.', cost: 'A different tool path; the gates still apply.' },
  { level: 'escalating', tacticId: 'simplify', order: 3, whyHere: 'When the ask per pass is oversized, shrink the promise while the goal holds.', cost: 'A smaller pass; the remainder stays owed.' },
  { level: 'escalating', tacticId: 'batch', order: 4, whyHere: 'When the failure looks like overhead, share the setup with same-shaped siblings.', cost: 'One pass over several members; separate receipts.' },
  { level: 'escalating', tacticId: 'reorder', order: 5, whyHere: 'When the step waits on the world, let independent work run ahead of it.', cost: 'A queue swap; receipts stay put.' },
  { level: 'critical', tacticId: 'ask', order: 1, whyHere: 'Out of honest moves, the loop owes the user the one question, not motion.', cost: 'The tick stops; a decision arrives.' },
];

/** Derived count for registries and dashboards. */
export const LADDER_RUNG_COUNT: number = LADDER_RUNG_NOTES.length;

// ---------------------------------------------------------------------------
// Ladder functions.
// ---------------------------------------------------------------------------

/**
 * The tactic ladder for one stall level.
 * Returns a fresh copy each call; the table itself never mutates.
 */
export function escalationLadder(level: StallLevelValue): DriveTactic[] {
  return [...LADDER_TABLE[level]];
}

/** The tactic ids for one stall level, in ladder order. */
export function escalationLadderIds(level: StallLevelValue): readonly string[] {
  return escalationLadder(level).map((tactic) => tactic.id);
}

/** Every tactic recorded as tried anywhere in the session, plus the last one, deduplicated in order. */
export function triedTactics(session: DriveSession): readonly string[] {
  const seen: string[] = [];
  for (const step of session.steps) {
    for (const id of step.tacticsTried) {
      if (!seen.includes(id)) seen.push(id);
    }
  }
  if (session.stall.lastTactic.length > 0 && !seen.includes(session.stall.lastTactic)) {
    seen.push(session.stall.lastTactic);
  }
  return seen;
}

/** The active step of a session, or null; the ladder picks against this step's tried record. */
export function activeStepOf(session: DriveSession): DriveStep | null {
  if (session.activeStepId === null) return null;
  const found = session.steps.find((step) => step.id === session.activeStepId && step.status === 'active');
  return found === undefined ? null : found;
}

/**
 * Pick the tactic for the session from a ladder: the first rung whose tactic the active step has not tried.
 * When the rung is spent, the ask tactic takes the handoff; the loop never stalls silently, and it never repeats itself.
 */
export function pickTactic(session: DriveSession, ladder: readonly DriveTactic[]): DriveTactic {
  const step = activeStepOf(session);
  const tried = step !== null ? step.tacticsTried : [];
  for (const tactic of ladder) {
    if (tried.includes(tactic.id)) continue;
    if (session.stall.lastTactic === tactic.id) continue;
    return tactic;
  }
  return askTactic;
}

/** The pick with its reasoning, for journals and dashboards. */
export interface LadderPick {
  readonly tactic: DriveTactic;
  readonly reason: string;
  readonly fallback: boolean;
}

/** Pick and explain: which rung fired and why. Pure. */
export function pickTacticExplained(session: DriveSession, ladder: readonly DriveTactic[]): LadderPick {
  const step = activeStepOf(session);
  const tried = step !== null ? step.tacticsTried : [];
  for (const tactic of ladder) {
    if (tried.includes(tactic.id)) continue;
    if (session.stall.lastTactic === tactic.id) continue;
    return { tactic, reason: `first untried rung on the ${session.stall.level} ladder`, fallback: false };
  }
  return { tactic: askTactic, reason: 'the rung is spent; the ask takes the handoff', fallback: true };
}

/** The ladder minus everything the session has already tried; hosts render this as "what is left". */
export function remainingLadder(session: DriveSession, level: StallLevelValue): readonly DriveTactic[] {
  const tried = new Set(triedTactics(session));
  return escalationLadder(level).filter((tactic) => !tried.has(tactic.id));
}

/** One level up the escalation chain: first moves to escalating, escalating to critical, critical stays. */
export function promoteLevel(level: StallLevelValue): StallLevelValue {
  if (level === 'none') return 'first';
  if (level === 'first') return 'escalating';
  return 'critical';
}

/**
 * The ladder for a stall at a given attempt count against the ask threshold.
 * When the current level's rungs are all spent but the ask threshold has not been reached, the next level's ladder serves the pick; levels are earned, not jumped.
 */
export function ladderForStall(level: StallLevelValue, session: DriveSession, askAfter: number): readonly DriveTactic[] {
  const current = escalationLadder(level);
  if (level !== 'critical' && current.every((tactic) => session.steps.some((step) => step.tacticsTried.includes(tactic.id)))) {
    return escalationLadder(promoteLevel(level));
  }
  if (level !== 'critical' && session.stall.attempts + 1 >= Math.max(1, askAfter)) {
    return escalationLadder('critical');
  }
  return current;
}

/** Prose operating point for hosts and dashboards. */
export function ladderDescribe(): string {
  const rungs = LADDER_TABLE.escalating.length;
  return `${ladderName}: none holds, first holds 1 rung, escalating holds ${rungs} rungs in fixed order, critical holds the ask; a tried rung never repeats and a spent rung hands off to the question.`;
}

/** What each stall level means, in prose; hosts render this next to the level badge. */
export const LADDER_LEVEL_NOTES: readonly { level: StallLevelValue; meaning: string; tempo: string }[] = [
  { level: 'none', meaning: 'The step is healthy; no stall is live and no tactic applies.', tempo: 'The loop walks the plan at its normal pace.' },
  { level: 'first', meaning: 'One attempt failed in a way that looks incidental; the cheap fix gets its chance.', tempo: 'One narrowed rerun, then the level moves.' },
  { level: 'escalating', meaning: 'The cheap fix failed; the step shape, road, size, or order is now in question.', tempo: 'One reshaper per tick, in fixed order, until one lands or the rung is spent.' },
  { level: 'critical', meaning: 'The honest moves are spent or the decision was never the loop\'s to make; the user owns it now.', tempo: 'The loop composes the one question and holds.' },
];

/**
 * The escalation schedule for a policy's ask threshold: attempt count, the level it maps to, and the rung that serves it.
 * The walk reads this so two policies with different thresholds produce consistent, explainable schedules.
 */
export function escalationSchedule(askAfter: number): readonly { attempts: number; level: StallLevelValue; servingRung: string }[] {
  const threshold = Math.max(1, askAfter);
  const schedule: { attempts: number; level: StallLevelValue; servingRung: string }[] = [
    { attempts: 0, level: 'none', servingRung: 'no tactic; the loop walks' },
    { attempts: 1, level: 'first', servingRung: 'retry' },
  ];
  for (let attempts = 2; attempts < threshold; attempts += 1) {
    schedule.push({ attempts, level: 'escalating', servingRung: `reshaper ${attempts - 1} of ${LADDER_TABLE.escalating.length} in order, first untried` });
  }
  schedule.push({ attempts: threshold, level: 'critical', servingRung: 'ask' });
  return schedule;
}

/** Ladder audit: checks a session's tactic records against the ladder's own rules. */
export function ladderAudit(session: DriveSession): readonly { rule: string; holds: boolean; detail: string }[] {
  const tried = triedTactics(session);
  const unknown = tried.filter((id) => !KNOWN_TACTIC_IDS.includes(id));
  return [
    { rule: 'no unknown tactic ids in the records', holds: unknown.length === 0, detail: unknown.length === 0 ? 'every recorded id is a ladder tactic' : `unknown ids: ${unknown.join(', ')}` },
    { rule: 'critical implies an ask trail or a spent rung', holds: session.stall.level !== 'critical' || session.stall.lastTactic === 'ask' || tried.length > 0, detail: 'a critical stall must show its work' },
    { rule: 'attempts and level agree', holds: session.stall.level !== 'none' || session.stall.attempts === 0, detail: 'a none-level stall carries zero attempts' },
    { rule: 'the pending question rides a waiting status', holds: session.pendingQuestion.length === 0 || session.status === 'blocked' || session.status === 'awaiting-user', detail: 'a composed question cannot ride a running session' },
  ];
}

/** Every tactic id the ladder knows; the audit checks session records against it. */
export const KNOWN_TACTIC_IDS: readonly string[] = [
  ...LADDER_TABLE.first.map((tactic) => tactic.id),
  ...LADDER_TABLE.escalating.map((tactic) => tactic.id),
  ...LADDER_TABLE.critical.map((tactic) => tactic.id),
  'document',
];

/** Pre-pick checklist, in order, for hosts that want to show their work. */
export function ladderChecklist(session: DriveSession, level: StallLevelValue): readonly string[] {
  const pick = pickTacticExplained(session, escalationLadder(level));
  return [
    `Level: ${level} with ${session.stall.attempts} attempts recorded.`,
    `Tried record: ${triedTactics(session).join(', ') || 'nothing yet'}.`,
    `Ladder: ${escalationLadderIds(level).join(', ') || 'empty'}.`,
    `Pick: ${pick.tactic.name} — ${pick.reason}.`,
    `Never repeats: the pick's id is absent from the tried record and from lastTactic.`,
    `Handoff rule: a spent rung returns the ask, and the ask is the BLOCKED exit, not another rung.`,
  ];
}

/** The full ladder walk for one session, level by level, for the session report. */
export function ladderWalk(session: DriveSession): readonly string[] {
  return [
    `Stall level ${session.stall.level}, attempts ${session.stall.attempts}, last tactic ${session.stall.lastTactic || 'none'}.`,
    `Tried so far: ${triedTactics(session).join(', ') || 'nothing'}.`,
    `Remaining on this level: ${remainingLadder(session, session.stall.level).map((tactic) => tactic.id).join(', ') || 'none; the ask takes over'}.`,
    `Next level if spent: ${promoteLevel(session.stall.level)}.`,
  ];
}

/** The one-line journal entry for a pick. */
export function ladderLedgerLine(session: DriveSession, ladder: readonly DriveTactic[]): string {
  const pick = pickTacticExplained(session, ladder);
  return `ladder(${session.stall.level}): ${pick.tactic.id} — ${pick.reason}`;
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_NOW = 1_737_679_200_000;

function exampleStep(overrides: Partial<DriveStep> & Pick<DriveStep, 'id' | 'title' | 'why'>): DriveStep {
  return {
    status: 'active',
    tacticsTried: [],
    attempts: 0,
    receipt: '',
    ...overrides,
  };
}

function exampleSession(
  steps: readonly DriveStep[],
  stall: { level: 'none' | 'first' | 'escalating' | 'critical'; attempts: number; lastTactic: string },
): DriveSession {
  return {
    id: 'goal-ex-ladder',
    goal: 'Restore the local wiki export.',
    label: 'wiki export',
    status: 'running',
    scope: 'The local wiki directory and its export script only.',
    criteria: [],
    steps,
    activeStepId: steps.length > 0 ? steps[0].id : null,
    stall,
    checkpoints: [],
    openedAt: EXAMPLE_NOW - 30_000_000,
    lastActedAt: EXAMPLE_NOW - 2_000_000,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

/** Worked example, positive: first stall picks the retry, nothing tried yet. */
export const ladderExampleFirst = {
  session: exampleSession(
    [
      exampleStep({
        id: 'step-2',
        title: 'Export the wiki pages to the archive format',
        why: 'The export writes every page through the pinned script.',
        attempts: 1,
      }),
    ],
    { level: 'first', attempts: 1, lastTactic: '' },
  ),
  ladder: escalationLadder('first'),
  note: 'pickTactic reads retryTactic: it is the only rung at first and the step has tried nothing. The narrate carries the narrowed scope, not just the name.',
};

/** Worked example, positive: escalating stall picks split, the first untried reshaper. */
export const ladderExampleEscalating = {
  session: exampleSession(
    [
      exampleStep({
        id: 'step-2',
        title: 'Export the wiki pages to the archive format',
        why: 'The export writes every page through the pinned script.',
        tacticsTried: ['retry'],
        attempts: 2,
      }),
    ],
    { level: 'escalating', attempts: 2, lastTactic: 'retry' },
  ),
  ladder: escalationLadder('escalating'),
  note: 'split is first on the escalating rung and untried; the pick is split even though reroute would also be fresh. Order is order.',
};

/** Worked example, positive: a spent rung hands off to the next untried reshaper. */
export const ladderExampleSpentRung = {
  session: exampleSession(
    [
      exampleStep({
        id: 'step-2',
        title: 'Export the wiki pages to the archive format',
        why: 'The export writes every page through the pinned script.',
        tacticsTried: ['retry', 'split', 'reroute'],
        attempts: 4,
      }),
    ],
    { level: 'escalating', attempts: 3, lastTactic: 'reroute' },
  ),
  ladder: escalationLadder('escalating'),
  note: 'split and reroute are recorded; the pick walks past them to simplify. pickTacticExplained marks it as the first untried rung, not a fallback.',
};

/** Worked example, positive: the whole rung is spent, the ask takes the handoff. */
export const ladderExampleHandoff = {
  session: exampleSession(
    [
      exampleStep({
        id: 'step-2',
        title: 'Export the wiki pages to the archive format',
        why: 'The export writes every page through the pinned script.',
        tacticsTried: ['retry', 'split', 'reroute', 'simplify', 'batch', 'reorder'],
        attempts: 6,
      }),
    ],
    { level: 'escalating', attempts: 3, lastTactic: 'reorder' },
  ),
  ladder: escalationLadder('escalating'),
  note: 'Every escalating rung is recorded on the step; pickTactic returns askTactic and marks the pick as the fallback. The BLOCKED exit carries the composed question.',
};

/** Worked example, positive: critical stall returns the ask and the audit shows the trail. */
export const ladderExampleCritical = {
  session: exampleSession(
    [
      exampleStep({
        id: 'step-2',
        title: 'Export the wiki pages to the archive format',
        why: 'The export writes every page through the pinned script.',
        tacticsTried: ['retry', 'split', 'reroute', 'simplify', 'batch', 'reorder'],
        attempts: 6,
      }),
    ],
    { level: 'critical', attempts: 4, lastTactic: 'reorder' },
  ),
  ladder: escalationLadder('critical'),
  audit: ladderAudit(
    exampleSession(
      [
        exampleStep({
          id: 'step-2',
          title: 'Export the wiki pages to the archive format',
          why: 'The export writes every page through the pinned script.',
          tacticsTried: ['retry', 'split', 'reroute', 'simplify', 'batch', 'reorder'],
          attempts: 6,
        }),
      ],
      { level: 'critical', attempts: 4, lastTactic: 'reorder' },
    ),
  ),
  note: 'The critical ladder holds one rung, the ask; the audit confirms the trail shows its work. The pick composes the one question and the loop holds.',
};

/** Example escalation schedule for the never-stop threshold of four, as the walk renders it. */
export const ladderExampleSchedule: readonly { attempts: number; level: StallLevelValue; servingRung: string }[] =
  escalationSchedule(4);

/** Worked example, negative: no active step means no rung can serve. */
export const ladderExampleNegative = {
  session: {
    ...exampleSession([], { level: 'none', attempts: 0, lastTactic: '' }),
    activeStepId: null,
    steps: [] as readonly DriveStep[],
  },
  ladder: escalationLadder('none'),
  note: 'An empty ladder with no active step returns the ask immediately; a loop with nothing to pick still says where it stands, out loud.',
};

/** Example ladder walk for the escalating case, as the session report renders it. */
export const ladderExampleWalk: readonly string[] = ladderWalk(
  exampleSession(
    [
      exampleStep({
        id: 'step-2',
        title: 'Export the wiki pages to the archive format',
        why: 'The export writes every page through the pinned script.',
        tacticsTried: ['retry', 'split'],
        attempts: 3,
      }),
    ],
    { level: 'escalating', attempts: 3, lastTactic: 'split' },
  ),
);

/** Interpretation examples as data: what each pick outcome asks the loop to do next. */
export const ladderOutcomeExamples: readonly { pick: string; reads: string }[] = [
  { pick: 'a rung tactic', reads: 'the loop applies it, records the id on the step, and narrates the next-step description the tactic produces' },
  { pick: 'the ask fallback', reads: 'the loop composes the blocked question and holds; no rung repeats and no tick burns on a dead end' },
  { pick: 'empty ladder at none', reads: 'no stall means no tactic; the loop walks the step instead of escalating a healthy tick' },
];

/** Where documentTactic sits: outside the automatic rungs, offered for external waits the loop cannot out-wait. */
export const LADDER_DOCUMENT_NOTE: string =
  'document is not a rung; it is the operator\'s explicit choice for externally blocked steps whose owner is outside the loop. The critical rung stays the ask, because a decision usually still hides behind every wait.';

/** The tempo rule: one rung per tick, so every escalation is visible in the journal and nothing fires twice at once. */
export const LADDER_TEMPO_NOTE: string =
  'One rung per tick. The journal then reads as a story: narrow, split, reroute, simplify, batch, reorder, ask. A tick that fires two rungs is a tick nobody can audit.';

/** The tactic ids in ladder order across all levels; registries and hosts read this as the canonical order. */
export const LADDER_ORDER: readonly string[] = [
  ...LADDER_TABLE.first.map((tactic) => tactic.id),
  ...LADDER_TABLE.escalating.map((tactic) => tactic.id),
  ...LADDER_TABLE.critical.map((tactic) => tactic.id),
];
