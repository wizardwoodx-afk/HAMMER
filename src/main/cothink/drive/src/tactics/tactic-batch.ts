/**
 * ----------------------------------------------------------------------------
 *
 * Group the stalled small step with its pending siblings and run one shared pass; one setup, several receipts, momentum preserved.
 *
 */

import type { DriveSession, DriveStep, DriveTactic } from '../types';

/** Display name. */
export const batchName: string = 'Batch the Small Work';

/** What this tactic is for. */
export const batchPurpose: string = 'Runs several small same-shaped steps in one shared pass, so the cost of one setup is paid once instead of per step.';

/** The situation that calls for it. */
export const batchSituation: string = 'The stalled step is small and its failure looks like overhead: setup cost, warm-up, repeated ceremony; and the plan holds pending steps of the same shape.';

/** The action it takes, in prose. */
export const batchAction: string = 'Forms a batch from the stalled step and the pending steps that share its shape, runs one pass over all of them, and writes a separate receipt for each member.';

/** How this tactic fails when tuned badly. */
export const batchFailureMode: string = 'Over-batching turns one failure into several at once; the batch is capped, and any member that fails is retired from the batch on the next tick, never dragged along.';

/** Operator note. */
export const batchNote: string = 'Small steps pay the same setup tax as big ones. Batching is how the tax gets paid once. Receipts stay separate, always.';

/** Why this tactic serves the escalating stall level. */
export const batchLevelRationale: string = 'By the time a stall escalates, the plan has accumulated small siblings; batching converts their shared overhead into the stall cure.';

/** What the tactic refuses to do, as one prose line per refusal. */
export const batchRefusals: readonly string[] = [
  'Never batches a step that has already failed on its own; failed steps retire from batches.',
  'Never writes one receipt for the whole batch; each member gets its own line.',
  'Never grows the batch past the cap, no matter how tempting the shared setup looks.',
  'Never batches steps whose shapes disagree; different verbs, different batch.',
];

// ---------------------------------------------------------------------------
// Registry spec.
// ---------------------------------------------------------------------------

/** Registry spec for this tactic. */
export const batchTactic: DriveTactic = {
  id: 'batch',
  name: 'Batch the Small Work',
  situation: batchSituation,
  action: batchAction,
  limits: batchRefusals,
  level: 'escalating',
  note: batchNote,
  next: (step, session) => batchNext(step, session),
};

// ---------------------------------------------------------------------------
// Batch shaping rules.
// ---------------------------------------------------------------------------

/** The hard cap on batch membership; overhead savings die past this size. */
export const BATCH_CAP = 4;

/** Minimum shape overlap for two steps to share a batch. */
export const BATCH_SHAPE_THRESHOLD = 2;

/** The shape of a step, as the tokens a batch matches on: leading verbs and nouns of the title. */
export interface BatchShape {
  readonly verb: string;
  readonly nouns: readonly string[];
  readonly label: string;
}

/** Words that carry no shape signal when extracting a step's shape. */
const BATCH_NOISE_WORDS: readonly string[] = [
  'the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'step', 'then', 'a', 'an', 'of', 'to', 'on', 'by', 'it', 'all', 'every',
];

/** Lowercase token stream of one prose field. */
function tokensOf(text: string): readonly string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 0 && !BATCH_NOISE_WORDS.includes(token));
}

/** Extract the batch shape of one step: its leading verb and up to three content nouns. */
export function batchShapeOf(step: DriveStep): BatchShape {
  const titleTokens = tokensOf(step.title);
  const verb = titleTokens.length > 0 ? titleTokens[0] : '';
  const nouns = titleTokens.slice(1, 4);
  const label = [verb, ...nouns].join(' ');
  return { verb, nouns, label };
}

/** Shape overlap between two steps: shared verb plus shared nouns. */
export function batchShapeOverlap(a: BatchShape, b: BatchShape): number {
  let overlap = a.verb.length > 0 && a.verb === b.verb ? 1 : 0;
  for (const noun of a.nouns) {
    if (b.nouns.includes(noun)) overlap += 1;
  }
  return overlap;
}

/** True when two steps share a shape strong enough to batch. */
export function batchShapesMatch(a: DriveStep, b: DriveStep): boolean {
  return batchShapeOverlap(batchShapeOf(a), batchShapeOf(b)) >= BATCH_SHAPE_THRESHOLD;
}

/**
 * The batch candidates for one stalled step: pending steps with zero attempts whose shape matches, capped, in plan order.
 * Failed and done steps never join; batching is for work that has not had its chance yet.
 */
export function batchCandidates(step: DriveStep, session: DriveSession): readonly DriveStep[] {
  if (step.attempts > 1) return [];
  const candidates: DriveStep[] = [];
  for (const pending of session.steps) {
    if (candidates.length >= BATCH_CAP - 1) break;
    if (pending.id === step.id) continue;
    if (pending.status !== 'pending') continue;
    if (pending.attempts > 0) continue;
    if (batchShapesMatch(step, pending)) candidates.push(pending);
  }
  return candidates;
}

/** The structured plan one batch produces. */
export interface BatchPlan {
  readonly tacticId: string;
  readonly stepId: string;
  readonly memberIds: readonly string[];
  readonly memberTitles: readonly string[];
  readonly shape: string;
  readonly receiptsNote: string;
}

/** Build the full batch plan for one stalled step. Pure. */
export function batchPlanFor(step: DriveStep, session: DriveSession): BatchPlan {
  const members = batchCandidates(step, session);
  const shape = batchShapeOf(step);
  return {
    tacticId: batchTactic.id,
    stepId: step.id,
    memberIds: [step.id, ...members.map((member) => member.id)],
    memberTitles: [step.title, ...members.map((member) => member.title)],
    shape: shape.label,
    receiptsNote: 'One pass, separate receipts: every member gets its own done-or-failed line.',
  };
}

/** The next-step description the tactic spec returns. */
export function batchNext(step: DriveStep, session: DriveSession): string {
  const plan = batchPlanFor(step, session);
  const others = plan.memberTitles.slice(1);
  if (others.length === 0) {
    return `No same-shaped pending work to batch with "${step.title}"; the stall moves to the next tactic instead of batching alone.`;
  }
  return `Batch "${step.title}" with ${others.map((title) => `"${title}"`).join(', ')}: one shared setup, one pass over all ${plan.memberIds.length}, separate receipts per member.`;
}

/** True when the step is in a state a batch can serve: active, small, not yet failed twice. */
export function batchEligible(step: DriveStep, session: DriveSession): boolean {
  if (step.status !== 'active' && step.status !== 'failed') return false;
  if (step.attempts > 1) return false;
  return batchCandidates(step, session).length > 0;
}

/** The one-line journal entry for the batch. */
export function batchLedgerLine(step: DriveStep, session: DriveSession): string {
  const plan = batchPlanFor(step, session);
  return `${plan.tacticId}(${plan.memberIds.length} members, shape "${plan.shape}") on ${step.id}: ${plan.receiptsNote}`;
}

/** Pre-batch checklist, in order. */
export function batchChecklist(step: DriveStep, session: DriveSession): readonly string[] {
  const plan = batchPlanFor(step, session);
  return [
    `Shape: every member shares the "${plan.shape}" shape within the threshold of ${BATCH_SHAPE_THRESHOLD}.`,
    `Cap: the batch holds at most ${BATCH_CAP} members; the rest wait for the next batch.`,
    `Receipts: ${plan.receiptsNote}`,
    `Failure rule: any member that fails is retired from the batch on the next tick and handled alone.`,
    `No silent absorption: the pass receipt lists every member by id, so nothing vanishes into the batch.`,
  ];
}

/** Prose operating point for hosts and dashboards. */
export function batchDescribe(): string {
  return `${batchName}: escalating level; batches of up to ${BATCH_CAP} same-shaped pending steps; one setup, one pass, one receipt per member.`;
}

/** Contrast line for the tactic ladder documentation. */
export function batchContrastWithSplit(): string {
  return 'Batch multiplies the unit of work per pass; split divides one unit into two. Batch is for many small same-shaped jobs; split is for one job doing double duty.';
}

/** Cases where a batch is the wrong tool, as prose; hosts show this next to the tactic. */
export const batchWhenNotToBatch: readonly string[] = [
  'The members are big enough that one failure would waste the whole shared pass.',
  'The members look alike but differ in a gate: one is sealed, one is not.',
  'The stalled step already failed twice; its problem is not overhead.',
  'The plan holds fewer than two same-shaped pending steps; there is nothing to share the setup with.',
];

/** One member record in the batch ledger; separate receipts, shared setup. */
export interface BatchMemberRecord {
  readonly memberId: string;
  readonly position: number;
  readonly total: number;
  readonly receipt: string;
}

/** The per-member receipt the pass writes; position and total make the batch readable after the fact. */
export function batchMemberReceipt(member: DriveStep, position: number, total: number, passed: boolean): BatchMemberRecord {
  const verdict = passed ? 'Step done' : 'Step failed';
  return {
    memberId: member.id,
    position,
    total,
    receipt: `${verdict}: ${member.title}. Batch pass ${position} of ${total}; shared setup recorded.`,
  };
}

/** The shared-setup line the pass records once, not per member. */
export function batchSetupLine(step: DriveStep, session: DriveSession): string {
  const plan = batchPlanFor(step, session);
  return `Batch setup for shape "${plan.shape}": recorded once for ${plan.memberIds.length} members, listed by id in the pass receipt.`;
}

/** The retire line when one member fails inside an otherwise moving batch. */
export function batchRetireLine(member: DriveStep): string {
  return `"${member.title}" is retired from the batch: it failed inside the pass and will be handled alone on the next tick, with its own stall state.`;
}

/** Coverage audit: how many distinct shapes the plan holds, for hosts tuning batch use. */
export function batchShapeCoverage(steps: readonly DriveStep[]): readonly { shape: string; members: number }[] {
  const shapes: { shape: string; members: number }[] = [];
  for (const step of steps) {
    const label = batchShapeOf(step).label;
    const found = shapes.find((entry) => entry.shape === label);
    if (found === undefined) shapes.push({ shape: label, members: 1 });
    else found.members += 1;
  }
  return shapes;
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_NOW = 1_737_679_200_000;

function exampleStep(overrides: Partial<DriveStep> & Pick<DriveStep, 'id' | 'title' | 'why'>): DriveStep {
  return {
    status: 'active',
    tacticsTried: ['retry', 'split', 'reroute', 'simplify'],
    attempts: 2,
    receipt: '',
    ...overrides,
  };
}

function exampleSession(steps: readonly DriveStep[], stallAttempts: number, lastTactic: string): DriveSession {
  return {
    id: 'goal-ex-batch',
    goal: 'Archive the per-project changelog entries.',
    label: 'changelog archive',
    status: 'running',
    scope: 'The local archive directory only.',
    criteria: [],
    steps,
    activeStepId: steps[0].id,
    stall: { level: 'escalating', attempts: stallAttempts, lastTactic },
    checkpoints: [],
    openedAt: EXAMPLE_NOW - 14_000_000,
    lastActedAt: EXAMPLE_NOW - 480_000,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

/** Worked example, positive: three same-shaped render steps with shared setup cost. */
export const batchExampleRender = {
  step: exampleStep({
    id: 'step-5',
    title: 'Render the changelog for the editor project',
    why: 'Each archived changelog renders through the same local build.',
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-5',
      title: 'Render the changelog for the editor project',
      why: 'Each archived changelog renders through the same local build.',
    }),
    exampleStep({
      id: 'step-6',
      title: 'Render the changelog for the tracker project',
      why: 'Each archived changelog renders through the same local build.',
      status: 'pending',
      tacticsTried: [],
      attempts: 0,
    }),
    exampleStep({
      id: 'step-7',
      title: 'Render the changelog for the shell project',
      why: 'Each archived changelog renders through the same local build.',
      status: 'pending',
      tacticsTried: [],
      attempts: 0,
    }),
    exampleStep({
      id: 'step-8',
      title: 'Summarize the archive totals',
      why: 'The archive closes with a summary line.',
      status: 'pending',
      tacticsTried: [],
      attempts: 0,
    }),
  ], 3, 'simplify'),
  note: 'Steps 6 and 7 match the render shape; step 8 does not and stays out. batchNext reads: Batch "Render the changelog for the editor project" with "Render the changelog for the tracker project", "Render the changelog for the shell project": one shared setup, one pass over all 3, separate receipts per member.',
};

/** Worked example, positive: a stalled copy step whose siblings pay the same warm-up. */
export const batchExampleCopy = {
  step: exampleStep({
    id: 'step-2',
    title: 'Copy the archive index into the vault folder',
    why: 'Every archive artifact copies into the vault folder through the same sealed check.',
    attempts: 2,
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-2',
      title: 'Copy the archive index into the vault folder',
      why: 'Every archive artifact copies into the vault folder through the same sealed check.',
    }),
    exampleStep({
      id: 'step-3',
      title: 'Copy the archive cover into the vault folder',
      why: 'Every archive artifact copies into the vault folder through the same sealed check.',
      status: 'pending',
      tacticsTried: [],
      attempts: 0,
    }),
  ], 2, 'simplify'),
  note: 'Two members, one setup; the sealed check runs once per pass instead of once per artifact, and each copy still gets its own receipt line.',
};

/** Worked example, positive: the cap holds when more candidates want in. */
export const batchExampleCap = {
  step: exampleStep({
    id: 'step-1',
    title: 'Render the changelog for the hub project',
    why: 'Each archived changelog renders through the same local build.',
    attempts: 2,
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-1',
      title: 'Render the changelog for the hub project',
      why: 'Each archived changelog renders through the same local build.',
    }),
    exampleStep({
      id: 'step-2',
      title: 'Render the changelog for the editor project',
      why: 'Each archived changelog renders through the same local build.',
      status: 'pending',
      tacticsTried: [],
      attempts: 0,
    }),
    exampleStep({
      id: 'step-3',
      title: 'Render the changelog for the tracker project',
      why: 'Each archived changelog renders through the same local build.',
      status: 'pending',
      tacticsTried: [],
      attempts: 0,
    }),
    exampleStep({
      id: 'step-4',
      title: 'Render the changelog for the shell project',
      why: 'Each archived changelog renders through the same local build.',
      status: 'pending',
      tacticsTried: [],
      attempts: 0,
    }),
    exampleStep({
      id: 'step-5',
      title: 'Render the changelog for the docs project',
      why: 'Each archived changelog renders through the same local build.',
      status: 'pending',
      tacticsTried: [],
      attempts: 0,
    }),
  ], 3, 'simplify'),
  note: 'Four same-shaped candidates want in but the cap is 4 members total, so the batch takes the first three and step-5 waits for the next batch. No cap exception, no matter how shared the setup looks.',
};

/** Example member receipts for the cap batch, as the pass writes them. */
export const batchExampleCapReceipts: readonly string[] = [
  batchMemberReceipt(
    exampleStep({ id: 'step-1', title: 'Render the changelog for the hub project', why: 'Shared build.' }),
    1,
    4,
    true,
  ).receipt,
  batchMemberReceipt(
    exampleStep({ id: 'step-2', title: 'Render the changelog for the editor project', why: 'Shared build.' }),
    2,
    4,
    true,
  ).receipt,
];

/** Worked example, negative: a stalled step with no same-shaped siblings. */
export const batchExampleNegative = {
  step: exampleStep({
    id: 'step-9',
    title: 'Translate the changelog headlines',
    why: 'The archive carries headlines in two languages.',
    attempts: 2,
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-9',
      title: 'Translate the changelog headlines',
      why: 'The archive carries headlines in two languages.',
    }),
    exampleStep({
      id: 'step-10',
      title: 'Render the changelog for the shell project',
      why: 'Each archived changelog renders through the same local build.',
      status: 'pending',
      tacticsTried: [],
      attempts: 0,
    }),
  ], 3, 'simplify'),
  note: 'The only pending sibling has a different shape; batchNext refuses the batch and says so, and the ladder offers reorder instead.',
};

/** Example receipt lines the host records when the batch pass lands. */
export const batchExampleReceipts: readonly string[] = [
  'Step done: Render the changelog for the editor project. Batch pass 1 of 3, shared setup recorded.',
  'Step done: Render the changelog for the tracker project. Batch pass 2 of 3, shared setup recorded.',
  'Step failed: Render the changelog for the shell project. Batch pass 3 of 3; retired from the batch; handled alone next tick.',
];

/** Interpretation examples as data: what each batch outcome asks the loop to do next. */
export const batchOutcomeExamples: readonly { outcome: string; reads: string }[] = [
  { outcome: 'every member passes', reads: 'complete all members; the shared setup is recorded once in the batch ledger line' },
  { outcome: 'one member fails', reads: 'that member retires from the batch and is handled alone; the rest of the batch is unaffected' },
  { outcome: 'no same-shaped pending work', reads: 'the batch refuses politely and the ladder offers the next tactic; batching alone is not a thing' },
];
