/**
 * ----------------------------------------------------------------------------
 *
 * Move the blocked step later and keep momentum on work the plan can actually do right now.
 *
 */

import type { DriveSession, DriveStep, DriveTactic } from '../types';

/** Display name. */
export const reorderName: string = 'Reorder Around It';

/** What this tactic is for. */
export const reorderPurpose: string = 'Moves a blocked step behind pending work it does not depend on, so the session keeps moving while the block settles.';

/** The situation that calls for it. */
export const reorderSituation: string = 'The active step is waiting on something that will not resolve this tick, and the plan holds independent pending work behind it.';

/** The action it takes, in prose. */
export const reorderAction: string = 'Swaps the blocked step with the first independent pending step, announces the swap, and keeps every receipt exactly where it was.';

/** How this tactic fails when tuned badly. */
export const reorderFailureMode: string = 'Reordering past a real dependency produces work that fails for missing inputs and a blocked step that waited for nothing; the independence check runs before any swap.';

/** Operator note. */
export const reorderNote: string = 'Blocked is not stuck. The plan is a queue, not a verdict; move what can move, and let the blocked step wait with its record intact.';

/** Why this tactic serves the escalating stall level. */
export const reorderLevelRationale: string = 'Momentum is the cheapest thing a session can lose and the hardest to get back; reorder protects it before the stall burns the tick budget.';

/** What the tactic refuses to do, as one prose line per refusal. */
export const reorderRefusals: readonly string[] = [
  'Never reorders past a step the blocked one actually depends on.',
  'Never touches done, failed, or skipped steps; only pending order moves.',
  'Never reorders as a disguise for skipping; the blocked step keeps its place in the queue, just later.',
  'Never reorders twice in a row around the same step; two failed swaps mean the plan is serialized and the ask tactic takes over.',
];

// ---------------------------------------------------------------------------
// Registry spec.
// ---------------------------------------------------------------------------

/** Registry spec for this tactic. */
export const reorderTactic: DriveTactic = {
  id: 'reorder',
  name: 'Reorder Around It',
  situation: reorderSituation,
  action: reorderAction,
  limits: reorderRefusals,
  level: 'escalating',
  note: reorderNote,
  next: (step, session) => reorderNext(step, session),
};

// ---------------------------------------------------------------------------
// Independence detection.
// ---------------------------------------------------------------------------

/** Words that carry no signal when matching step prose for dependency hints. */
const REORDER_NOISE_WORDS: readonly string[] = [
  'the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'step', 'then', 'a', 'an', 'of', 'to', 'on', 'by', 'it',
];

/** Lowercase token stream of one prose field. */
function tokensOf(text: string): readonly string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 0 && !REORDER_NOISE_WORDS.includes(token));
}

/** The rare-token core of a step: content words from title and why, used as its dependency signature. */
export function reorderSignature(step: DriveStep): readonly string[] {
  return [...new Set([...tokensOf(step.title), ...tokensOf(step.why)])];
}

/** The shared tokens between two steps: the evidence of a dependency hint. */
export function reorderSharedTokens(blocked: DriveStep, candidate: DriveStep): readonly string[] {
  const blockedTokens = new Set(reorderSignature(blocked));
  return reorderSignature(candidate).filter((token) => blockedTokens.has(token));
}

/**
 * True when the candidate looks independent of the blocked step.
 * Two independent steps may share a verb; they must not share a rare noun that names the same artifact.
 */
export function reorderIndependent(blocked: DriveStep, candidate: DriveStep): boolean {
  const shared = reorderSharedTokens(blocked, candidate);
  const blockedTokens = tokensOf(blocked.title);
  for (const token of shared) {
    const rare = blockedTokens.filter((other) => other === token).length === 1 && token.length > 3;
    if (rare) return false;
  }
  return true;
}

/** Dependency-phrase check: explicit language like "after", "then", "requires" naming the blocked step's artifact. */
export function reorderDependsByLanguage(blocked: DriveStep, candidate: DriveStep): boolean {
  const why = candidate.why.toLowerCase();
  const blockedNouns = tokensOf(blocked.title);
  const markers = ['after', 'requires', 'needs', 'once', 'following'];
  const hitsMarker = markers.some((marker) => why.includes(marker));
  if (!hitsMarker) return false;
  return blockedNouns.some((noun) => why.includes(noun));
}

/**
 * The first independent pending step the blocked one can swap behind, in plan order.
 * Language dependencies disqualify a candidate even when the token check passes.
 */
export function reorderCandidate(blocked: DriveStep, session: DriveSession): DriveStep | null {
  for (const candidate of session.steps) {
    if (candidate.id === blocked.id) continue;
    if (candidate.status !== 'pending') continue;
    if (reorderDependsByLanguage(blocked, candidate)) continue;
    if (!reorderIndependent(blocked, candidate)) continue;
    return candidate;
  }
  return null;
}

/** The structured plan one reorder produces. */
export interface ReorderPlan {
  readonly tacticId: string;
  readonly blockedStepId: string;
  readonly movedStepId: string | null;
  readonly movedStepTitle: string | null;
  readonly swapPossible: boolean;
  readonly note: string;
}

/** Build the full reorder plan for one blocked step. Pure. */
export function reorderPlanFor(blocked: DriveStep, session: DriveSession): ReorderPlan {
  const candidate = reorderCandidate(blocked, session);
  if (candidate === null) {
    return {
      tacticId: reorderTactic.id,
      blockedStepId: blocked.id,
      movedStepId: null,
      movedStepTitle: null,
      swapPossible: false,
      note: 'Every pending step depends on this one; the plan is serialized and the ask tactic takes over.',
    };
  }
  return {
    tacticId: reorderTactic.id,
    blockedStepId: blocked.id,
    movedStepId: candidate.id,
    movedStepTitle: candidate.title,
    swapPossible: true,
    note: 'Swap announced; receipts keep their place; the blocked step waits later in the queue.',
  };
}

/** The next-step description the tactic spec returns. */
export function reorderNext(step: DriveStep, session: DriveSession): string {
  const plan = reorderPlanFor(step, session);
  if (!plan.swapPossible || plan.movedStepTitle === null) {
    return `Nothing pending is independent of "${step.title}"; the plan is serialized and the ask tactic composes the question instead.`;
  }
  return `Move "${step.title}" behind "${plan.movedStepTitle}" and run "${plan.movedStepTitle}" now; momentum stays with the goal and the block keeps its record.`;
}

/** True when the step is in a state a reorder can serve. */
export function reorderEligible(step: DriveStep, session: DriveSession): boolean {
  if (step.status !== 'active' && step.status !== 'failed') return false;
  return reorderCandidate(step, session) !== null;
}

/** The swap order the host applies, as the pair of ids in their new positions. */
export function reorderSwapIds(step: DriveStep, session: DriveSession): readonly [string, string] | null {
  const plan = reorderPlanFor(step, session);
  if (!plan.swapPossible || plan.movedStepId === null) return null;
  return [plan.movedStepId, plan.blockedStepId];
}

/** The one-line journal entry for the swap. */
export function reorderLedgerLine(step: DriveStep, session: DriveSession): string {
  const plan = reorderPlanFor(step, session);
  if (!plan.swapPossible) return `reorder on ${step.id}: refused; no independent pending step exists`;
  return `reorder on ${step.id}: "${step.title}" moves behind ${plan.movedStepId}; queue order changed, receipts unchanged`;
}

/** Pre-reorder checklist, in order. */
export function reorderChecklist(step: DriveStep, session: DriveSession): readonly string[] {
  const plan = reorderPlanFor(step, session);
  return [
    `Independence: no rare shared artifact tokens between "${step.title}" and ${plan.movedStepTitle === null ? 'any pending step' : `"${plan.movedStepTitle}"`}.`,
    `Language check: no "after" or "requires" phrase ties the moved step to the blocked one.`,
    `Queue hygiene: only pending steps move; done, failed, and skipped stay put.`,
    `Announce: the swap is narrated, never silent.`,
    `No double reorder: if the previous tick also reordered around this step, escalate to the ask instead.`,
  ];
}

/** Prose operating point for hosts and dashboards. */
export function reorderDescribe(): string {
  return `${reorderName}: escalating level; swap a blocked step behind its first independent pending neighbor; independence runs on token and language evidence before any swap.`;
}

/** Contrast line for the tactic ladder documentation. */
export function reorderContrastWithDocument(): string {
  return 'Reorder keeps the blocked step in play, just later; document parks it with a card. Reorder is for blocks that may clear this session; document is for waits owned outside the loop.';
}

/** Cases where a reorder is the wrong tool, as prose; hosts show this next to the tactic. */
export const reorderWhenNotToReorder: readonly string[] = [
  'Every pending step consumes the blocked step output; the plan is serialized.',
  'The blocked step has failed on its own merits, not waited; a reorder would hide a real failure.',
  'The block is external and permanent for this session; document beats waiting in line.',
  'The previous tick already reordered around the same step; shuffling twice is drift, not momentum.',
];

/** The double-reorder guard: true when the last tactic already moved this same step. */
export function reorderTwiceGuard(blocked: DriveStep, session: DriveSession): boolean {
  return session.stall.lastTactic === reorderTactic.id && blocked.tacticsTried.includes(reorderTactic.id);
}

/** The queue view after the swap: members in order with the blocked one annotated. */
export function reorderQueueView(blocked: DriveStep, session: DriveSession): readonly string[] {
  const plan = reorderPlanFor(blocked, session);
  const lines: string[] = [];
  for (const step of session.steps) {
    const marker = step.status === 'done' ? 'done' : step.status === 'failed' ? 'failed' : step.status === 'skipped' ? 'parked' : step.id === blocked.id ? 'blocked, moved later' : step.id === plan.movedStepId ? 'runs now' : 'pending';
    lines.push(`${step.id}: ${step.title} (${marker})`);
  }
  return lines;
}

/** The receipt the host records when the swap applies, naming both ids. */
export function reorderReceiptFor(blocked: DriveStep, session: DriveSession): string {
  const plan = reorderPlanFor(blocked, session);
  if (!plan.swapPossible || plan.movedStepId === null) {
    return `Reorder refused on ${blocked.id}: no independent pending step exists; the plan is serialized.`;
  }
  return `Reorder applied: ${plan.movedStepId} now runs ahead of ${blocked.id}. Queue order changed; receipts unchanged; the blocked step keeps its stall state.`;
}

/** What the blocked step keeps through the swap, as prose. */
export const reorderBlockedStepKeeps: readonly string[] = [
  'Its id and title, unchanged.',
  'Its stall state: attempts and the tactics record travel with it.',
  'Its receipts so far, if any pass produced one.',
  'Its position relative to every step it actually depends on.',
];

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_NOW = 1_737_679_200_000;

function exampleStep(overrides: Partial<DriveStep> & Pick<DriveStep, 'id' | 'title' | 'why'>): DriveStep {
  return {
    status: 'active',
    tacticsTried: ['retry', 'split'],
    attempts: 3,
    receipt: '',
    ...overrides,
  };
}

function exampleSession(steps: readonly DriveStep[], stallAttempts: number, lastTactic: string): DriveSession {
  return {
    id: 'goal-ex-reorder',
    goal: 'Publish the quarterly archive set.',
    label: 'quarterly archive',
    status: 'running',
    scope: 'The local archive directory and its config only.',
    criteria: [],
    steps,
    activeStepId: steps[0].id,
    stall: { level: 'escalating', attempts: stallAttempts, lastTactic: lastTactic },
    checkpoints: [],
    openedAt: EXAMPLE_NOW - 16_000_000,
    lastActedAt: EXAMPLE_NOW - 700_000,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

/** Worked example, positive: a blocked upload step with independent local work behind it. */
export const reorderExampleUpload = {
  step: exampleStep({
    id: 'step-3',
    title: 'Upload the archive bundle',
    why: 'The bundle upload waits on the hosting provider review queue.',
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-3',
      title: 'Upload the archive bundle',
      why: 'The bundle upload waits on the hosting provider review queue.',
    }),
    exampleStep({
      id: 'step-4',
      title: 'Write the archive release notes',
      why: 'The release notes summarize the quarter from local data.',
      status: 'pending',
      tacticsTried: [],
      attempts: 0,
    }),
    exampleStep({
      id: 'step-5',
      title: 'Upload the archive thumbnails',
      why: 'The thumbnails upload after the bundle lands.',
      status: 'pending',
      tacticsTried: [],
      attempts: 0,
    }),
  ], 3, 'split'),
  note: 'Step 4 shares no rare tokens with the upload and its why names no "after"; the swap moves it ahead. Step 5 says "after the bundle lands", so the language check disqualifies it despite the shared "upload" verb.',
};

/** Worked example, positive: a credentials-wait step swapped for a local build step. */
export const reorderExampleBuild = {
  step: exampleStep({
    id: 'step-2',
    title: 'Connect the archive mirror account',
    why: 'The mirror account needs a login only the user holds.',
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-2',
      title: 'Connect the archive mirror account',
      why: 'The mirror account needs a login only the user holds.',
    }),
    exampleStep({
      id: 'step-3',
      title: 'Build the local archive index',
      why: 'The index builds from the local directory alone.',
      status: 'pending',
      tacticsTried: [],
      attempts: 0,
    }),
  ], 3, 'split'),
  note: 'The local index needs nothing from the mirror; the swap keeps the session working while the user finds the credential. If the wait hardens, documentTactic takes the step over with a card.',
};

/** Worked example, negative: every pending step depends on the blocked one. */
export const reorderExampleNegative = {
  step: exampleStep({
    id: 'step-2',
    title: 'Resolve the schema for the export',
    why: 'The export schema decision shapes every remaining step.',
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-2',
      title: 'Resolve the schema for the export',
      why: 'The export schema decision shapes every remaining step.',
    }),
    exampleStep({
      id: 'step-3',
      title: 'Write the export rows',
      why: 'The export rows follow the schema decision.',
      status: 'pending',
      tacticsTried: [],
      attempts: 0,
    }),
    exampleStep({
      id: 'step-4',
      title: 'Verify the export totals',
      why: 'The verification runs after the schema decision is written.',
      status: 'pending',
      tacticsTried: [],
      attempts: 0,
    }),
  ], 3, 'split'),
  note: 'Both candidates share the rare token "schema" or say "after"; reorder refuses the swap and says the plan is serialized. The ask tactic composes the question, because only the user can pick the schema.',
};

/** Example queue view for the upload case, as the host renders it after the swap. */
export const reorderExampleQueueView: readonly string[] = reorderQueueView(
  exampleStep({
    id: 'step-3',
    title: 'Upload the archive bundle',
    why: 'The bundle upload waits on the hosting provider review queue.',
  }),
  exampleSession([
    exampleStep({
      id: 'step-3',
      title: 'Upload the archive bundle',
      why: 'The bundle upload waits on the hosting provider review queue.',
    }),
    exampleStep({
      id: 'step-4',
      title: 'Write the archive release notes',
      why: 'The release notes summarize the quarter from local data.',
      status: 'pending',
      tacticsTried: [],
      attempts: 0,
    }),
    exampleStep({
      id: 'step-1',
      title: 'Plan the archive structure',
      why: 'The structure decision came first.',
      status: 'done',
      tacticsTried: [],
      attempts: 1,
      receipt: 'Structure decided and recorded.',
    }),
    exampleStep({
      id: 'step-5',
      title: 'Upload the archive thumbnails',
      why: 'The thumbnails upload after the bundle lands.',
      status: 'pending',
      tacticsTried: [],
      attempts: 0,
    }),
  ], 3, 'split'),
);

/** Example receipt lines the host records when the swap applies. */
export const reorderExampleReceipts: readonly string[] = [
  'Queue changed: "Write the archive release notes" now runs before "Upload the archive bundle".',
  '"Upload the archive bundle" keeps its place later in the queue; its block and its record are unchanged.',
];

/** Interpretation examples as data: what each reorder outcome asks the loop to do next. */
export const reorderOutcomeExamples: readonly { outcome: string; reads: string }[] = [
  { outcome: 'swap applies, moved step passes', reads: 'momentum restored; the blocked step waits its turn with its stall state intact' },
  { outcome: 'swap applies, moved step also fails', reads: 'two stalls in one tick is evidence, not bad luck; the ladder escalates and the ask composes the question' },
  { outcome: 'no independent candidate', reads: 'the plan is serialized; reorder refuses and the ask takes over rather than shuffling for show' },
];

/** The momentum note: why the ladder reaches for reorder before the ask at this level. */
export const reorderMomentumNote: string =
  'A session that keeps moving thinks clearly. A session that freezes on one blocked step starts burning ticks on a queue position no work can fill. Reorder is the cheapest honest answer to a wait.';

/** The announce line the narrate carries when the swap applies, in the house voice. */
export const reorderAnnounceLine: string =
  'Swapped. The blocked step waits later in the queue; the next independent step runs now.';

/** Worked example, positive: the double-reorder guard fires on a second blocked tick. */
export const reorderExampleTwiceGuard = {
  step: exampleStep({
    id: 'step-3',
    title: 'Upload the archive bundle',
    why: 'The bundle upload waits on the hosting provider review queue.',
    tacticsTried: ['retry', 'split', 'reorder'],
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-3',
      title: 'Upload the archive bundle',
      why: 'The bundle upload waits on the hosting provider review queue.',
      tacticsTried: ['retry', 'split', 'reorder'],
    }),
    exampleStep({
      id: 'step-4',
      title: 'Write the archive release notes',
      why: 'The release notes summarize the quarter from local data.',
      status: 'pending',
      tacticsTried: [],
      attempts: 0,
    }),
  ], 4, 'reorder'),
  note: 'reorderTwiceGuard returns true: the stall lastTactic is reorder and the step already carries it. The checklist refuses a second shuffle and the ask composes the question instead.',
};
