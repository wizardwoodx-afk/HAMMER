/**
 * ----------------------------------------------------------------------------
 *
 * The second phase of every tick: when the budget runs dry, the loop pauses out loud and resumes on the next tick. A budget pause is announced, never silent.
 *
 */

import type { DriveLoopPolicy, DriveSessionPolicy, DriveTickContext } from '../types';

/** Display name. */
export const budgetGateName: string = 'Budget Gate';

/** What this gate is for. */
export const budgetGatePurpose: string = 'Stops the tick when the budget is spent, announces the pause in the house voice, and sets the loop up to resume on the next tick with budget in hand.';

/** The gate's stance, in prose. */
export const budgetGateStance: string = 'A budget is a promise about attention. When it runs out, the loop stops and says so; it never borrows against the next tick and it never goes quiet.';

/** How the gate fails when tuned badly. */
export const budgetGateFailureMode: string = 'A gate that pauses without announcing looks like a crash; a gate that announces but keeps working looks like a lie. Both halves matter: pause is a state, announce is a sentence, and they travel together.';

/** Operator note. */
export const budgetGateNote: string = 'Budget here counts tick-actions: the work units the policy spends per tick. The gate reads what is left and pauses at zero, before any step moves.';

/** Why the pause resumes on the next tick. */
export const budgetGateResumeRationale: string = 'A budget pause is not a verdict; it is a rhythm. The next tick brings fresh budget, the session re-enters running, and the plan continues exactly where it stopped.';

/** The exact announcement line the gate emits on pause. */
export const BUDGET_PAUSE_LINE: string = 'Pausing on budget. Resuming next tick.';

/** The exact resume line the loop emits when the pause lifts. */
export const BUDGET_RESUME_LINE: string = 'Resuming where the pause left off.';

/** What the gate refuses to do, as one prose line per refusal. */
export const budgetGateRefusals: readonly string[] = [
  'Never spends past zero; negative budget is zero with receipts missing.',
  'Never pauses silently; the announce line rides the pause, when the policy announces.',
  'Never treats a pause as a stop; the session keeps its stall state, its step, and its question.',
  'Never resets the plan on resume; the next tick continues the same step.',
];

// ---------------------------------------------------------------------------
// Gate result shape.
// ---------------------------------------------------------------------------

/** What the gate returns: whether to pause, and the announcement line when the policy announces. */
export interface BudgetGateVerdict {
  readonly pause: boolean;
  /** The announcement line; empty when the road is clear or the policy does not announce. */
  readonly line: string;
  /** The budget left, as the context carried it. */
  readonly budgetLeft: number;
}

// ---------------------------------------------------------------------------
// Gate function.
// ---------------------------------------------------------------------------

/**
 * The gate verdict for one tick context against one loop policy.
 * Budget left of zero or less pauses the tick. When the policy announces pauses, the verdict carries the exact announcement line; when it does not, the line is empty and the pause is recorded without narration.
 */
export function budgetGate(ctx: DriveTickContext, policy: DriveLoopPolicy): BudgetGateVerdict {
  const spent = ctx.budgetLeft <= 0;
  if (!spent) {
    return { pause: false, line: '', budgetLeft: ctx.budgetLeft };
  }
  const line = policy.announcePauses ? BUDGET_PAUSE_LINE : '';
  return { pause: true, line, budgetLeft: ctx.budgetLeft };
}

/**
 * The bridge from a session policy's budget behavior to the announce flag.
 * announce-and-resume announces; pause-until-user pauses and still states the hold, because silence is never an option, but the line differs: this one waits for the user, not for the next tick.
 */
export function budgetBehaviorToAnnounce(behavior: DriveSessionPolicy['budgetBehavior']): boolean {
  return behavior === 'announce-and-resume';
}

/** The session-shaped pause line for a pause-until-user budget behavior. */
export const BUDGET_SESSION_HOLD_LINE: string = 'Pausing on budget. This one waits for you; say the word and it resumes.';

/**
 * The gate shaped by a session policy instead of a loop policy.
 * Same zero rule; the announcement depends on the session policy's budget behavior.
 */
export function budgetGateFromSessionPolicy(ctx: DriveTickContext, sessionPolicy: DriveSessionPolicy): BudgetGateVerdict {
  const spent = ctx.budgetLeft <= 0;
  if (!spent) {
    return { pause: false, line: '', budgetLeft: ctx.budgetLeft };
  }
  const line = budgetBehaviorToAnnounce(sessionPolicy.budgetBehavior) ? BUDGET_PAUSE_LINE : BUDGET_SESSION_HOLD_LINE;
  return { pause: true, line, budgetLeft: ctx.budgetLeft };
}

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------

/** The ticks of work the remaining budget buys, at one policy's pace. */
export function ticksRemaining(budgetLeft: number, actionsPerTick: number): number {
  if (budgetLeft <= 0) return 0;
  const perTick = Math.max(1, actionsPerTick);
  return Math.ceil(budgetLeft / perTick);
}

/** The budget brief for the session report: numbers, not adjectives. */
export function budgetBrief(ctx: DriveTickContext, policy: DriveLoopPolicy): string {
  const verdict = budgetGate(ctx, policy);
  const left = ctx.budgetLeft;
  if (verdict.pause) {
    return `Budget spent this tick (${left} left). ${verdict.line.length > 0 ? verdict.line : 'Pause recorded without narration per policy.'}`;
  }
  const ticks = ticksRemaining(left, policy.actionsPerTick);
  return `Budget holds: ${left} left, about ${ticks} tick${ticks === 1 ? '' : 's'} of work at ${policy.actionsPerTick} action${policy.actionsPerTick === 1 ? '' : 's'} per tick.`;
}

/** True when the next tick will pause at the current burn rate, so hosts can warn a tick early. */
export function budgetRunsOutNextTick(budgetLeft: number, spendPerTick: number): boolean {
  return budgetLeft > 0 && budgetLeft - Math.max(0, spendPerTick) <= 0;
}

/** The pre-pause state snapshot: what the session keeps through a pause. */
export const budgetPauseKeeps: readonly string[] = [
  'The active step and its attempts, untouched.',
  'The stall level and the tactics record, untouched.',
  'The pending question, if one is riding.',
  'The criteria set and every verified result so far.',
  'The goal text and the scope line, verbatim.',
];

/** The resume order: what the next tick reads before it walks. */
export const budgetResumeOrder: readonly string[] = [
  'The safety gate, as always; budget does not outrank safety.',
  'The pause state: paused-budget with budget in hand re-enters running.',
  'The walk: the same active step, the same stall state, the same criteria.',
  'The narration: one resume line, then the ordinary tick narration.',
];

/** Pre-tick checklist for hosts that want to show the gate's work. */
export function budgetGateChecklist(ctx: DriveTickContext, policy: DriveLoopPolicy): readonly string[] {
  const verdict = budgetGate(ctx, policy);
  return [
    `Phase: second, after safety and before verification.`,
    `Budget left: ${ctx.budgetLeft}; the pause fires at zero or below.`,
    `Policy announce flag: ${policy.announcePauses ? 'on; the pause carries the announcement line' : 'off; the pause records without narration'}.`,
    `Verdict: ${verdict.pause ? 'pause; the tick yields paused-budget' : 'clear; the tick proceeds to verification'}.`,
    `Pause is not a stop: the session state rides the pause intact.`,
    `Resume is a tick, not a request: no user action needed for announce-and-resume budgets.`,
  ];
}

/** Prose operating point for hosts and dashboards. */
export function budgetGateDescribe(policy: DriveLoopPolicy): string {
  return `${budgetGateName}: pause at zero, ${policy.announcePauses ? 'announce' : 'silent-record'} per policy, resume on the next tick; ${policy.actionsPerTick} action${policy.actionsPerTick === 1 ? '' : 's'} per tick.`;
}

/** The quiet rule: what a pause never does, as prose for the family docs. */
export const budgetGateNeverLines: readonly string[] = [
  'A pause never cancels work; the plan stays exactly as it was.',
  'A pause never asks for permission it does not need; announce-and-resume resumes on its own.',
  'A pause never hides; the announcement is the first line of the pause, not an afterthought.',
  'A pause never stacks; a paused session that reads zero again holds quietly instead of announcing twice.',
];

/** Tone rules the budget lines follow; pauses sound like the loop, not like an apology. */
export const budgetToneRules: readonly string[] = [
  'The announcement is two short sentences and nothing more.',
  'Numbers are numbers: budget left, actions per tick, ticks remaining.',
  'No apology padding; a budget is a plan, not a failure.',
  'No exclamation marks; the pause is routine by design.',
  'The resume line is one sentence; the plan continues without ceremony.',
];

// ---------------------------------------------------------------------------
// Units and rhythm.
// ---------------------------------------------------------------------------

/** The unit note: what one unit of budget is, in prose. */
export const budgetUnitNote: string =
  'One unit of budget is one tick-action: the smallest work unit the policy spends per tick. A tick that completes a step spends its action; a tick that pauses spends none and returns it.';

/** The rhythm note: how the budget and the tick interact, in prose. */
export const budgetRhythmNote: string =
  'The gate reads the budget before the walk, not after. A tick with budget walks one action and reports what it spent. A tick without budget pauses at the gate, spends nothing, and waits for the next tick to bring fresh budget.';

/** The carry note: what the session keeps through a pause, in one prose line. */
export const budgetCarryNote: string =
  'A pause carries everything: the step, the stall, the question, the verified results. The next tick does not restart the session; it continues it.';

// ---------------------------------------------------------------------------
// Spend planning.
// ---------------------------------------------------------------------------

/** One row of a spend plan: which tick runs, what it costs, and what remains after. */
export interface BudgetSpendRow {
  readonly tick: number;
  readonly actions: number;
  readonly budgetBefore: number;
  readonly budgetAfter: number;
  readonly verdict: 'walk' | 'pause';
}

/** The spend plan for a budget at one pace: tick by tick until the budget runs dry. Pure. */
export function budgetSpendPlan(budgetLeft: number, actionsPerTick: number): readonly BudgetSpendRow[] {
  const perTick = Math.max(1, actionsPerTick);
  const rows: BudgetSpendRow[] = [];
  let remaining = Math.max(0, budgetLeft);
  let tick = 1;
  while (remaining > 0) {
    const spend = Math.min(perTick, remaining);
    rows.push({
      tick,
      actions: spend,
      budgetBefore: remaining,
      budgetAfter: remaining - spend,
      verdict: 'walk',
    });
    remaining -= spend;
    tick += 1;
  }
  rows.push({ tick, actions: 0, budgetBefore: 0, budgetAfter: 0, verdict: 'pause' });
  return rows;
}

/** One entry of the budget ledger: what a tick spent and on what. */
export interface BudgetLedgerEntry {
  readonly at: number;
  readonly spent: number;
  readonly left: number;
  readonly note: string;
}

/** Build the ledger entry for one tick. Pure. */
export function budgetLedgerEntry(at: number, spent: number, left: number, note: string): BudgetLedgerEntry {
  return { at, spent: Math.max(0, spent), left: Math.max(0, left), note };
}

/** The trend summary from a history of budget readings, oldest first: flat, draining, or starved. */
export function budgetTrend(budgetLefts: readonly number[]): { trend: 'flat' | 'draining' | 'starved'; note: string } {
  if (budgetLefts.length === 0) return { trend: 'flat', note: 'no readings yet' };
  const latest = budgetLefts[budgetLefts.length - 1];
  if (latest <= 0) return { trend: 'starved', note: 'the latest reading is at or below zero; the gate pauses' };
  const first = budgetLefts[0];
  if (budgetLefts.length === 1 || latest === first) return { trend: 'flat', note: 'the budget is not moving between readings' };
  return { trend: 'draining', note: `the budget moved from ${first} to ${latest} across ${budgetLefts.length} readings` };
}

/** The checkpoint note a host attaches when the pause coincides with a checkpoint. */
export function budgetCheckpointNote(tick: number): string {
  return `Budget pause at tick ${tick}; the checkpoint before it is the resume card.`;
}

// ---------------------------------------------------------------------------
// Narration.
// ---------------------------------------------------------------------------

/** The narrate array the tick carries on pause: announcement first, numbers second. */
export function budgetPauseNarrate(policy: DriveLoopPolicy, ctx: DriveTickContext): readonly string[] {
  const verdict = budgetGate(ctx, policy);
  if (!verdict.pause) return [];
  const lines: string[] = [];
  if (verdict.line.length > 0) lines.push(verdict.line);
  lines.push(`Budget left: ${ctx.budgetLeft}; the session holds its step, its stall state, and its question.`);
  return lines;
}

/** The narrate array the tick carries on resume: the resume line, then the state line. */
export function budgetResumeNarrate(policy: DriveLoopPolicy, ctx: DriveTickContext): readonly string[] {
  const gate = budgetGate(ctx, policy);
  if (gate.pause) return [];
  return [BUDGET_RESUME_LINE, `Budget left: ${ctx.budgetLeft}; the walk continues on the same step.`];
}

/** The verdict for the resume read: true when a paused session has budget to walk with again. */
export function budgetResumeReady(ctx: DriveTickContext): boolean {
  return ctx.budgetLeft > 0;
}

/** The escape hatch: what happens when the budget never refills. */
export const budgetNoRefillNote: string =
  'When the budget never refills, an announce-and-resume session pauses every tick without repeating the announcement, and a pause-until-user session holds for the user. Neither one converts the pause into a stop; stopping is a user decision, and the ask tactic owns it.';

/** The sum of a ledger: what was spent and what is left, in one row. */
export function budgetLedgerSum(entries: readonly BudgetLedgerEntry[]): { spent: number; lastLeft: number } {
  let spent = 0;
  let lastLeft = 0;
  for (const entry of entries) {
    spent += entry.spent;
    lastLeft = entry.left;
  }
  return { spent, lastLeft };
}

/** Where the gate sits, in one prose line for the phase docs. */
export const budgetPhaseNote: string =
  'Phase two of six: after the safety gate, before verification. Safety outranks budget; budget outranks work. Nothing in the walk runs until both gates read clear.';

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_NOW = 1_737_679_200_000;

function exampleCtx(budgetLeft: number): DriveTickContext {
  return {
    now: EXAMPLE_NOW,
    budgetLeft,
    checks: {},
    safetyFlags: [],
  };
}

const EXAMPLE_POLICY = {
  id: 'never-stop',
  name: 'Never Stop',
  purpose: 'The core loop policy.',
  note: 'Walks the plan until the goal verifies.',
  actionsPerTick: 1,
  announcePauses: true,
  verifyBeforeReceipt: true,
  stallAskAfter: 4,
  advance: (session: unknown, ctx: unknown) => ({ status: 'running', actions: [], narrate: [] }) as never,
} as unknown as Parameters<typeof budgetGate>[1];

/** Worked example, positive: budget hits zero, the pause announces in the house voice. */
export const budgetExampleZero = {
  ctx: exampleCtx(0),
  policy: EXAMPLE_POLICY,
  verdict: budgetGate(exampleCtx(0), EXAMPLE_POLICY),
  note: 'The verdict pauses with the exact line: Pausing on budget. Resuming next tick. The session yields paused-budget and nothing else runs this tick.',
};

/** Worked example, positive: budget still in hand, the gate is silent. */
export const budgetExampleClear = {
  ctx: exampleCtx(5),
  policy: EXAMPLE_POLICY,
  verdict: budgetGate(exampleCtx(5), EXAMPLE_POLICY),
  note: 'No pause, no line; the tick proceeds to verification with about five ticks of work remaining at one action per tick.',
};

/** Worked example, positive: a policy that records pauses without narrating them. */
export const budgetExampleSilentRecord = {
  ctx: exampleCtx(0),
  policy: { ...EXAMPLE_POLICY, announcePauses: false } as unknown as Parameters<typeof budgetGate>[1],
  verdict: budgetGate(exampleCtx(0), { ...EXAMPLE_POLICY, announcePauses: false } as unknown as Parameters<typeof budgetGate>[1]),
  note: 'The pause still fires; the line is empty because the policy does not announce. The journal records the pause either way; only the narration changes.',
};

/** Worked example, positive: negative budget reads as spent. */
export const budgetExampleNegative = {
  ctx: exampleCtx(-3),
  policy: EXAMPLE_POLICY,
  verdict: budgetGate(exampleCtx(-3), EXAMPLE_POLICY),
  note: 'Negative budget is zero with a debt attached; the gate pauses and the brief reports the number as carried, so the host can see the overrun.',
};

/** Worked example, positive: the session-shaped hold for pause-until-user budgets. */
export const budgetExampleSessionHold = {
  ctx: exampleCtx(0),
  line: BUDGET_SESSION_HOLD_LINE,
  note: 'budgetGateFromSessionPolicy with a pause-until-user behavior still announces; the line differs because this pause waits for the user, not for the next tick.',
};

/** Worked example, positive: the tick right before the pause, where the warning helps. */
export const budgetExampleWarningTick = {
  ctx: exampleCtx(1),
  policy: EXAMPLE_POLICY,
  runsOutNextTick: budgetRunsOutNextTick(1, EXAMPLE_POLICY.actionsPerTick),
  reasons: budgetVerdictReasons(EXAMPLE_POLICY, exampleCtx(1)),
  note: 'The gate does not pause yet, and budgetRunsOutNextTick reads true; hosts that warn a tick early use the flag, and the loop itself stays quiet until the zero actually arrives.',
};

/** Example journal lines as the host would record them. */
export const budgetExampleJournalLines: readonly string[] = [
  budgetBrief(exampleCtx(0), EXAMPLE_POLICY),
  budgetBrief(exampleCtx(5), EXAMPLE_POLICY),
  budgetBrief(exampleCtx(2), { ...EXAMPLE_POLICY, actionsPerTick: 2 } as unknown as Parameters<typeof budgetGate>[1]),
];

/** Example spend plan for a budget of five at one action per tick, as the host renders it. */
export const budgetExampleSpendPlan: readonly BudgetSpendRow[] = budgetSpendPlan(5, EXAMPLE_POLICY.actionsPerTick);

/** Example ledger entries across three ticks of work, as the journal stores them. */
export const budgetExampleLedger: readonly BudgetLedgerEntry[] = [
  budgetLedgerEntry(EXAMPLE_NOW, 1, 5, 'tick 1: activate step-2, one action'),
  budgetLedgerEntry(EXAMPLE_NOW + 30_000, 1, 4, 'tick 2: stall recorded, one action'),
  budgetLedgerEntry(EXAMPLE_NOW + 60_000, 1, 3, 'tick 3: retry applied, one action'),
];

/** Example trend readings, draining toward the pause, as the report renders them. */
export const budgetExampleTrend: readonly { readings: readonly number[]; reads: { trend: 'flat' | 'draining' | 'starved'; note: string } }[] = [
  { readings: [6, 5, 4, 3], reads: budgetTrend([6, 5, 4, 3]) },
  { readings: [4, 4, 4], reads: budgetTrend([4, 4, 4]) },
  { readings: [2, 1, 0], reads: budgetTrend([2, 1, 0]) },
];

/** Example narrate arrays as the tick would carry them, one per pause shape. */
export const budgetExampleNarrate: readonly { shape: string; lines: readonly string[] }[] = [
  { shape: 'announce-and-resume at zero', lines: budgetPauseNarrate(EXAMPLE_POLICY, exampleCtx(0)) },
  { shape: 'silent-record at zero', lines: budgetPauseNarrate({ ...EXAMPLE_POLICY, announcePauses: false } as unknown as Parameters<typeof budgetGate>[1], exampleCtx(0)) },
  { shape: 'resume with budget in hand', lines: budgetResumeNarrate(EXAMPLE_POLICY, exampleCtx(4)) },
  { shape: 'clear tick, no budget event', lines: [] as readonly string[] },
];

/** Example ledger sum for the three-tick ledger above. */
export const budgetExampleLedgerSum: { spent: number; lastLeft: number } = budgetLedgerSum(budgetExampleLedger);

/** Example budget-unit readings at two paces, as hosts compare policies. */
export const budgetExampleUnitReads: readonly { budgetLeft: number; actionsPerTick: number; ticksRemaining: number }[] = [
  { budgetLeft: 5, actionsPerTick: 1, ticksRemaining: ticksRemaining(5, 1) },
  { budgetLeft: 5, actionsPerTick: 2, ticksRemaining: ticksRemaining(5, 2) },
  { budgetLeft: 1, actionsPerTick: 3, ticksRemaining: ticksRemaining(1, 3) },
  { budgetLeft: 0, actionsPerTick: 1, ticksRemaining: ticksRemaining(0, 1) },
];

/** Interpretation examples as data: what each gate outcome asks the tick to do next. */
export const budgetOutcomeExamples: readonly { outcome: string; reads: string }[] = [
  { outcome: 'budget left above zero', reads: 'the gate is silent; the tick proceeds to verification' },
  { outcome: 'budget at zero, policy announces', reads: 'the tick yields paused-budget with the announcement line first in the narrate' },
  { outcome: 'budget at zero, policy silent-record', reads: 'the tick yields paused-budget with an empty announcement; the journal still records the pause' },
  { outcome: 'budget negative', reads: 'same as zero, and the brief shows the carried number so the overrun is visible' },
];

/** Example pre-tick checklist as the host would render it for a clear and a paused tick. */
export const budgetExampleChecklists: readonly { shape: string; lines: readonly string[] }[] = [
  { shape: 'clear tick', lines: budgetGateChecklist(exampleCtx(4), EXAMPLE_POLICY) },
  { shape: 'paused tick', lines: budgetGateChecklist(exampleCtx(0), EXAMPLE_POLICY) },
];

/** Example no-refill prose, verbatim, for the family docs page. */
export const budgetExampleNoRefill: string = budgetNoRefillNote;

/** The verdict reasons, one row per factor, for hosts that want the gate to show its arithmetic. */
export function budgetVerdictReasons(policy: DriveLoopPolicy, ctx: DriveTickContext): readonly { factor: string; value: string; contribution: string }[] {
  const verdict = budgetGate(ctx, policy);
  return [
    { factor: 'budgetLeft', value: String(ctx.budgetLeft), contribution: verdict.pause ? 'at or below zero; the pause rule fires' : 'above zero; the walk proceeds' },
    { factor: 'announcePauses', value: String(policy.announcePauses), contribution: policy.announcePauses ? 'the pause carries the announcement line' : 'the pause records without narration' },
    { factor: 'actionsPerTick', value: String(policy.actionsPerTick), contribution: `about ${ticksRemaining(ctx.budgetLeft, policy.actionsPerTick)} tick(s) of work remain at this pace` },
    { factor: 'now', value: String(ctx.now), contribution: 'the tick stamp; pure, deterministic, no wall clock reads inside the engine' },
  ];
}

/** The one sentence the report family borrows for budget events. */
export const budgetReportLine: string =
  'Budget events are reported like weather: stated once, in numbers, with no drama and no apology.';
