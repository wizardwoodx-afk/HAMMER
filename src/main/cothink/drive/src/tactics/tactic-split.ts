/**
 * ----------------------------------------------------------------------------
 *
 * Some stalled steps are two steps wearing one title; the split tactic finds the natural cut and makes the halves honest.
 *
 */

import type { DriveSession, DriveStep, DriveTactic } from '../types';

/** Display name. */
export const splitName: string = 'Split the Step';

/** What this tactic is for. */
export const splitPurpose: string = 'Takes a failed step and cuts it into two smaller steps at the natural seam, so each half can pass or fail on its own record.';

/** The situation that calls for it. */
export const splitSituation: string = 'A step keeps failing in the middle, or its title contains two verbs, or every narrowed retry dies at the same stage; the step is doing two jobs.';

/** The action it takes, in prose. */
export const splitAction: string = 'Proposes two replacement steps with one cut between them: the first half ends at a checkable state, the second half starts from it.';

/** How this tactic fails when tuned badly. */
export const splitFailureMode: string = 'Cutting at a random line produces two steps that each fail alone; the cut has to land where a checkable state exists, or the split just doubles the failure.';

/** Operator note. */
export const splitNote: string = 'A split is honest only if the union of the halves still covers the whole original step; nothing is dropped, and no criterion moves.';

/** Why this tactic serves the escalating stall level. */
export const splitLevelRationale: string = 'Escalation means the cheap fix failed; reshaping the step is the first expensive fix worth trying, and it usually beats rerouting.';

/** What the tactic refuses to do, as one prose line per refusal. */
export const splitRefusals: readonly string[] = [
  'Never drops half the work and calls the remainder the step.',
  'Never moves a criterion; the goal is verified by the same set as before.',
  'Never splits a step that is already done or skipped.',
  'Never cuts without naming the checkable state at the seam.',
];

// ---------------------------------------------------------------------------
// Registry spec.
// ---------------------------------------------------------------------------

/** Registry spec for this tactic. */
export const splitTactic: DriveTactic = {
  id: 'split',
  name: 'Split the Step',
  situation: splitSituation,
  action: splitAction,
  limits: splitRefusals,
  level: 'escalating',
  note: splitNote,
  next: (step, session) => splitNext(step, session),
};

// ---------------------------------------------------------------------------
// Split-point catalog.
// ---------------------------------------------------------------------------

/** One place a step can be cut, with the prose signal that picks it. */
export interface SplitPointEntry {
  readonly id: string;
  readonly label: string;
  /** Lowercase keywords in the step title or why that call for this cut. */
  readonly signals: readonly string[];
  /** What the first half does, as one concrete instruction. */
  readonly firstHalf: string;
  /** What the second half does, as one concrete instruction. */
  readonly secondHalf: string;
  /** The checkable state the first half must reach before the second starts. */
  readonly checkableState: string;
  readonly note: string;
}

/** The split-point catalog, ordered by how often each cut lands in practice. */
export const SPLIT_POINTS: readonly SplitPointEntry[] = [
  {
    id: 'gather-then-process',
    label: 'Gather, then process',
    signals: ['gather', 'collect', 'read', 'import', 'ingest', 'fetch'],
    firstHalf: 'Gather the inputs and record exactly what arrived.',
    secondHalf: 'Process the recorded inputs only.',
    checkableState: 'A complete, named set of inputs exists before any processing starts.',
    note: 'Mixed gather-and-process steps fail halfway through a batch and lose the argument about which half broke.',
  },
  {
    id: 'prepare-then-apply',
    label: 'Prepare, then apply',
    signals: ['deploy', 'publish', 'migrate', 'release', 'rollout'],
    firstHalf: 'Prepare everything the change needs and stage it where the change will read it.',
    secondHalf: 'Apply the change from the staged state.',
    checkableState: 'The staged state is complete and inspectable before anything mutates.',
    note: 'Preparation is reversible; application may not be, so the cut keeps the risky half small.',
  },
  {
    id: 'produce-then-convert',
    label: 'Produce, then convert',
    signals: ['generate', 'export', 'render', 'convert', 'format'],
    firstHalf: 'Produce the raw result in whatever shape comes out naturally.',
    secondHalf: 'Convert the raw result into the required shape.',
    checkableState: 'The raw result exists as a file or value the second half can re-read.',
    note: 'Conversion bugs then fail on their own instead of corrupting the production run.',
  },
  {
    id: 'do-then-verify',
    label: 'Do, then verify',
    signals: ['prove', 'ensure', 'confirm', 'check', 'validate'],
    firstHalf: 'Do the work the step claims.',
    secondHalf: 'Verify the claim against the criteria in a separate pass.',
    checkableState: 'The work has a receipt the verification pass can read.',
    note: 'Steps that do and prove in one pass hide their own failures.',
  },
  {
    id: 'mine-then-theirs',
    label: 'My side, then theirs',
    signals: ['coordinate', 'request', 'send', 'wait for', 'handoff'],
    firstHalf: 'Complete everything on this side of the exchange.',
    secondHalf: 'Handle the other side once it answers.',
    checkableState: 'This side owes nothing before the exchange can happen.',
    note: 'Waiting on an outside answer is not work; mixing it with work hides dead time.',
  },
  {
    id: 'first-batch-then-rest',
    label: 'First batch, then the rest',
    signals: ['all', 'every', 'batch', 'bulk', 'each'],
    firstHalf: 'Run the step on the first small batch and record the shape of the result.',
    secondHalf: 'Run the same pass on the remaining batches.',
    checkableState: 'The first batch result is inspected and the shape holds.',
    note: 'Volume failures and shape failures look identical until the first batch is isolated.',
  },
  {
    id: 'local-then-wider',
    label: 'Local, then wider',
    signals: ['environment', 'machine', 'host', 'remote', 'cluster'],
    firstHalf: 'Make the step pass on one local target.',
    secondHalf: 'Repeat it across the wider set.',
    checkableState: 'One target passes with its receipt recorded.',
    note: 'Environment spread multiplies every bug; one clean target is worth more than five half-tested ones.',
  },
  {
    id: 'input-then-output',
    label: 'Input side, then output side',
    signals: ['parse', 'transform', 'map', 'normalize', 'clean'],
    firstHalf: 'Normalize the input to one agreed shape and store it.',
    secondHalf: 'Transform the stored shape into the output.',
    checkableState: 'The normalized input validates on its own.',
    note: 'Most transform failures are input failures in disguise.',
  },
  {
    id: 'structure-then-style',
    label: 'Structure, then style',
    signals: ['page', 'document', 'layout', 'report', 'draft'],
    firstHalf: 'Build the structure with placeholder text where style will go.',
    secondHalf: 'Apply the styling and final wording.',
    checkableState: 'The structure reads correctly with placeholders in place.',
    note: 'Style failures and structure failures need different fixes; separating them halves the rework.',
  },
  {
    id: 'select-then-act',
    label: 'Select, then act',
    signals: ['pick', 'choose', 'find', 'locate', 'identify'],
    firstHalf: 'Select the targets and record why each one qualified.',
    secondHalf: 'Act on the recorded selection.',
    checkableState: 'The selection is complete and reviewable before any action fires.',
    note: 'A bad selection and a bad action are different bugs; one pass makes them share a receipt.',
  },
];

/** Derived count for registries and dashboards. */
export const SPLIT_POINT_COUNT: number = SPLIT_POINTS.length;

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------

/** Words that carry no signal when matching step prose against the catalog. */
const SPLIT_NOISE_WORDS: readonly string[] = [
  'the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'step', 'then', 'a', 'an', 'of', 'to', 'on', 'by', 'it',
];

/** Lowercase token stream of one prose field. */
function tokensOf(text: string): readonly string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 0 && !SPLIT_NOISE_WORDS.includes(token));
}

/** Score one split point against the step prose: signal keyword hits. */
export function splitPointScore(entry: SplitPointEntry, step: DriveStep): number {
  const haystack = [...tokensOf(step.title), ...tokensOf(step.why)];
  let hits = 0;
  for (const signal of entry.signals) {
    if (haystack.includes(signal)) hits += 1;
  }
  return hits;
}

/**
 * Pick the split point for a failed step.
 * Highest keyword score wins; ties and zero-score cases fall back to the first catalog entry, which is the most common cut in practice.
 */
export function splitPointFor(step: DriveStep, session: DriveSession): SplitPointEntry {
  let best: SplitPointEntry | null = null;
  let bestScore = 0;
  for (const entry of SPLIT_POINTS) {
    const score = splitPointScore(entry, step);
    if (score > bestScore) {
      best = entry;
      bestScore = score;
    }
  }
  if (best !== null && bestScore > 0) return best;
  return SPLIT_POINTS[0];
}

/** The structured plan one split produces; hosts can journal this as data. */
export interface SplitPlan {
  readonly tacticId: string;
  readonly stepId: string;
  readonly splitPointId: string;
  readonly firstStep: { readonly title: string; readonly why: string };
  readonly secondStep: { readonly title: string; readonly why: string };
  readonly checkableState: string;
}

/** Build the full split plan for one failed step. Pure. */
export function splitPlanFor(step: DriveStep, session: DriveSession): SplitPlan {
  const cut = splitPointFor(step, session);
  const base = step.title.replace(/\.$/, '');
  return {
    tacticId: splitTactic.id,
    stepId: step.id,
    splitPointId: cut.id,
    firstStep: { title: `${base} (first half)`, why: cut.firstHalf },
    secondStep: { title: `${base} (second half)`, why: cut.secondHalf },
    checkableState: cut.checkableState,
  };
}

/** The next-step description the tactic spec returns. */
export function splitNext(step: DriveStep, session: DriveSession): string {
  const plan = splitPlanFor(step, session);
  return `Split "${step.title}" at the ${plan.splitPointId} cut: first, ${plan.firstStep.why.toLowerCase()} Then, ${plan.secondStep.why.toLowerCase()} The first half ends only at a checkable state: ${plan.checkableState}`;
}

/** True when the step is in a state a split can serve: active or failed, never done or skipped. */
export function splitEligible(step: DriveStep): boolean {
  return step.status === 'active' || step.status === 'failed';
}

/** The coverage check: the halves must still answer the original step's claim. */
export function splitCoversOriginal(step: DriveStep, plan: SplitPlan): boolean {
  const originalTokens = new Set([...tokensOf(step.title), ...tokensOf(step.why)]);
  const halfTokens = [
    ...tokensOf(plan.firstStep.why),
    ...tokensOf(plan.secondStep.why),
  ];
  const named = halfTokens.filter((token) => originalTokens.has(token));
  return named.length >= Math.min(2, originalTokens.size);
}

/** Pre-split checklist: what the host confirms before replacing one step with two. */
export function splitChecklist(step: DriveStep, session: DriveSession): readonly string[] {
  const plan = splitPlanFor(step, session);
  return [
    `Cut: ${plan.splitPointId} (${splitPointFor(step, session).label}).`,
    `First half: ${plan.firstStep.why}`,
    `Second half: ${plan.secondStep.why}`,
    `Checkable state between them: ${plan.checkableState}`,
    `Coverage: the two halves still answer the original claim of "${step.title}".`,
    `Criteria: unchanged; the same set verifies the goal as before the split.`,
  ];
}

/** The one-line journal entry for this reshaping. */
export function splitLedgerLine(step: DriveStep, session: DriveSession): string {
  const plan = splitPlanFor(step, session);
  return `${plan.tacticId}(${plan.splitPointId}) on ${step.id}: one step becomes two at the ${plan.splitPointId} cut`;
}

/** The two replacement titles, in order, ready for the host to register. */
export function splitNextStepTitles(step: DriveStep, session: DriveSession): readonly [string, string] {
  const plan = splitPlanFor(step, session);
  return [plan.firstStep.title, plan.secondStep.title];
}

/** What the narrate carries when the split also fails to move the goal. */
export function splitEscalationNote(step: DriveStep): string {
  return `Split already ran on "${step.title}" and the goal did not move. The ladder continues below split; the ambition itself is next in question.`;
}

/** Prose operating point for hosts and dashboards. */
export function splitDescribe(): string {
  return `${splitName}: escalating level; cut a failing step at ${SPLIT_POINT_COUNT} cataloged split points; the cut must land on a checkable state.`;
}

/** Contrast line for the tactic ladder documentation. */
export function splitContrastWithSimplify(): string {
  return 'Split keeps the ambition and shrinks the unit of work; simplify keeps the unit of work and shrinks the ambition. A failing whole wants split; an oversized ask wants simplify.';
}

/** Cases where a split is the wrong tool, as prose; hosts can show this next to the tactic. */
export const splitWhenNotToSplit: readonly string[] = [
  'The step is one claim about one value; there is no checkable state between halves.',
  'The step already failed after a split; a second split turns one plan into four stubs.',
  'The failure is environmental and every half would fail the same way; reroute first.',
  'The step is pending with zero attempts; give the first pass a chance before reshaping.',
];

/** Coverage audit: which split points are reachable by prose signal across a plan. */
export function splitPointCoverage(steps: readonly DriveStep[]): readonly { splitPointId: string; signalReachable: boolean }[] {
  return SPLIT_POINTS.map((entry) => ({
    splitPointId: entry.id,
    signalReachable: steps.some((step) => splitPointScore(entry, step) > 0),
  }));
}

/** The receipt text the host records when the split is applied, before either half runs. */
export function splitReceiptFor(step: DriveStep, session: DriveSession): string {
  const plan = splitPlanFor(step, session);
  return `Split applied on ${step.id}: "${plan.firstStep.title}" and "${plan.secondStep.title}" replace the original; checkable state at the cut: ${plan.checkableState}`;
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_NOW = 1_737_679_200_000;

function exampleStep(overrides: Partial<DriveStep> & Pick<DriveStep, 'id' | 'title' | 'why'>): DriveStep {
  return {
    status: 'active',
    tacticsTried: ['retry'],
    attempts: 2,
    receipt: '',
    ...overrides,
  };
}

function exampleSession(steps: readonly DriveStep[], stallAttempts: number, lastTactic: string): DriveSession {
  return {
    id: 'goal-ex-split',
    goal: 'Publish the monthly metrics digest.',
    label: 'metrics digest',
    status: 'running',
    scope: 'Local repo, local data, and the digest page only.',
    criteria: [],
    steps,
    activeStepId: steps[0].id,
    stall: { level: 'escalating', attempts: stallAttempts, lastTactic },
    checkpoints: [],
    openedAt: EXAMPLE_NOW - 7_200_000,
    lastActedAt: EXAMPLE_NOW - 300_000,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

/** Worked example, positive: an ingest step that fails halfway through batches. */
export const splitExampleIngest = {
  step: exampleStep({
    id: 'step-2',
    title: 'Gather and normalize the usage logs',
    why: 'The digest reads the usage logs gathered from every workspace.',
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-2',
      title: 'Gather and normalize the usage logs',
      why: 'The digest reads the usage logs gathered from every workspace.',
    }),
  ], 2, 'retry'),
  note: 'The "gather" signal lands gather-then-process; splitNext reads: Split "Gather and normalize the usage logs" at the gather-then-process cut: first, gather the inputs and record exactly what arrived. Then, process the recorded inputs only. The first half ends only at a checkable state.',
};

/** Worked example, positive: a publish step where the risky half should stay small. */
export const splitExamplePublish = {
  step: exampleStep({
    id: 'step-6',
    title: 'Publish the digest to the local site',
    why: 'Publishing stages the digest and applies it to the local site in one pass.',
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-6',
      title: 'Publish the digest to the local site',
      why: 'Publishing stages the digest and applies it to the local site in one pass.',
    }),
  ], 3, 'retry'),
  note: 'The "publish" signal lands prepare-then-apply; the cut keeps the irreversible half small and inspectable before it runs.',
};

/** Worked example, positive: a prove step that hides its own failures. */
export const splitExampleDoThenVerify = {
  step: exampleStep({
    id: 'step-4',
    title: 'Apply and confirm the rename map',
    why: 'The rename map applies to every tracked file and confirms the result in one pass.',
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-4',
      title: 'Apply and confirm the rename map',
      why: 'The rename map applies to every tracked file and confirms the result in one pass.',
    }),
  ], 2, 'retry'),
  note: 'The "confirm" signal lands do-then-verify; the verification pass reads the receipt from the work pass instead of trusting it.',
};

/** Worked example, negative: a step that fails as one indivisible claim. */
export const splitExampleNegative = {
  step: exampleStep({
    id: 'step-9',
    title: 'Confirm the checksum of the archive',
    why: 'The archive checksum is one value and one comparison.',
    tacticsTried: ['retry'],
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-9',
      title: 'Confirm the checksum of the archive',
      why: 'The archive checksum is one value and one comparison.',
    }),
  ], 2, 'retry'),
  note: 'One value and one comparison has no checkable state between halves; any cut is arbitrary. That shape calls for rerouteTactic or simplifyTactic, not split.',
};

/** Example receipt line the host records when the two halves both pass. */
export const splitExampleReceipt: string =
  'Step done: Gather and normalize the usage logs. Split at gather-then-process; both halves passed on their own record; criteria unchanged.';

/** Interpretation examples as data: what each split outcome asks the loop to do next. */
export const splitOutcomeExamples: readonly { outcome: string; reads: string }[] = [
  { outcome: 'first half passes, second half fails', reads: 'the stall stays on the second half; the ladder continues from the same level with split already tried' },
  { outcome: 'first half fails', reads: 'the cut was wrong or the work was bigger than the title claimed; reroute or simplify is the better next move' },
  { outcome: 'both halves pass', reads: 'complete both replacement steps and re-verify the same criteria set' },
];

/** Naming convention the host follows when registering the two replacement steps. */
export const splitNamingRule: string =
  'First half keeps the original title with "(first half)" appended; second half the same with "(second half)". The original step is marked failed with the split receipt, never deleted.';

/** What the split never touches: the goal text, the scope line, and the criteria set. */
export const splitUntouched: readonly string[] = [
  'The goal text stays exactly as the user stated it.',
  'The scope line stays exactly as the session opened with.',
  'The criteria set stays the same size with the same critical flags.',
];
