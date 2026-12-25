/**
 * Run reporting for evolution campaigns (DGM arXiv:2505.22954 analysis
 * figures; ReHarness arXiv:2610.12668 cost/outcome telemetry). Builds a
 * structured report from iteration results + archive state: acceptance
 * funnel, score trajectory, gate-rejection breakdown, spend accounting and
 * a human-readable text summary. Pure aggregation — no side effects.
 */
import type { GateDecision, VariantRecord } from '../schemas.js';
import type { IterationResult, RunSummary, IterationOutcome } from './loop.js';

export interface GateRejectionSlice {
  gate: string;
  count: number;
  /** Most frequent short reason prefixes, highest count first. */
  topReasons: Array<{ reason: string; count: number }>;
}

export interface ScorePoint {
  iteration: number;
  variantId?: string;
  compositeScore: number;
}

export interface RunReport {
  runId: string;
  iterations: number;
  outcomes: Record<IterationOutcome, number>;
  acceptanceRate: number;
  /** Best composite seen (accepted or not) + which variant achieved it. */
  best: { compositeScore: number; variantId?: string };
  trajectory: ScorePoint[];
  gateRejections: GateRejectionSlice[];
  spend: {
    proposalTokens: number;
    evaluationTokens: number;
    totalTokens: number;
    costCents: number;
    /** Tokens per accepted variant; Infinity-normalized as 0 when none. */
    tokensPerAcceptance: number;
  };
  budgetExhausted: boolean;
  stoppedBecause: RunSummary['stoppedBecause'] | 'incomplete';
}

const OUTCOME_ORDER: IterationOutcome[] = [
  'accepted',
  'rejected',
  'no-proposal',
  'error',
  'budget-exhausted',
  'stagnation-escape',
];

/** Collect gate decisions that failed, grouped by gate + reason prefix. */
export function collectGateRejections(iterations: readonly IterationResult[]): GateRejectionSlice[] {
  const byGate = new Map<string, Map<string, number>>();
  for (const it of iterations) {
    for (const d of it.gates ?? []) {
      if (d.passed) continue;
      let reasons = byGate.get(d.gate);
      if (!reasons) {
        reasons = new Map();
        byGate.set(d.gate, reasons);
      }
      const key = d.reason.split(':')[0]!.slice(0, 120);
      reasons.set(key, (reasons.get(key) ?? 0) + 1);
    }
  }
  return [...byGate.entries()].map(([gate, reasons]) => ({
    gate,
    count: [...reasons.values()].reduce((a, b) => a + b, 0),
    topReasons: [...reasons.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([reason, count]) => ({ reason, count })),
  }));
}

/** Build the full run report. `champion` supplies the final archive view;
 *  `iterationScores` (optional) plots the composite score after each
 *  accepted iteration (from archive lookups by the caller). */
export function buildRunReport(input: {
  runId: string;
  iterations: readonly IterationResult[];
  summary?: RunSummary;
  champion?: VariantRecord | null;
  iterationScores?: readonly ScorePoint[];
}): RunReport {
  const iterations = input.iterations;
  const outcomes = Object.fromEntries(OUTCOME_ORDER.map((o) => [o, 0])) as Record<IterationOutcome, number>;
  for (const it of iterations) outcomes[it.outcome]++;

  const accepted = iterations.filter((it) => it.outcome === 'accepted' && it.childVariantId);
  const trajectory: ScorePoint[] = [];
  let best = { compositeScore: 0, variantId: undefined as string | undefined };
  if (input.champion) {
    best = { compositeScore: input.champion.compositeScore, variantId: input.champion.id };
    trajectory.push({ iteration: 0, variantId: input.champion.id, compositeScore: input.champion.compositeScore });
  }
  if (input.iterationScores) {
    trajectory.push(...input.iterationScores);
    for (const p of input.iterationScores) {
      if (p.compositeScore > best.compositeScore) best = { compositeScore: p.compositeScore, variantId: p.variantId };
    }
  }

  const proposalTokens = iterations.reduce((a, it) => a + (it.proposalTokens ?? 0), 0);
  const evaluationTokens = iterations.reduce((a, it) => a + (it.evaluationTokens ?? 0), 0);
  const budget = input.summary?.budget;
  const totalTokens = budget ? budget.tokensSpent : proposalTokens + evaluationTokens;

  return {
    runId: input.runId,
    iterations: iterations.length,
    outcomes,
    acceptanceRate: iterations.length === 0 ? 0 : accepted.length / iterations.length,
    best,
    trajectory,
    gateRejections: collectGateRejections(iterations),
    spend: {
      proposalTokens,
      evaluationTokens,
      totalTokens,
      costCents: budget ? budget.costCents : 0,
      tokensPerAcceptance: accepted.length === 0 ? 0 : Math.round(totalTokens / accepted.length),
    },
    budgetExhausted: iterations.some((it) => it.outcome === 'budget-exhausted'),
    stoppedBecause: input.summary?.stoppedBecause ?? 'incomplete',
  };
}

/** Compact human-readable summary (CLI / HITL review surface). */
export function renderRunReport(report: RunReport): string {
  const lines: string[] = [];
  lines.push(`Run ${report.runId}: ${report.iterations} iterations (${report.stoppedBecause})`);
  const outcomeStr = OUTCOME_ORDER.filter((o) => report.outcomes[o] > 0)
    .map((o) => `${o}=${report.outcomes[o]}`)
    .join(' ');
  lines.push(`  outcomes: ${outcomeStr || 'none'}`);
  lines.push(`  acceptance rate: ${(report.acceptanceRate * 100).toFixed(1)}%`);
  lines.push(`  best composite: ${report.best.compositeScore.toFixed(3)}${report.best.variantId ? ` (${report.best.variantId})` : ''}`);
  lines.push(`  spend: ${report.spend.totalTokens} tokens, ${report.spend.costCents.toFixed(2)} cents (${report.spend.tokensPerAcceptance}/acceptance)`);
  if (report.gateRejections.length > 0) {
    lines.push('  gate rejections:');
    for (const slice of report.gateRejections) {
      lines.push(`    ${slice.gate}: ${slice.count}`);
      for (const r of slice.topReasons) lines.push(`      ${r.count}x ${r.reason}`);
    }
  }
  if (report.budgetExhausted) lines.push('  budget exhausted during run');
  return lines.join('\n');
}

/**
 * GateDecision aggregation helpers used by the reporter and dashboards.
 * Records which gate blocked which variant — the iron-rule audit trail view.
 */
export function gateDecisionLog(iterations: readonly IterationResult[]): GateDecision[] {
  return iterations.flatMap((it) => (it.gates ?? []).filter((d) => !d.passed));
}
