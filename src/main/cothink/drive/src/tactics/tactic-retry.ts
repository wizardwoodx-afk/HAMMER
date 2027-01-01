/**
 * ----------------------------------------------------------------------------
 *
 * The first answer to a stalled step is the same step with less surface, not the same surface with more force.
 *
 */

import type { DriveSession, DriveStep, DriveTactic } from '../types';

/** Display name. */
export const retryName: string = 'Narrow Retry';

/** What this tactic is for. */
export const retryPurpose: string = 'Gives a stalled step a second attempt with the surface area reduced instead of the effort increased.';

/** The situation that calls for it. */
export const retrySituation: string = 'A step failed on an early pass for reasons that look incidental: a loose input, a broad assertion, a flaky dependency, an unbounded wait.';

/** The action it takes, in prose. */
export const retryAction: string = 'Re-runs the step with one dimension narrowed: fewer inputs, one assertion, a bounded wait, a dry run, or a single sample.';

/** How this tactic fails when tuned badly. */
export const retryFailureMode: string = 'Narrowing the wrong dimension hides the failure instead of removing it; the retry passes while the goal stays unmet, and the session only discovers that at verification.';

/** Operator note. */
export const retryNote: string = 'The first answer to a stall is the same step with less surface. Escalate only when the narrowed pass also fails.';

/** Why this tactic serves the first stall level. */
export const retryLevelRationale: string = 'Most stalls die here. Spending a split or a reroute on a loose input is paying for surgery on a paper cut.';

/** What the tactic refuses to do, as one prose line per refusal. */
export const retryRefusals: readonly string[] = [
  'Never narrows past what a criterion demands; the goal stays whole.',
  'Never retries a step the session has already marked done.',
  'Never raises force instead of reducing surface: bigger timeouts and more attempts per pass are not narrowing.',
  'Never narrows silently; the scope line names what changed between attempts.',
];

// ---------------------------------------------------------------------------
// Registry spec.
// ---------------------------------------------------------------------------

/** Registry spec for this tactic. */
export const retryTactic: DriveTactic = {
  id: 'retry',
  name: 'Narrow Retry',
  situation: retrySituation,
  action: retryAction,
  limits: retryRefusals,
  level: 'first',
  note: retryNote,
  next: (step, session) => retryNext(step, session),
};

// ---------------------------------------------------------------------------
// Narrowing catalog.
// ---------------------------------------------------------------------------

/** One way to narrow a retry, with the prose signal that picks it. */
export interface RetryNarrowingEntry {
  readonly id: string;
  readonly label: string;
  /** Lowercase keywords in the step title or why that call for this narrowing. */
  readonly signals: readonly string[];
  /** What gets narrowed, as one concrete instruction. */
  readonly narrowHow: string;
  /** The kept test: what still has to hold after the narrowed pass. */
  readonly keepTest: string;
  readonly note: string;
}

/** The narrowing catalog, ordered by how often each one lands in practice. */
export const RETRY_NARROWINGS: readonly RetryNarrowingEntry[] = [
  {
    id: 'pin-inputs',
    label: 'Pin the inputs',
    signals: ['install', 'setup', 'configure', 'environment', 'dependency'],
    narrowHow: 'Fix every free variable to one concrete value and rerun against exactly that.',
    keepTest: 'The step still passes with the pinned values recorded in the receipt.',
    note: 'Loose inputs are the most common first-pass failure.',
  },
  {
    id: 'smaller-sample',
    label: 'One sample only',
    signals: ['test', 'batch', 'scan', 'process', 'convert', 'index'],
    narrowHow: 'Run the step on a single file, row, or page before any full pass.',
    keepTest: 'The one-sample pass proves the shape the full pass will follow.',
    note: 'One sample proves the shape; the rest is volume.',
  },
  {
    id: 'single-assertion',
    label: 'One assertion',
    signals: ['verify', 'check', 'confirm', 'validate', 'review'],
    narrowHow: 'Retry against a single criterion instead of the full set, then widen back on the next tick.',
    keepTest: 'The kept assertion is one the session lists as critical.',
    note: 'A broad assertion fails as a block; one assertion localizes it.',
  },
  {
    id: 'dry-run-first',
    label: 'Dry run first',
    signals: ['deploy', 'publish', 'migrate', 'write', 'apply'],
    narrowHow: 'Run the step with side effects disabled and inspect what would change before doing it.',
    keepTest: 'The dry run diff matches what the step receipt claims.',
    note: 'A dry run converts a mystery into a diff.',
  },
  {
    id: 'bounded-wait',
    label: 'Bound the wait',
    signals: ['download', 'wait', 'load', 'render', 'poll'],
    narrowHow: 'Retry with a hard timeout and treat the timeout itself as a result, not a failure to hide.',
    keepTest: 'The timeout value is written into the receipt.',
    note: 'Unbounded retries are how stalls hide.',
  },
  {
    id: 'isolate-dependency',
    label: 'Isolate the dependency',
    signals: ['api', 'service', 'network', 'fetch', 'endpoint'],
    narrowHow: 'Stand in a fixed response for the moving dependency and retry against the stand-in.',
    keepTest: 'A pass against the stand-in localizes the failure outside the step.',
    note: 'If the step passes against a stand-in, the failure lives elsewhere and the next tick knows where to look.',
  },
  {
    id: 'verbose-capture',
    label: 'Capture more signal',
    signals: ['build', 'compile', 'lint', 'parse'],
    narrowHow: 'Retry with full output captured; the first pass may have dropped the actual reason.',
    keepTest: 'The captured output names the stage that broke.',
    note: 'Cheaper than guessing.',
  },
  {
    id: 'clean-slate',
    label: 'Clean slate',
    signals: ['cache', 'state', 'resume', 'sync'],
    narrowHow: 'Clear the partial state this step produced and start the step from zero.',
    keepTest: 'Nothing from the failed pass is reused without re-deriving it.',
    note: 'Half-finished state poisons the second attempt.',
  },
  {
    id: 'one-command',
    label: 'One command',
    signals: ['run', 'execute', 'script', 'launch'],
    narrowHow: 'Collapse the step to its single core command and retry that alone.',
    keepTest: 'The core command is named in the receipt with its exit code.',
    note: 'Multi-command steps fail in the middle; the core may be fine.',
  },
  {
    id: 'same-path-slower',
    label: 'Same path, more checkpoints',
    signals: ['pipeline', 'chain', 'sequence', 'workflow'],
    narrowHow: 'Retry the same route with a check between every stage.',
    keepTest: 'The stage that breaks is named in the receipt.',
    note: 'Locates the stage that actually breaks without changing the route.',
  },
  {
    id: 'narrow-scope',
    label: 'One target',
    signals: ['all', 'every', 'each', 'batch of'],
    narrowHow: 'Retry against one named target instead of the whole set the title claims.',
    keepTest: 'The target is named in the receipt, and the rest of the set is still owed.',
    note: 'Words like "all" and "every" in a failing title are a hint, not a contract.',
  },
  {
    id: 'fixed-viewport',
    label: 'Fixed context',
    signals: ['page', 'browser', 'window', 'screen', 'read'],
    narrowHow: 'Retry inside one fixed context: same page state, same window size, same starting URL.',
    keepTest: 'The context values are recorded so the result is reproducible.',
    note: 'Moving context makes every failure look flaky.',
  },
];

/** Derived count for registries and dashboards. */
export const RETRY_NARROWING_COUNT: number = RETRY_NARROWINGS.length;

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------

/** Words that carry no signal when matching step prose against the catalog. */
const RETRY_NOISE_WORDS: readonly string[] = [
  'the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'step', 'then', 'a', 'an', 'of', 'to', 'on', 'by',
];

/** Lowercase token stream of one prose field. */
function tokensOf(text: string): readonly string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 0 && !RETRY_NOISE_WORDS.includes(token));
}

/** Score one narrowing against the step prose: signal keyword hits. */
export function retryNarrowingScore(entry: RetryNarrowingEntry, step: DriveStep): number {
  const haystack = [...tokensOf(step.title), ...tokensOf(step.why)];
  let hits = 0;
  for (const signal of entry.signals) {
    if (haystack.includes(signal)) hits += 1;
  }
  return hits;
}

/**
 * Pick the narrowing for a stalled step.
 * Highest keyword score wins; ties and zero-score cases rotate deterministically with the attempt count, so two ticks never pick the same blind narrowing twice in a row.
 */
export function retryNarrowFor(step: DriveStep, session: DriveSession): RetryNarrowingEntry {
  let best: RetryNarrowingEntry | null = null;
  let bestScore = 0;
  for (const entry of RETRY_NARROWINGS) {
    const score = retryNarrowingScore(entry, step);
    if (score > bestScore) {
      best = entry;
      bestScore = score;
    }
  }
  if (best !== null && bestScore > 0) return best;
  const offset = Math.max(0, step.attempts) % RETRY_NARROWINGS.length;
  return RETRY_NARROWINGS[offset];
}

/** True when the pick came from prose signals rather than the rotation fallback. */
export function retryNarrowingMatched(entry: RetryNarrowingEntry, step: DriveStep): boolean {
  return retryNarrowingScore(entry, step) > 0;
}

/** The one-line scope the retry runs under; every retry names its narrowing. */
export function retryScopeLine(step: DriveStep, narrowing: RetryNarrowingEntry): string {
  return `Retry "${step.title}" narrower (${narrowing.label}): ${narrowing.narrowHow}`;
}

/** What the narrowed pass must still hold for the receipt to count. */
export function retryKeepTestLine(narrowing: RetryNarrowingEntry): string {
  return `Kept test: ${narrowing.keepTest}`;
}

/** The full plan object one retry produces; hosts can journal this as data. */
export interface RetryPlan {
  readonly tacticId: string;
  readonly stepId: string;
  readonly attempt: number;
  readonly narrowingId: string;
  readonly narrowingLabel: string;
  readonly scope: string;
  readonly keepTest: string;
  readonly matchedBySignal: boolean;
}

/** Build the full retry plan for one stalled step. Pure. */
export function retryPlan(step: DriveStep, session: DriveSession): RetryPlan {
  const narrowing = retryNarrowFor(step, session);
  return {
    tacticId: retryTactic.id,
    stepId: step.id,
    attempt: step.attempts + 1,
    narrowingId: narrowing.id,
    narrowingLabel: narrowing.label,
    scope: retryScopeLine(step, narrowing),
    keepTest: retryKeepTestLine(narrowing),
    matchedBySignal: retryNarrowingMatched(narrowing, step),
  };
}

/** The next-step description the tactic spec returns. */
export function retryNext(step: DriveStep, session: DriveSession): string {
  const plan = retryPlan(step, session);
  return `${plan.scope}. ${plan.keepTest}.`;
}

/** True when the step is in a state a retry can serve: active or failed, never done. */
export function retryEligible(step: DriveStep): boolean {
  return step.status === 'active' || step.status === 'failed';
}

/** The one-line journal entry for this attempt; the loop says what it is about to do. */
export function retryLedgerLine(step: DriveStep, session: DriveSession): string {
  const plan = retryPlan(step, session);
  return `${plan.tacticId}(${plan.narrowingId}) on ${step.id} attempt ${plan.attempt}: ${plan.scope}`;
}

/** Pre-retry checklist: four questions, in order, each answered before the rerun. */
export function retryChecklist(step: DriveStep, session: DriveSession): readonly string[] {
  const plan = retryPlan(step, session);
  return [
    `What changed: one narrowing only (${plan.narrowingLabel}); everything else stays as it was.`,
    `What is kept: ${narrowingKeepTestOf(plan)}.`,
    `What is recorded: the receipt names the narrowing and the exact inputs used.`,
    `What ends it: a second narrowed failure escalates the stall instead of a third retry.`,
  ];
}

function narrowingKeepTestOf(plan: RetryPlan): string {
  return plan.keepTest.replace(/^Kept test: /, '');
}

/** Prose operating point for hosts and dashboards. */
export function retryDescribe(): string {
  return `${retryName}: first stall level; one narrowing per attempt, drawn from ${RETRY_NARROWING_COUNT} catalog entries; escalate on a second narrowed failure.`;
}

/** Contrast line for the tactic ladder documentation. */
export function retryContrastWithSplit(): string {
  return 'Retry changes how one step runs; split changes what the step even is. If the step reads as two steps wearing one title, split; if it reads as one badly aimed step, retry.';
}

/** Coverage audit: which narrowings are reachable by prose signal, which only by rotation. */
export function retrySignalCoverage(steps: readonly DriveStep[]): readonly { narrowingId: string; signalReachable: boolean }[] {
  return RETRY_NARROWINGS.map((entry) => ({
    narrowingId: entry.id,
    signalReachable: steps.some((step) => retryNarrowingScore(entry, step) > 0),
  }));
}

/**
 * What the loop does with the narrowed result.
 * A pass completes the step; a fail escalates; a pass the criteria do not confirm is treated as a fail, never as a receipt.
 */
export function retryOutcomeInterpretation(passed: boolean, criteriaConfirmed: boolean): 'complete' | 'escalate' | 'hold-for-verification' {
  if (!passed) return 'escalate';
  if (!criteriaConfirmed) return 'hold-for-verification';
  return 'complete';
}

/** The escalation line the narrate carries when a narrowed pass also failed. */
export function retryEscalationNote(step: DriveStep): string {
  const narrowed = step.tacticsTried.includes(retryTactic.id) ? 'A narrowed retry already ran on this step.' : 'The narrowed retry did not hold.';
  return `${narrowed} The stall escalates; the next tactic changes the step instead of the aim.`;
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_NOW = 1_737_679_200_000;

function exampleStep(overrides: Partial<DriveStep> & Pick<DriveStep, 'id' | 'title' | 'why'>): DriveStep {
  return {
    status: 'active',
    tacticsTried: [],
    attempts: 1,
    receipt: '',
    ...overrides,
  };
}

function exampleSession(steps: readonly DriveStep[], stallAttempts: number, lastTactic: string): DriveSession {
  return {
    id: 'goal-ex-retry',
    goal: 'Ship the release notes page for the March drop.',
    label: 'release notes',
    status: 'running',
    scope: 'Local repo and its build tooling only.',
    criteria: [],
    steps,
    activeStepId: steps[0].id,
    stall: { level: 'first', attempts: stallAttempts, lastTactic },
    checkpoints: [],
    openedAt: EXAMPLE_NOW - 4_800_000,
    lastActedAt: EXAMPLE_NOW - 120_000,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

/** Worked example, positive: an install step that failed loose. */
export const retryExampleInstall = {
  step: exampleStep({
    id: 'step-3',
    title: 'Install the pinned toolchain',
    why: 'The release notes build needs the same toolchain the repo pins.',
    attempts: 1,
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-3',
      title: 'Install the pinned toolchain',
      why: 'The release notes build needs the same toolchain the repo pins.',
    }),
  ], 1, ''),
  note: 'The "install" signal lands pin-inputs; retryNext reads: Retry "Install the pinned toolchain" narrower (Pin the inputs): Fix every free variable to one concrete value and rerun against exactly that. Kept test: The step still passes with the pinned values recorded in the receipt.',
};

/** Worked example, positive: a flaky fetch step with an unbounded wait. */
export const retryExampleFetch = {
  step: exampleStep({
    id: 'step-5',
    title: 'Fetch the changelog feed',
    why: 'The page render waits on the changelog feed endpoint.',
    attempts: 2,
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-5',
      title: 'Fetch the changelog feed',
      why: 'The page render waits on the changelog feed endpoint.',
    }),
  ], 2, 'retry'),
  note: 'The "fetch" signal lands isolate-dependency; a pass against a stand-in localizes the failure. If the pick had missed, the rotation by attempts would move it along on the next tick.',
};

/** Worked example, positive: a render step with an unbounded wait. */
export const retryExampleRender = {
  step: exampleStep({
    id: 'step-4',
    title: 'Render the summary page',
    why: 'The page render waits on slow assets before it can be read back.',
    attempts: 1,
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-4',
      title: 'Render the summary page',
      why: 'The page render waits on slow assets before it can be read back.',
    }),
  ], 1, ''),
  note: 'The "render" signal lands bounded-wait; the timeout becomes a result the receipt can name. No third attempt happens without a new narrowing.',
};

/** Worked example, negative: a step whose failure is structural, not incidental. */
export const retryExampleNegative = {
  step: exampleStep({
    id: 'step-7',
    title: 'Prove the export matches the schema',
    why: 'The schema check compares every field of every record.',
    attempts: 3,
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-7',
      title: 'Prove the export matches the schema',
      why: 'The schema check compares every field of every record.',
    }),
  ], 3, 'retry'),
  note: 'A narrowed retry keeps failing when the step is two steps wearing one title. That shape calls for splitTactic, not a fourth attempt; the ladder moves on because retry is already recorded in tacticsTried.',
};

/** Example receipt line the host can record when the narrowed pass succeeds. */
export const retryExampleReceipt: string =
  'Step done: Install the pinned toolchain. Narrowed by Pin the inputs; kept test held; pinned values recorded.';

/** Interpretation examples as data: the loop reads these the same way every time. */
export const retryOutcomeExamples: readonly { passed: boolean; criteriaConfirmed: boolean; reads: string }[] = [
  { passed: true, criteriaConfirmed: true, reads: 'complete' },
  { passed: true, criteriaConfirmed: false, reads: 'hold-for-verification; the receipt waits until a criterion confirms it' },
  { passed: false, criteriaConfirmed: false, reads: 'escalate; the stall level moves and the ladder offers the next tactic' },
];
