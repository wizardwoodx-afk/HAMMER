/**
 * ----------------------------------------------------------------------------
 *
 * The core loop policy of the goal-drive mode. One goal, worked until it is
 * finished. The policy walks the active step, verifies against acceptance
 * criteria, escalates stalls through tactics, and yields only at the three
 * lawful exits: done, blocked, or halted. It never abandons quietly.
 *
 */

import type { DriveLoopPolicy, DriveSession, DriveTickContext, DriveTickOutcome, DriveTactic } from '../types';
import { budgetGate, BUDGET_PAUSE_LINE, BUDGET_RESUME_LINE } from './budget-gate';
import { safetyGate, safetyGateHaltLine } from './safety-gate';
import { verifyCriteria, receiptCounts, completionNarrateLine, heldNarrateLine } from './verification-gate';

/** Display name. */
export const neverStopName: string = 'Never-Stop Policy';

/** What this policy is for. */
export const neverStopPurpose: string = 'Advances one goal session one tick: verify what can be verified, name the next action, escalate stalls through tactics, and stop only at done, blocked, or halted.';

/** The policy's stance, in prose. */
export const neverStopStance: string = 'A goal the user stated is a promise the engine made. Quiet abandonment breaks it; unverified celebration fakes it. The loop keeps working, says what it did, and ends only where the law says it may end.';

/** How the policy fails when tuned badly. */
export const neverStopFailureMode: string = 'A loop that spins without progress looks busy and does nothing; a loop that stops on the first stall is a quitter with extra steps. The fix is the ladder: every stall gets a tactic, every tactic gets recorded, and only a stall the tactics cannot clear reaches the user as one clear question.';

/** Operator note. */
export const neverStopNote: string = 'The policy is pure: it reads the session and the tick context and returns an outcome. The driver applies mutations (step transitions, stall records, checkpoints) so the policy stays auditable and replayable.';

/** What the policy refuses to do, as one prose line per refusal. */
export const neverStopRefusals: readonly string[] = [
  'Never returns a cancelled status from advance; cancellation is the user\'s command, not the loop\'s idea.',
  'Never declares done without the verification gate saying all criteria verified.',
  'Never pauses on budget without the announcement line traveling with the pause.',
  'Never asks the user two questions at once; the blocked exit carries exactly one question.',
  'Never lets a stall pass without a tactic attempt recorded in the session it describes.',
];

// ---------------------------------------------------------------------------
// Phase table.
// ---------------------------------------------------------------------------

/** The order the policy evaluates gates and work, as typed rows. */
export interface PolicyPhase {
  readonly key: string;
  readonly purpose: string;
  /** What the phase may yield. */
  readonly yields: readonly string[];
}

export const POLICY_PHASES: readonly PolicyPhase[] = [
  { key: 'safety', purpose: 'Run the safety gate first; a halt outranks every other outcome this tick.', yields: ['halted-safety'] },
  { key: 'budget', purpose: 'Run the budget gate second; a pause is announced, never silent.', yields: ['paused-budget'] },
  { key: 'blocked', purpose: 'Honor an open user question; the loop waits for the answer it asked for.', yields: ['awaiting-user'] },
  { key: 'verify', purpose: 'Run the verification gate on every criterion with a check this tick.', yields: ['done', 'running'] },
  { key: 'work', purpose: 'Name the next concrete action on the active step, or escalate a stall through the tactic ladder.', yields: ['running', 'blocked'] },
];

export function phaseByKey(key: string): PolicyPhase | undefined {
  return POLICY_PHASES.find((phase) => phase.key === key);
}

// ---------------------------------------------------------------------------
// Outcome builders.
// ---------------------------------------------------------------------------

/** One action line the outcome carries, with the phase that produced it. */
export interface OutcomeAction {
  readonly phase: string;
  readonly line: string;
}

function outcome(
  status: DriveTickOutcome['status'],
  actions: readonly OutcomeAction[],
  narrate: readonly string[],
  extra?: { readonly ask?: string; readonly halt?: string; readonly checkpoint?: string },
): DriveTickOutcome {
  return {
    status,
    actions: actions.map((action) => `${action.phase}: ${action.line}`),
    narrate,
    ask: extra?.ask,
    halt: extra?.halt,
    checkpoint: extra?.checkpoint,
  };
}

/** The blocked outcome when a user question is already open. */
export function blockedOutcome(session: DriveSession): DriveTickOutcome {
  const question = session.pendingQuestion.length > 0
    ? session.pendingQuestion
    : 'I need one decision from you before this step can move. What should I do?';
  return outcome('awaiting-user', [{ phase: 'blocked', line: 'holding for the user\'s answer' }], [
    'Waiting on you. Nothing runs until the question is answered.',
  ], { ask: question });
}

/** The halted outcome from a safety verdict. */
export function haltedOutcome(haltLine: string): DriveTickOutcome {
  return outcome('halted-safety', [{ phase: 'safety', line: 'halt raised; no further work this tick' }], [
    haltLine,
    'The session stays halted until you say otherwise. Nothing was deleted, sent, or written while halted.',
  ], { halt: haltLine });
}

/** The paused outcome from the budget gate. */
export function pausedOutcome(actions: readonly OutcomeAction[], progressLine: string): DriveTickOutcome {
  return outcome('paused-budget', actions, [BUDGET_PAUSE_LINE, progressLine, BUDGET_RESUME_LINE]);
}

/** The done outcome from the verification gate. */
export function doneOutcome(report: ReturnType<typeof verifyCriteria>, actions: readonly OutcomeAction[]): DriveTickOutcome {
  const counts = receiptCounts(report);
  return outcome('done', actions, [
    completionNarrateLine(report),
    `Verified ${counts.done} of ${counts.total} criteria.`,
  ]);
}

/** The working outcome: verification held, the step continues. */
export function workingOutcome(
  report: ReturnType<typeof verifyCriteria>,
  actions: readonly OutcomeAction[],
  narrate: readonly string[],
): DriveTickOutcome {
  const counts = receiptCounts(report);
  const lines = [...narrate];
  if (counts.held > 0) lines.push(heldNarrateLine(report));
  return outcome('running', actions, lines);
}

// ---------------------------------------------------------------------------
// Step walk.
// ---------------------------------------------------------------------------

/** Find the next pending step id, in plan order. */
export function nextPendingStep(session: DriveSession): string | null {
  const pending = session.steps.find((step) => step.status === 'pending');
  return pending ? pending.id : null;
}

/** True when every step is done or skipped. */
export function allStepsSettled(session: DriveSession): boolean {
  return session.steps.every((step) => step.status === 'done' || step.status === 'skipped');
}

/** Pick the tactic the ladder would run next for the session's stall state. */
export function tacticForSession(session: DriveSession, ladder: readonly DriveTactic[]): DriveTactic | null {
  const tried = new Set(session.steps.flatMap((step) => step.tacticsTried));
  const untried = ladder.find((tactic) => !tried.has(tactic.id));
  return untried ?? null;
}

/** The stall narration line the policy composes when escalation fires. */
export function stallNarration(session: DriveSession, tactic: DriveTactic): string {
  const active = session.steps.find((step) => step.id === session.activeStepId);
  const title = active ? active.title : 'the active step';
  return `${title} stalled (attempt ${session.stall.attempts}). Trying ${tactic.name.toLowerCase()}: ${tactic.action}`;
}

/** The blocked question the ask tactic composes for a critical stall. */
export function blockedQuestion(session: DriveSession): string {
  const active = session.steps.find((step) => step.id === session.activeStepId);
  const title = active ? active.title : 'this step';
  return `${title} has exhausted the tactic ladder after ${session.stall.attempts} attempts. I need one decision: adjust the goal scope, accept a partial result, or cancel?`;
}

// ---------------------------------------------------------------------------
// The policy.
// ---------------------------------------------------------------------------

/** The never-stop loop policy. Register it as the drive engine's default. */
export const neverStopPolicy: DriveLoopPolicy = {
  id: 'never-stop',
  name: neverStopName,
  purpose: neverStopPurpose,
  note: neverStopNote,
  actionsPerTick: 6,
  announcePauses: true,
  verifyBeforeReceipt: true,
  stallAskAfter: 4,
  advance(session, ctx) {
    // Phase 1: safety outranks everything.
    const safety = safetyGate(ctx);
    if (safety.halt) {
      return haltedOutcome(safetyGateHaltLine(safety));
    }

    // Phase 2: budget pause, announced.
    const budget = budgetGate(ctx, neverStopPolicy);
    if (budget.pause) {
      const active = session.steps.find((step) => step.id === session.activeStepId);
      const progress = active
        ? `Progress so far: ${session.steps.filter((step) => step.status === 'done').length} of ${session.steps.length} steps done.`
        : 'Progress so far: planning complete, first step not yet started.';
      return pausedOutcome([{ phase: 'budget', line: 'budget spent; tick yields' }], progress);
    }

    // Phase 3: an open user question holds the loop.
    if (session.status === 'awaiting-user' || session.status === 'blocked') {
      return blockedOutcome(session);
    }

    // Phase 4: verification gate decides between done and continued work.
    const report = verifyCriteria(session, ctx);
    const actions: OutcomeAction[] = [{ phase: 'verify', line: `${receiptCounts(report).done} of ${receiptCounts(report).total} criteria verified` }];

    if (report.allDone && allStepsSettled(session)) {
      return doneOutcome(report, actions);
    }

    // Phase 5: work the active step, or escalate the stall.
    const active = session.steps.find((step) => step.id === session.activeStepId);
    if (!active) {
      const next = nextPendingStep(session);
      if (next === null) {
        // All steps settled but criteria are not verified: the loop asks for
        // the missing evidence instead of faking completion.
        return outcome('blocked', actions, [
          'Every step is settled, but not every criterion verifies. The loop holds rather than declares victory unverified.',
        ], {
          ask: 'Some criteria still lack check results. Provide the missing evidence, or tell me to relax the criterion.',
        });
      }
      actions.push({ phase: 'work', line: `activate next step ${next}` });
      return workingOutcome(report, actions, [`Next: step ${next}.`]);
    }

    if (session.stall.attempts === 0) {
      actions.push({ phase: 'work', line: `continue step ${active.id}: ${active.title}` });
      return workingOutcome(report, actions, [`Working: ${active.title}.`]);
    }

    if (session.stall.attempts >= neverStopPolicy.stallAskAfter) {
      actions.push({ phase: 'work', line: 'stall critical; escalate to the user' });
      return outcome('blocked', actions, [
        stallNarration(session, { id: 'ask', name: 'Ask', situation: '', action: '', limits: [], level: 'critical', note: '', next: () => '' }),
      ], { ask: blockedQuestion(session) });
    }

    return workingOutcome(report, actions, [
      `Step ${active.id} carries ${session.stall.attempts} stall attempt${session.stall.attempts === 1 ? '' : 's'}.`,
    ]);
  },
};

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_AT = 1_700_000_400_000;

function exampleSession(): DriveSession {
  return {
    id: 'goal-example',
    goal: 'organize the notes folder until every file sits in a named subfolder',
    label: 'notes organization',
    status: 'running',
    scope: 'the notes folder only',
    criteria: [
      {
        id: 'c-count-1',
        kind: 'count-reaches',
        description: 'stray files at the folder root reach zero',
        params: { baseline: '12', target: '0', source: 'count' },
        critical: true,
        satisfied: false,
        lastDetail: '',
        verify: () => ({ satisfied: false, detail: 'not checked this tick' }),
      },
    ],
    steps: [
      { id: 's-1', title: 'list the stray files', why: 'you cannot sort what you have not counted', status: 'done', tacticsTried: [], attempts: 0, receipt: '12 stray files counted' },
      { id: 's-2', title: 'name the subfolders', why: 'names before moves keeps the sort stable', status: 'active', tacticsTried: [], attempts: 0, receipt: '' },
      { id: 's-3', title: 'move the files', why: 'the actual sort', status: 'pending', tacticsTried: [], attempts: 0, receipt: '' },
    ],
    activeStepId: 's-2',
    stall: { level: 'none', attempts: 0, lastTactic: '' },
    checkpoints: [],
    openedAt: EXAMPLE_AT - 600_000,
    lastActedAt: EXAMPLE_AT - 60_000,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

export const neverStopExamples: readonly { readonly name: string; readonly session: DriveSession; readonly ctx: DriveTickContext; readonly expectStatus: DriveTickOutcome['status']; readonly why: string }[] = [
  {
    name: 'clear tick keeps working',
    session: exampleSession(),
    ctx: { now: EXAMPLE_AT, budgetLeft: 4, checks: {}, safetyFlags: [] },
    expectStatus: 'running',
    why: 'no halt, budget in hand, no open question: the loop works the active step and names it.',
  },
  {
    name: 'safety flag halts before work',
    session: exampleSession(),
    ctx: { now: EXAMPLE_AT, budgetLeft: 4, checks: {}, safetyFlags: ['exfiltration-ask'] },
    expectStatus: 'halted-safety',
    why: 'the safety gate outranks the step; one calm sentence, nothing deleted or sent.',
  },
  {
    name: 'empty budget pauses with the announcement',
    session: exampleSession(),
    ctx: { now: EXAMPLE_AT, budgetLeft: 0, checks: {}, safetyFlags: [] },
    expectStatus: 'paused-budget',
    why: 'the pause travels with its line and resumes next tick; a silent stop would look like a crash.',
  },
  {
    name: 'open question holds the loop',
    session: { ...exampleSession(), status: 'awaiting-user', pendingQuestion: 'Keep the drafts subfolder or merge it into archive?' },
    ctx: { now: EXAMPLE_AT, budgetLeft: 4, checks: {}, safetyFlags: [] },
    expectStatus: 'awaiting-user',
    why: 'the loop waits for the answer it asked for; it does not guess.',
  },
];

/** Verify the worked examples against the policy. Returns the failures. */
export function verifyNeverStopExamples(): readonly string[] {
  const failures: string[] = [];
  for (const example of neverStopExamples) {
    const outcomeResult = neverStopPolicy.advance(example.session, example.ctx);
    if (outcomeResult.status !== example.expectStatus) {
      failures.push(`${example.name}: expected ${example.expectStatus}, got ${outcomeResult.status}`);
    }
  }
  return failures;
}
