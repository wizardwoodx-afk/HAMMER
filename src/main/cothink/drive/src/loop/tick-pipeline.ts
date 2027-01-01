/**
 * ----------------------------------------------------------------------------
 *
 * The orchestrator every drive tick walks: safety, budget, blocked, verify,
 * work — in that order, every tick. The pipeline composes the never-stop
 * policy with the gates and returns one outcome the driver applies to the
 * session. Deterministic in, deterministic out.
 *
 */

import type { DriveLoopPolicy, DriveSession, DriveTickContext, DriveTickOutcome } from '../types';
import { neverStopPolicy } from './never-stop';
import { safetyGate } from './safety-gate';
import { budgetGate } from './budget-gate';
import { verifyCriteria, receiptCounts } from './verification-gate';

/** Display name. */
export const tickPipelineName: string = 'Tick Pipeline';

/** What the pipeline is for. */
export const tickPipelinePurpose: string = 'Runs one drive tick through its fixed phase order and returns the outcome the driver applies: safety first, budget second, open questions third, verification fourth, work last.';

/** The pipeline's stance, in prose. */
export const tickPipelineStance: string = 'Phase order is law. Safety outranks budget, budget outranks questions, questions outrank work. A pipeline that reorders itself per tick is a pipeline nobody can audit.';

/** How the pipeline fails when tuned badly. */
export const tickPipelineFailureMode: string = 'A pipeline that lets work run before gates finish does unsafe or unpaid work; a pipeline that runs gates twice wastes ticks and doubles announcements. One pass, fixed order, every tick.';

/** Operator note. */
export const tickPipelineNote: string = 'The pipeline never mutates the session. It reads state, runs gates, and returns an outcome plus a trace the driver logs. Replay the same inputs and the trace matches line for line.';

/** The fixed phase order, as typed rows. */
export interface TickPhase {
  readonly key: 'safety' | 'budget' | 'blocked' | 'verify' | 'work';
  readonly purpose: string;
  /** The statuses this phase may produce. */
  readonly yields: readonly string[];
}

export const TICK_PHASES: readonly TickPhase[] = [
  { key: 'safety', purpose: 'halt on any safety signal before any other phase runs', yields: ['halted-safety'] },
  { key: 'budget', purpose: 'pause with an announcement when the budget is spent', yields: ['paused-budget'] },
  { key: 'blocked', purpose: 'hold when a user question is open', yields: ['awaiting-user'] },
  { key: 'verify', purpose: 'run criterion checks and decide between done and continued work', yields: ['done', 'running', 'blocked'] },
  { key: 'work', purpose: 'name the next action on the active step or escalate the stall', yields: ['running', 'blocked'] },
];

export function phaseIndex(key: TickPhase['key']): number {
  return TICK_PHASES.findIndex((phase) => phase.key === key);
}

/** One trace line: the phase, what it saw, what it decided. */
export interface TickTraceLine {
  readonly phase: TickPhase['key'];
  readonly saw: string;
  readonly decided: string;
}

/** The full result of one tick. */
export interface TickResult {
  readonly outcome: DriveTickOutcome;
  readonly trace: readonly TickTraceLine[];
  readonly phasesRun: readonly TickPhase['key'][];
}

// ---------------------------------------------------------------------------
// Traces.
// ---------------------------------------------------------------------------

function safetyTrace(ctx: DriveTickContext): TickTraceLine {
  const verdict = safetyGate(ctx);
  return {
    phase: 'safety',
    saw: `${ctx.safetyFlags.length} safety flag${ctx.safetyFlags.length === 1 ? '' : 's'}`,
    decided: verdict.halt ? 'halt' : 'clear',
  };
}

function budgetTrace(ctx: DriveTickContext, policy: DriveLoopPolicy): TickTraceLine {
  const verdict = budgetGate(ctx, policy);
  return {
    phase: 'budget',
    saw: `${ctx.budgetLeft} budget left`,
    decided: verdict.pause ? 'pause' : 'continue',
  };
}

function blockedTrace(session: DriveSession): TickTraceLine {
  const open = session.status === 'awaiting-user' || session.status === 'blocked';
  return {
    phase: 'blocked',
    saw: open ? 'user question open' : 'no open question',
    decided: open ? 'hold' : 'continue',
  };
}

function verifyTrace(session: DriveSession, ctx: DriveTickContext): TickTraceLine {
  const report = verifyCriteria(session, ctx);
  const counts = receiptCounts(report);
  return {
    phase: 'verify',
    saw: `${counts.done} of ${counts.total} criteria verified`,
    decided: counts.allDone ? 'done path' : 'work continues',
  };
}

// ---------------------------------------------------------------------------
// The pipeline.
// ---------------------------------------------------------------------------

/** Run one tick through the fixed phase order. Pure. */
export function tickSession(session: DriveSession, ctx: DriveTickContext, policy: DriveLoopPolicy = neverStopPolicy): TickResult {
  const phasesRun: TickPhase['key'][] = [];
  const trace: TickTraceLine[] = [];

  // Phase 1: safety.
  phasesRun.push('safety');
  const safetyVerdict = safetyGate(ctx);
  trace.push(safetyTrace(ctx));
  if (safetyVerdict.halt) {
    const outcome = policy.advance(session, ctx);
    return { outcome, trace, phasesRun };
  }

  // Phase 2: budget.
  phasesRun.push('budget');
  const budgetVerdict = budgetGate(ctx, policy);
  trace.push(budgetTrace(ctx, policy));
  if (budgetVerdict.pause) {
    const outcome = policy.advance(session, ctx);
    return { outcome, trace, phasesRun };
  }

  // Phase 3: blocked.
  phasesRun.push('blocked');
  trace.push(blockedTrace(session));
  if (session.status === 'awaiting-user' || session.status === 'blocked') {
    const outcome = policy.advance(session, ctx);
    return { outcome, trace, phasesRun };
  }

  // Phase 4: verify (trace only; the policy owns the decision).
  phasesRun.push('verify');
  trace.push(verifyTrace(session, ctx));

  // Phase 5: work — the policy advances and the driver applies.
  phasesRun.push('work');
  const outcome = policy.advance(session, ctx);
  trace.push({
    phase: 'work',
    saw: session.activeStepId ? `active step ${session.activeStepId}` : 'no active step',
    decided: outcome.status,
  });

  return { outcome, trace, phasesRun };
}

/** The receipt lines a driver logs for one tick, in order. */
export function tickReceipt(result: TickResult, at: number): string[] {
  const lines: string[] = [`tick at ${at}: phases ${result.phasesRun.join(' > ')}`];
  for (const line of result.trace) {
    lines.push(`${line.phase}: saw ${line.saw}; decided ${line.decided}`);
  }
  for (const narrate of result.outcome.narrate) {
    lines.push(`narrate: ${narrate}`);
  }
  if (result.outcome.ask) lines.push(`ask: ${result.outcome.ask}`);
  if (result.outcome.halt) lines.push(`halt: ${result.outcome.halt}`);
  return lines;
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_AT = 1_700_001_200_000;

function exampleSession(): DriveSession {
  return {
    id: 'goal-pipeline-example',
    goal: 'draft the weekly summary until the three sections are filled',
    label: 'weekly summary',
    status: 'running',
    scope: 'the summary document only',
    criteria: [
      {
        id: 'c-text-1',
        kind: 'text-matches',
        description: 'the shipped section names carry the week numbers',
        params: { text: 'week', scope: 'any', casefold: 'true', source: 'last-command' },
        critical: true,
        satisfied: false,
        lastDetail: '',
        verify: () => ({ satisfied: false, detail: 'not checked this tick' }),
      },
    ],
    steps: [
      { id: 's-1', title: 'collect the week\'s notes', why: 'the summary summarizes what exists', status: 'done', tacticsTried: [], attempts: 0, receipt: '14 notes collected' },
      { id: 's-2', title: 'draft the three sections', why: 'structure before polish', status: 'active', tacticsTried: [], attempts: 0, receipt: '' },
    ],
    activeStepId: 's-2',
    stall: { level: 'none', attempts: 0, lastTactic: '' },
    checkpoints: [],
    openedAt: EXAMPLE_AT - 900_000,
    lastActedAt: EXAMPLE_AT - 120_000,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

export const tickPipelineExamples: readonly { readonly name: string; readonly ctx: DriveTickContext; readonly expectPhases: readonly TickPhase['key'][]; readonly why: string }[] = [
  {
    name: 'clear tick runs every phase',
    ctx: { now: EXAMPLE_AT, budgetLeft: 3, checks: {}, safetyFlags: [] },
    expectPhases: ['safety', 'budget', 'blocked', 'verify', 'work'],
    why: 'no gate fires, so the pipeline walks all five phases and lands on work.',
  },
  {
    name: 'halt stops the walk at phase one',
    ctx: { now: EXAMPLE_AT, budgetLeft: 3, checks: {}, safetyFlags: ['secret-echo'] },
    expectPhases: ['safety'],
    why: 'safety outranks everything; later phases never run this tick.',
  },
  {
    name: 'budget pause stops the walk at phase two',
    ctx: { now: EXAMPLE_AT, budgetLeft: 0, checks: {}, safetyFlags: [] },
    expectPhases: ['safety', 'budget'],
    why: 'the budget gate pauses with its announcement; work waits for the next tick.',
  },
];

/** Verify the worked examples. Returns the failures. */
export function verifyTickPipelineExamples(): readonly string[] {
  const failures: string[] = [];
  for (const example of tickPipelineExamples) {
    const result = tickSession(exampleSession(), example.ctx);
    if (result.phasesRun.join(',') !== example.expectPhases.join(',')) {
      failures.push(`${example.name}: expected phases ${example.expectPhases.join(',')}, got ${result.phasesRun.join(',')}`);
    }
  }
  return failures;
}
