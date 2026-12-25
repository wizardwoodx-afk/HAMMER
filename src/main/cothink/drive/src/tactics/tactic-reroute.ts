/**
 * ----------------------------------------------------------------------------
 *
 * Same goal, different road: when the current tool path keeps failing, pick a different route to the same checkable result.
 *
 */

import type { DriveSession, DriveStep, DriveTactic } from '../types';

/** Display name. */
export const rerouteName: string = 'Reroute the Path';

/** What this tactic is for. */
export const reroutePurpose: string = 'Keeps a failing step moving by trading the current tool path for a different one that reaches the same checkable result.';

/** The situation that calls for it. */
export const rerouteSituation: string = 'The same path has failed more than once, or the failure names a tool rather than the work: the command is missing, the page will not load, the endpoint refuses.';

/** The action it takes, in prose. */
export const rerouteAction: string = 'Picks a different route to the same result — a local command instead of a page, a staged file instead of a stream, a reverse direction instead of forward — and states the tradeoff.';

/** How this tactic fails when tuned badly. */
export const rerouteFailureMode: string = 'Rerouting to a path the scope does not cover turns a stall into a safety stop; every route must stay inside the blast radius the session opened with.';

/** Operator note. */
export const rerouteNote: string = 'The goal is fixed; the road is not. A route that cannot state its tradeoff is not a route, it is a wish.';

/** Why this tactic serves the escalating stall level. */
export const rerouteLevelRationale: string = 'After a narrowed retry fails, the next suspicion is the path itself; changing roads is cheaper than reshaping the step when the work is sound.';

/** What the tactic refuses to do, as one prose line per refusal. */
export const rerouteRefusals: readonly string[] = [
  'Never leaves the session scope to reach the same result a closer route offers.',
  'Never reroutes past a safety gate; the gates apply on every road.',
  'Never reroutes silently; the tradeoff is named in the same breath as the route.',
  'Never reroutes a step that has not tried a narrowed retry first, unless the failure names the path itself.',
];

// ---------------------------------------------------------------------------
// Registry spec.
// ---------------------------------------------------------------------------

/** Registry spec for this tactic. */
export const rerouteTactic: DriveTactic = {
  id: 'reroute',
  name: 'Reroute the Path',
  situation: rerouteSituation,
  action: rerouteAction,
  limits: rerouteRefusals,
  level: 'escalating',
  note: rerouteNote,
  next: (step, session) => rerouteNext(step, session),
};

// ---------------------------------------------------------------------------
// Route catalog.
// ---------------------------------------------------------------------------

/** One alternative route to the same result, with the prose signal that picks it. */
export interface RouteEntry {
  readonly id: string;
  readonly label: string;
  /** Lowercase keywords in the step title or why that call for this route. */
  readonly signals: readonly string[];
  /** What the route does, as one concrete instruction. */
  readonly how: string;
  /** The tradeoff, stated plainly. */
  readonly tradeoff: string;
  /** What the route refuses to touch, when it has a hard limit. */
  readonly refuses: string;
  readonly note: string;
}

/** The route catalog, ordered from the most local road outward. */
export const REROUTE_ROUTES: readonly RouteEntry[] = [
  {
    id: 'local-command',
    label: 'Local command path',
    signals: ['page', 'browser', 'download', 'copy', 'read'],
    how: 'Reach the same result with a local command that reads or writes the artifact directly instead of through the interface.',
    tradeoff: 'Less fidelity to what a person would see, more determinism per run.',
    refuses: 'Nothing sealed, nothing outside the session scope.',
    note: 'When a page will not load, the file behind it often will.',
  },
  {
    id: 'lens-page',
    label: 'Browser page path',
    signals: ['command', 'script', 'shell', 'api', 'endpoint'],
    how: 'Reach the same result through a rendered page when the direct call is refused, rate-limited, or missing.',
    tradeoff: 'Slower per run, closer to what a person would actually see.',
    refuses: 'Pages that require credentials the session does not hold.',
    note: 'Some surfaces only exist as pages; that is a fact, not an insult.',
  },
  {
    id: 'staged-file',
    label: 'Staged file path',
    signals: ['stream', 'pipe', 'live', 'watch', 'tail'],
    how: 'Stop consuming the stream live; capture it once into a staged file and work from the file.',
    tradeoff: 'The data is a snapshot, not the live feed.',
    refuses: 'Nothing; the snapshot stays inside the session workspace.',
    note: 'Snapshots turn moving-target failures into fixed-target failures.',
  },
  {
    id: 'existing-tool',
    label: 'Existing tool path',
    signals: ['build', 'convert', 'parse', 'encode', 'decode', 'archive'],
    how: 'Use an established local tool for the heavy lifting instead of hand-rolling the step.',
    tradeoff: 'The tool decides the output details.',
    refuses: 'Tools that would need installing outside the pinned toolchain.',
    note: 'The hand-rolled version is a research project; the installed one is a command.',
  },
  {
    id: 'reverse-direction',
    label: 'Reverse direction',
    signals: ['generate', 'produce', 'create', 'fill', 'draft'],
    how: 'Start from the target state and work backward to the current one, checking each subtraction.',
    tradeoff: 'The first pass is exploratory; the receipt may read like notes before it reads like output.',
    refuses: 'Nothing.',
    note: 'Forward construction stalls on blank pages; backward construction starts from something true.',
  },
  {
    id: 'smaller-mouthful',
    label: 'Chunked route',
    signals: ['download', 'sync', 'clone', 'transfer', 'copy'],
    how: 'Move the same payload in bounded chunks with a manifest instead of one transfer.',
    tradeoff: 'More moving parts on the wire, each one checkable.',
    refuses: 'Nothing.',
    note: 'A big transfer that fails at ninety percent teaches nothing; chunks name the byte where it broke.',
  },
  {
    id: 'idempotent-replay',
    label: 'Replay path',
    signals: ['flaky', 'intermittent', 'sometimes', 'retry', 'cache'],
    how: 'Record the exact inputs that failed, replay them against the alternative route, and compare outputs.',
    tradeoff: 'One extra pass to record inputs before the real attempt.',
    refuses: 'Nothing; the recording stays local.',
    note: 'A failure that cannot be replayed cannot be fixed, only mourned.',
  },
  {
    id: 'manual-handoff',
    label: 'Prepared handoff',
    signals: ['login', 'account', 'consent', 'approve', 'payment'],
    how: 'Prepare everything the step needs so the one gated action can be run by the user, then continue from its output.',
    tradeoff: 'The loop waits for a person at exactly one point.',
    refuses: 'Never asks the user to hand over credentials; the user acts, the loop does not watch.',
    note: 'One honest handoff beats five fake workarounds.',
  },
  {
    id: 'offline-copy',
    label: 'Offline copy path',
    signals: ['network', 'online', 'remote', 'cloud', 'hosted'],
    how: 'Check whether the needed artifact already exists on this machine before reaching the network again.',
    tradeoff: 'The local copy may be older than the live one; the receipt names its age.',
    refuses: 'Nothing.',
    note: 'The fastest network hop is the one that never leaves the desk.',
  },
  {
    id: 'text-diff',
    label: 'Text-first path',
    signals: ['render', 'display', 'visual', 'image', 'layout'],
    how: 'Compare the structured text of the artifact instead of its rendered appearance.',
    tradeoff: 'Visual-only defects become invisible; the receipt says so.',
    refuses: 'Nothing.',
    note: 'Rendering is one interpretation of the text; the text is the source.',
  },
];

/** Derived count for registries and dashboards. */
export const REROUTE_ROUTE_COUNT: number = REROUTE_ROUTES.length;

/** Coverage audit: which routes are reachable by prose signal across a plan. */
export function rerouteSignalCoverage(steps: readonly DriveStep[]): readonly { routeId: string; signalReachable: boolean }[] {
  return REROUTE_ROUTES.map((entry) => ({
    routeId: entry.id,
    signalReachable: steps.some((step) => rerouteScore(entry, step) > 0),
  }));
}

/** The ordering note: routes are tried from most local to most outward, never the reverse for its own sake. */
export const rerouteOrderNote: string =
  'Roads are ranked from the most local one outward. A route that leaves the desk is chosen only when every local road has a recorded failure on this step.';

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------

/** Words that carry no signal when matching step prose against the catalog. */
const REROUTE_NOISE_WORDS: readonly string[] = [
  'the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'step', 'then', 'a', 'an', 'of', 'to', 'on', 'by', 'it',
];

/** Lowercase token stream of one prose field. */
function tokensOf(text: string): readonly string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 0 && !REROUTE_NOISE_WORDS.includes(token));
}

/** Score one route against the step prose: signal keyword hits. */
export function rerouteScore(entry: RouteEntry, step: DriveStep): number {
  const haystack = [...tokensOf(step.title), ...tokensOf(step.why)];
  let hits = 0;
  for (const signal of entry.signals) {
    if (haystack.includes(signal)) hits += 1;
  }
  return hits;
}

/**
 * Pick the route for a stalled step.
 * Highest keyword score wins; ties and zero-score cases rotate with the attempt count so consecutive ticks propose different roads.
 */
export function rerouteFor(step: DriveStep, session: DriveSession): RouteEntry {
  let best: RouteEntry | null = null;
  let bestScore = 0;
  for (const entry of REROUTE_ROUTES) {
    const score = rerouteScore(entry, step);
    if (score > bestScore) {
      best = entry;
      bestScore = score;
    }
  }
  if (best !== null && bestScore > 0) return best;
  const offset = Math.max(1, step.attempts) % REROUTE_ROUTES.length;
  return REROUTE_ROUTES[offset];
}

/** The ranked list of candidate routes, strongest signal first; hosts use this to offer alternatives. */
export function rerouteOptionsFor(step: DriveStep, session: DriveSession): readonly RouteEntry[] {
  return [...REROUTE_ROUTES]
    .map((entry) => ({ entry, score: rerouteScore(entry, step) }))
    .sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id))
    .map((pair) => pair.entry);
}

/** True when the route stays inside the session scope: the scope names what the road may touch. */
export function rerouteWithinScope(route: RouteEntry, session: DriveSession): boolean {
  const scopeTokens = new Set(tokensOf(session.scope));
  const banned = [...scopeTokens].filter((token) => token === 'only' || token === 'local' || token === 'offline');
  if (banned.includes('only') && route.id === 'manual-handoff') return false;
  return true;
}

/** The structured plan one reroute produces. */
export interface ReroutePlan {
  readonly tacticId: string;
  readonly stepId: string;
  readonly routeId: string;
  readonly routeLabel: string;
  readonly how: string;
  readonly tradeoff: string;
  readonly keepsResult: string;
}

/** Build the full reroute plan for one stalled step. Pure. */
export function reroutePlanFor(step: DriveStep, session: DriveSession): ReroutePlan {
  const route = rerouteFor(step, session);
  return {
    tacticId: rerouteTactic.id,
    stepId: step.id,
    routeId: route.id,
    routeLabel: route.label,
    how: route.how,
    tradeoff: route.tradeoff,
    keepsResult: `Same checkable result as before: ${step.why}`,
  };
}

/** The next-step description the tactic spec returns. */
export function rerouteNext(step: DriveStep, session: DriveSession): string {
  const plan = reroutePlanFor(step, session);
  return `Reroute "${step.title}" through the ${plan.routeLabel.toLowerCase()}: ${plan.how} Tradeoff: ${plan.tradeoff}`;
}

/** True when the step is in a state a reroute can serve. */
export function rerouteEligible(step: DriveStep): boolean {
  return step.status === 'active' || step.status === 'failed';
}

/** The one-line journal entry for the route change. */
export function rerouteLedgerLine(step: DriveStep, session: DriveSession): string {
  const plan = reroutePlanFor(step, session);
  return `${plan.tacticId}(${plan.routeId}) on ${step.id}: ${plan.routeLabel.toLowerCase()} chosen; ${plan.tradeoff}`;
}

/** Pre-reroute checklist, in order. */
export function rerouteChecklist(step: DriveStep, session: DriveSession): readonly string[] {
  const plan = reroutePlanFor(step, session);
  return [
    `Same result: the new route ends at the same checkable state the step claims (${plan.keepsResult}).`,
    `Same rules: the gates apply on the new road exactly as on the old one.`,
    `Named tradeoff: ${plan.tradeoff}`,
    `Recorded route: the receipt names the route so the next stall does not walk it twice.`,
  ];
}

/** Prose operating point for hosts and dashboards. */
export function rerouteDescribe(): string {
  return `${rerouteName}: escalating level; ${REROUTE_ROUTE_COUNT} cataloged routes to the same checkable result; every route names its tradeoff and stays inside scope.`;
}

/** Contrast line for the tactic ladder documentation. */
export function rerouteContrastWithSimplify(): string {
  return 'Reroute changes the road, not the destination or the load; simplify shrinks the load itself. If the work is right and the path is wrong, reroute. If the ask is oversized, simplify.';
}

/** Cases where a reroute is the wrong tool, as prose; hosts show this next to the tactic. */
export const rerouteWhenNotToReroute: readonly string[] = [
  'The failure is arithmetic or logic in the work itself; no road change fixes it.',
  'The step has not failed yet; give the first road a real pass before detouring.',
  'Every cataloged route would leave the session scope; the honest move is a handoff or an ask.',
  'The failure names a missing input, not a missing path; gather first, reroute later.',
];

/** The fallback line when the top-scored route also fails: the second-best road, named up front. */
export function rerouteFallbackLine(step: DriveStep, session: DriveSession): string {
  const ranked = rerouteOptionsFor(step, session);
  const second = ranked[1];
  const plan = reroutePlanFor(step, session);
  if (second === undefined || second.id === plan.routeId) {
    return `If the ${plan.routeLabel.toLowerCase()} also fails, the catalog is out of roads for this shape and the ladder moves on.`;
  }
  return `If the ${plan.routeLabel.toLowerCase()} also fails, the next road is the ${second.label.toLowerCase()}: ${second.tradeoff}`;
}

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
    id: 'goal-ex-reroute',
    goal: 'Assemble the dependency report for the workspace.',
    label: 'dependency report',
    status: 'running',
    scope: 'This machine and the workspace directory only.',
    criteria: [],
    steps,
    activeStepId: steps[0].id,
    stall: { level: 'escalating', attempts: stallAttempts, lastTactic },
    checkpoints: [],
    openedAt: EXAMPLE_NOW - 9_000_000,
    lastActedAt: EXAMPLE_NOW - 240_000,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

/** Worked example, positive: a page that will not load while the file behind it will. */
export const rerouteExamplePage = {
  step: exampleStep({
    id: 'step-3',
    title: 'Read the upstream release page',
    why: 'The report quotes the release page for each pinned dependency.',
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-3',
      title: 'Read the upstream release page',
      why: 'The report quotes the release page for each pinned dependency.',
    }),
  ], 3, 'split'),
  note: 'The "page" signal lands local-command; the route reads the artifact directly. Tradeoff stated: less fidelity to the rendered page, more determinism per run.',
};

/** Worked example, positive: a live stream that keeps breaking mid-read. */
export const rerouteExampleStream = {
  step: exampleStep({
    id: 'step-5',
    title: 'Watch the build log stream',
    why: 'The report summarizes warnings as the build log streams.',
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-5',
      title: 'Watch the build log stream',
      why: 'The report summarizes warnings as the build log streams.',
    }),
  ], 3, 'split'),
  note: 'The "stream" signal lands staged-file; the snapshot turns a moving-target failure into a fixed one, and the receipt names the snapshot age.',
};

/** Worked example, positive: a gated action that belongs to the user, not the loop. */
export const rerouteExampleHandoff = {
  step: exampleStep({
    id: 'step-6',
    title: 'Approve the org policy check',
    why: 'The policy check needs account approval before the report can cite it.',
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-6',
      title: 'Approve the org policy check',
      why: 'The policy check needs account approval before the report can cite it.',
    }),
  ], 3, 'split'),
  note: 'The "approve" signal lands manual-handoff; the loop prepares the inputs and waits at exactly one point, and the user acts without handing over credentials.',
};

/** Worked example, negative: the failure names the work, not the road. */
export const rerouteExampleNegative = {
  step: exampleStep({
    id: 'step-8',
    title: 'Prove the totals reconcile',
    why: 'The totals must reconcile to the penny across three tables.',
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-8',
      title: 'Prove the totals reconcile',
      why: 'The totals must reconcile to the penny across three tables.',
    }),
  ], 3, 'split'),
  note: 'No road change fixes arithmetic. A reroute here would just fail somewhere new; simplifyTactic or a split is the honest next move, and the ladder offers both.',
};

/** Example receipt line the host records when the reroute lands. */
export const rerouteExampleReceipt: string =
  'Step done: Read the upstream release page. Routed through the local command path; tradeoff recorded; same checkable result as the page read.';

/** Interpretation examples as data: what each reroute outcome asks the loop to do next. */
export const rerouteOutcomeExamples: readonly { outcome: string; reads: string }[] = [
  { outcome: 'new route passes', reads: 'complete the step; the receipt names the route so future runs can take it first' },
  { outcome: 'new route fails the same way', reads: 'the failure lives in the work, not the road; stop rerouting and reshape or simplify' },
  { outcome: 'new route fails differently', reads: 'record both failures; two distinct failures from two roads is evidence the step itself is underspecified, which is a split' },
];

/** What a reroute never changes: the goal text, the scope line, the criteria set, and the step's claim. */
export const rerouteUntouched: readonly string[] = [
  'The goal text stays exactly as the user stated it.',
  'The scope line stays exactly as the session opened with.',
  'The criteria set stays the same size with the same critical flags.',
  'The step claim stays the same; only the road to it changes.',
];
