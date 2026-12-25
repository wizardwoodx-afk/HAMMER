/**
 * ----------------------------------------------------------------------------
 *
 * Shrink what one pass of the step promises while keeping the goal intact; the goal is verified by the same criteria as before, only reached in smaller honest bites.
 *
 */

import type { DriveCriterion, DriveSession, DriveStep, DriveTactic } from '../types';

/** Display name. */
export const simplifyName: string = 'Simplify the Ambition';

/** What this tactic is for. */
export const simplifyPurpose: string = 'Reduces what one pass of a failing step attempts, while keeping the goal and every criterion exactly as they were.';

/** The situation that calls for it. */
export const simplifySituation: string = 'The step is sound and the road is sound, but the ask per pass is oversized: too many outputs, too strict a format, too many environments at once.';

/** The action it takes, in prose. */
export const simplifyAction: string = 'Drops one axis of ambition from the pass — scope of output, strictness of format, polish, platform count — and says plainly what the smaller pass now promises.';

/** How this tactic fails when tuned badly. */
export const simplifyFailureMode: string = 'Simplifying past a critical criterion produces a pass that succeeds and proves nothing; every move is checked against the criteria set before it runs.';

/** Operator note. */
export const simplifyNote: string = 'Smaller honest bites still reach the goal; oversized passes that cannot land reach nothing. The ambition shrinks, the goal does not.';

/** Why this tactic serves the escalating stall level. */
export const simplifyLevelRationale: string = 'After retry and split, the remaining suspicion is size; a smaller pass either lands or fails fast enough to teach the next move.';

/** What the tactic refuses to do, as one prose line per refusal. */
export const simplifyRefusals: readonly string[] = [
  'Never touches the goal text, the scope line, or the criteria set.',
  'Never simplifies away a critical criterion; critical is critical on every pass.',
  'Never calls the smaller pass done for the whole step; the pass receipt names the remaining ambition.',
  'Never simplifies the same axis twice in a row; each tick drops a different axis or escalates.',
];

// ---------------------------------------------------------------------------
// Registry spec.
// ---------------------------------------------------------------------------

/** Registry spec for this tactic. */
export const simplifyTactic: DriveTactic = {
  id: 'simplify',
  name: 'Simplify the Ambition',
  situation: simplifySituation,
  action: simplifyAction,
  limits: simplifyRefusals,
  level: 'escalating',
  note: simplifyNote,
  next: (step, session) => simplifyNext(step, session),
};

// ---------------------------------------------------------------------------
// Simplify-move catalog.
// ---------------------------------------------------------------------------

/** One axis of ambition that can be reduced, with the criterion kinds it would touch. */
export interface SimplifyMoveEntry {
  readonly id: string;
  readonly label: string;
  /** Lowercase keywords in the step title or why that call for this move. */
  readonly signals: readonly string[];
  /** What the smaller pass now promises. */
  readonly promise: string;
  /** Criterion kinds this move could conflict with when those criteria are critical. */
  readonly touchesKinds: readonly string[];
  /** How the remaining ambition stays on the books. */
  readonly remainder: string;
  readonly note: string;
}

/** The simplify-move catalog, ordered from the gentlest cut inward. */
export const SIMPLIFY_MOVES: readonly SimplifyMoveEntry[] = [
  {
    id: 'subset-output',
    label: 'Produce a subset',
    signals: ['all', 'every', 'each', 'full', 'complete'],
    promise: 'Produce the result for one named item instead of the whole set.',
    touchesKinds: ['count-reaches'],
    remainder: 'The rest of the set stays owed; the pass receipt lists what is still missing.',
    note: 'One real item beats zero ideal ones, and it teaches the shape of the rest.',
  },
  {
    id: 'format-loose',
    label: 'Accept the natural format',
    signals: ['format', 'styled', 'layout', 'polished', 'template'],
    promise: 'Emit the result in its natural shape; convert to the required format in a later pass.',
    touchesKinds: ['output-contains', 'text-matches'],
    remainder: 'The conversion stays owed as its own pass with its own receipt.',
    note: 'Format and content are different jobs; failing them together proves nothing about either.',
  },
  {
    id: 'skip-polish',
    label: 'Functional over polished',
    signals: ['polish', 'refine', 'improve', 'tidy', 'clean up'],
    promise: 'Ship the working version; polish becomes a later pass that may even be dropped with a receipt.',
    touchesKinds: [],
    remainder: 'The polish list transfers to the follow-up pass unchanged.',
    note: 'Polish on top of a thing that does not exist is decoration on a ghost.',
  },
  {
    id: 'single-environment',
    label: 'One environment',
    signals: ['platforms', 'everywhere', 'cross', 'machines', 'hosts'],
    promise: 'Run the pass on one named environment and record the result.',
    touchesKinds: ['command-succeeds'],
    remainder: 'The other environments stay owed, named, in order.',
    note: 'Environment spread multiplies every failure by the number of machines involved.',
  },
  {
    id: 'fewer-assertions',
    label: 'Fewer assertions per pass',
    signals: ['comprehensive', 'thorough', 'complete check', 'every field'],
    promise: 'Assert the two properties that matter most this pass; queue the rest for the verification pass.',
    touchesKinds: ['custom-check'],
    remainder: 'The queued assertions run at verification time, where they belonged anyway.',
    note: 'Assertions are not free; each one is a chance to fail for an unrelated reason.',
  },
  {
    id: 'hardcode-input',
    label: 'Fixed known input',
    signals: ['dynamic', 'arbitrary', 'any input', 'user-supplied'],
    promise: 'Run the pass on one fixed, known input instead of the general case.',
    touchesKinds: ['text-matches'],
    remainder: 'The general case stays owed; the fixed-input pass is the evidence, not the answer.',
    note: 'The general case is proven one honest case at a time or not at all.',
  },
  {
    id: 'defer-edge-cases',
    label: 'Defer the edges',
    signals: ['edge', 'corner', 'boundary', 'special', 'fallback'],
    promise: 'Handle the common path this pass; the edge cases get their own pass with their own receipts.',
    touchesKinds: ['custom-check'],
    remainder: 'The edge list is copied into the follow-up pass verbatim.',
    note: 'Edge cases matter; burying them inside a failing main pass protects no one.',
  },
  {
    id: 'no-history',
    label: 'Drop the extras',
    signals: ['log', 'history', 'audit', 'annotation', 'metadata'],
    promise: 'Produce the core artifact this pass; the extra bookkeeping attaches in a later pass.',
    touchesKinds: ['file-contains'],
    remainder: 'The bookkeeping list rides along to the follow-up pass.',
    note: 'Core first, garnish second; the receipt says what the artifact still lacks.',
  },
  {
    id: 'single-target',
    label: 'One target',
    signals: ['every page', 'each file', 'all rows', 'entire'],
    promise: 'Aim the pass at one named target with the same care the whole set would get.',
    touchesKinds: ['file-exists'],
    remainder: 'The target list remains, ordered, with the first receipt as the template.',
    note: 'Care scales; ambition per pass does not have to.',
  },
  {
    id: 'read-only-first',
    label: 'Read before write',
    signals: ['update', 'rewrite', 'apply', 'replace', 'overwrite'],
    promise: 'This pass only computes and shows what would change; nothing is written.',
    touchesKinds: ['file-exists', 'file-contains'],
    remainder: 'The write pass runs next, against the shown diff, once it reads correctly.',
    note: 'A pass that cannot write cannot break anything; it can only teach.',
  },
];

/** Derived count for registries and dashboards. */
export const SIMPLIFY_MOVE_COUNT: number = SIMPLIFY_MOVES.length;

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------

/** Words that carry no signal when matching step prose against the catalog. */
const SIMPLIFY_NOISE_WORDS: readonly string[] = [
  'the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'step', 'then', 'a', 'an', 'of', 'to', 'on', 'by', 'it',
];

/** Lowercase token stream of one prose field. */
function tokensOf(text: string): readonly string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 0 && !SIMPLIFY_NOISE_WORDS.includes(token));
}

/** Score one move against the step prose: signal keyword hits. */
export function simplifyScore(entry: SimplifyMoveEntry, step: DriveStep): number {
  const haystack = [...tokensOf(step.title), ...tokensOf(step.why)];
  let hits = 0;
  for (const signal of entry.signals) {
    if (haystack.includes(signal)) hits += 1;
  }
  return hits;
}

/**
 * The move a step's critical criteria forbid.
 * A move is forbidden when it touches a kind that appears on a critical criterion; the goal is verified by that criterion, so the pass may not relax it.
 */
export function simplifyForbiddenKinds(session: DriveSession): readonly string[] {
  const forbidden: string[] = [];
  for (const criterion of session.criteria) {
    if (criterion.critical && !forbidden.includes(criterion.kind)) forbidden.push(criterion.kind);
  }
  return forbidden;
}

/** True when the move may run against this session: it relaxes nothing critical. */
export function simplifyMoveAllowed(entry: SimplifyMoveEntry, session: DriveSession): boolean {
  const forbidden = simplifyForbiddenKinds(session);
  return !entry.touchesKinds.some((kind) => forbidden.includes(kind));
}

/** The ordered list of allowed moves for this step, strongest signal first; forbidden moves are filtered out. */
export function simplifyAllowedMoves(step: DriveStep, session: DriveSession): readonly SimplifyMoveEntry[] {
  return [...SIMPLIFY_MOVES]
    .filter((entry) => simplifyMoveAllowed(entry, session))
    .map((entry) => ({ entry, score: simplifyScore(entry, step) }))
    .sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id))
    .map((pair) => pair.entry);
}

/**
 * Pick the move for a stalled step: first allowed move whose signal matches; on a miss, the allowed move at the attempt offset so consecutive ticks drop different axes.
 */
export function simplifyMoveFor(step: DriveStep, session: DriveSession): SimplifyMoveEntry {
  const allowed = simplifyAllowedMoves(step, session);
  if (allowed.length === 0) return SIMPLIFY_MOVES[2];
  let best: SimplifyMoveEntry | null = null;
  let bestScore = 0;
  for (const entry of allowed) {
    const score = simplifyScore(entry, step);
    if (score > bestScore) {
      best = entry;
      bestScore = score;
    }
  }
  if (best !== null && bestScore > 0) return best;
  const offset = Math.max(1, step.attempts) % allowed.length;
  return allowed[offset];
}

/** The structured plan one simplify produces. */
export interface SimplifyPlan {
  readonly tacticId: string;
  readonly stepId: string;
  readonly moveId: string;
  readonly moveLabel: string;
  readonly promise: string;
  readonly remainder: string;
  readonly criticalUntouched: boolean;
}

/** Build the full simplify plan for one stalled step. Pure. */
export function simplifyPlanFor(step: DriveStep, session: DriveSession): SimplifyPlan {
  const move = simplifyMoveFor(step, session);
  return {
    tacticId: simplifyTactic.id,
    stepId: step.id,
    moveId: move.id,
    moveLabel: move.label,
    promise: move.promise,
    remainder: move.remainder,
    criticalUntouched: simplifyMoveAllowed(move, session),
  };
}

/** The next-step description the tactic spec returns. */
export function simplifyNext(step: DriveStep, session: DriveSession): string {
  const plan = simplifyPlanFor(step, session);
  return `Simplify "${step.title}" (${plan.moveLabel.toLowerCase()}): ${plan.promise} ${plan.remainder}`;
}

/** True when the step is in a state a simplify can serve. */
export function simplifyEligible(step: DriveStep): boolean {
  return step.status === 'active' || step.status === 'failed';
}

/** The one-line journal entry for the ambition cut. */
export function simplifyLedgerLine(step: DriveStep, session: DriveSession): string {
  const plan = simplifyPlanFor(step, session);
  return `${plan.tacticId}(${plan.moveId}) on ${step.id}: ${plan.moveLabel.toLowerCase()}; remainder stays owed`;
}

/** Pre-simplify checklist, in order. */
export function simplifyChecklist(step: DriveStep, session: DriveSession): readonly string[] {
  const plan = simplifyPlanFor(step, session);
  return [
    `Goal untouched: the goal text and scope line are unchanged.`,
    `Criteria untouched: every criterion keeps its kind and critical flag.`,
    `Move: ${plan.moveLabel} — ${plan.promise}`,
    `Remainder on the books: ${plan.remainder}`,
    `Pass receipt: names the move and the remaining ambition, so a smaller pass never reads as the whole step.`,
  ];
}

/** Prose operating point for hosts and dashboards. */
export function simplifyDescribe(): string {
  return `${simplifyName}: escalating level; ${SIMPLIFY_MOVE_COUNT} cataloged ambition cuts; a cut that would relax a critical criterion is filtered out before it can run.`;
}

/** Contrast line for the tactic ladder documentation. */
export function simplifyContrastWithSplit(): string {
  return 'Split keeps the ambition and halves the unit of work; simplify keeps the unit of work and halves the promise per pass. Use split when the step is two jobs; use simplify when one job is oversized.';
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_NOW = 1_737_679_200_000;

function exampleStep(overrides: Partial<DriveStep> & Pick<DriveStep, 'id' | 'title' | 'why'>): DriveStep {
  return {
    status: 'active',
    tacticsTried: ['retry', 'split', 'reroute'],
    attempts: 3,
    receipt: '',
    ...overrides,
  };
}

function exampleSession(
  steps: readonly DriveStep[],
  criteria: readonly DriveCriterion[],
  stallAttempts: number,
  lastTactic: string,
): DriveSession {
  return {
    id: 'goal-ex-simplify',
    goal: 'Rebuild the personal site archive page.',
    label: 'archive page',
    status: 'running',
    scope: 'The local archive directory and its build script only.',
    criteria,
    steps,
    activeStepId: steps[0].id,
    stall: { level: 'escalating', attempts: stallAttempts, lastTactic },
    checkpoints: [],
    openedAt: EXAMPLE_NOW - 12_000_000,
    lastActedAt: EXAMPLE_NOW - 600_000,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

function exampleCriterion(overrides: Partial<DriveCriterion> & Pick<DriveCriterion, 'id' | 'kind' | 'description'>): DriveCriterion {
  return {
    params: {},
    critical: false,
    satisfied: false,
    lastDetail: '',
    verify: () => ({ satisfied: false, detail: 'not checked in this example' }),
    ...overrides,
  };
}

const EXAMPLE_CRITERIA: readonly DriveCriterion[] = [
  exampleCriterion({
    id: 'crit-1',
    kind: 'file-exists',
    description: 'The rebuilt archive page exists in the archive directory.',
    critical: true,
  }),
  exampleCriterion({
    id: 'crit-2',
    kind: 'count-reaches',
    description: 'The archive page lists all 42 archived posts.',
    critical: false,
  }),
];

/** Worked example, positive: a page build promising every post at once. */
export const simplifyExampleSubset = {
  step: exampleStep({
    id: 'step-2',
    title: 'Rebuild the archive page for all posts',
    why: 'The archive page lists every archived post in one build.',
  }),
  session: exampleSession(
    [
      exampleStep({
        id: 'step-2',
        title: 'Rebuild the archive page for all posts',
        why: 'The archive page lists every archived post in one build.',
      }),
    ],
    EXAMPLE_CRITERIA,
    3,
    'reroute',
  ),
  note: 'The "all" signal lands subset-output; count-reaches is non-critical here, so the move is allowed. The pass produces one month of posts; the remaining months stay owed in the receipt.',
};

/** Worked example, positive: a polish pass riding on a failing build. */
export const simplifyExamplePolish = {
  step: exampleStep({
    id: 'step-4',
    title: 'Polish the archive page typography',
    why: 'The archive page typography is refined after the build stabilizes.',
  }),
  session: exampleSession(
    [
      exampleStep({
        id: 'step-4',
        title: 'Polish the archive page typography',
        why: 'The archive page typography is refined after the build stabilizes.',
      }),
    ],
    EXAMPLE_CRITERIA,
    3,
    'reroute',
  ),
  note: 'The "polish" signal lands skip-polish; the move touches no criterion kind at all, so it always runs. Functional first, garnish second.',
};

/** Worked example, negative: the cut would relax a critical criterion. */
export const simplifyExampleNegative = {
  step: exampleStep({
    id: 'step-6',
    title: 'Produce the archive file for every section',
    why: 'The archive file must exist for each section of the site.',
  }),
  session: exampleSession(
    [
      exampleStep({
        id: 'step-6',
        title: 'Produce the archive file for every section',
        why: 'The archive file must exist for each section of the site.',
      }),
    ],
    [
      exampleCriterion({
        id: 'crit-9',
        kind: 'file-exists',
        description: 'The archive file exists for every section, no exceptions.',
        critical: true,
      }),
    ],
    3,
    'reroute',
  ),
  note: 'single-target and subset-output touch file-exists, which is critical here; both are filtered out. If every matching move is forbidden, the ladder moves on instead of simplifying past the goal.',
};

/** Example receipt line the host records when the smaller pass lands. */
export const simplifyExampleReceipt: string =
  'Step done (partial, honest): archive page rebuilt for the March section. Move: subset-output. Still owed: April through December, listed, ordered.';

/** Interpretation examples as data: what each simplify outcome asks the loop to do next. */
export const simplifyOutcomeExamples: readonly { outcome: string; reads: string }[] = [
  { outcome: 'smaller pass lands', reads: 'record the pass receipt with the remainder; the next tick runs the same step on the next bite' },
  { outcome: 'smaller pass fails', reads: 'the work itself is broken, not the size; the ladder offers batch or reorder, and the failure record is shorter now, which is progress' },
  { outcome: 'every allowed move exhausted', reads: 'the ambition is already minimal; the stall escalates to the ask' },
];
