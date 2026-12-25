// L3 progress reporting: human-readable snapshots over engine state —
// budget usage, team telemetry, search/curation/distill summaries. Pure
// formatting over plain inputs so both engine and CLI can consume it.

import type { BudgetSnapshot } from './budget.js';
import type { CurationResult, SearchConfig, WorkflowEvaluation } from './types.js';

export interface EngineReportInput {
  readonly engineId: string;
  readonly budget: BudgetSnapshot;
  readonly usageBySource: Readonly<Record<string, number>>;
  readonly topologyKind: string;
  readonly teamRoles: readonly string[];
  readonly episodes: number;
  readonly lastEvaluation?: WorkflowEvaluation;
  readonly searchConfig?: SearchConfig;
}

export interface ReportSection {
  readonly title: string;
  readonly lines: readonly string[];
}

/** Render the full engine status report (aligned text sections). */
export function renderEngineReport(input: EngineReportInput): string {
  const sections = reportSections(input);
  return sections.map((s) => `## ${s.title}\n${s.lines.join('\n')}`).join('\n\n');
}

/** Structured sections (CLI can render individually). */
export function reportSections(input: EngineReportInput): readonly ReportSection[] {
  const pct = input.budget.limit > 0 ? (input.budget.used / input.budget.limit) * 100 : 0;
  const budgetLines = [
    `used: ${input.budget.used} / ${input.budget.limit} tokens (${pct.toFixed(1)}%)`,
    `remaining: ${input.budget.remaining}`,
    `status: ${input.budget.exhausted ? 'HARD STOP' : 'ok'}`,
    ...topSources(input.usageBySource, 5).map(([src, tokens]) => `  ${src}: ${tokens}`),
  ];

  const teamLines = [
    `topology: ${input.topologyKind}`,
    `roles: ${input.teamRoles.join(', ') || '(none)'}`,
    `episodes recorded: ${input.episodes}`,
  ];

  const evalLines: string[] = [];
  if (input.lastEvaluation) {
    const e = input.lastEvaluation;
    evalLines.push(
      `workflow: ${e.genomeId}`,
      `score: ${e.score.toFixed(4)}`,
      `tokens/task: ${e.tokensPerTask.toFixed(0)}`,
      `efficiency: ${e.scorePerKiloToken.toFixed(4)} score/ktok`,
    );
    if (input.searchConfig) {
      const ratio = input.searchConfig.baselineEfficiency > 0
        ? e.scorePerKiloToken / input.searchConfig.baselineEfficiency
        : 0;
      const [lo, hi] = input.searchConfig.targetEfficiencyRatio;
      evalLines.push(`efficiency ratio: ${ratio.toFixed(3)} (target band ${lo}–${hi})`);
    }
  } else {
    evalLines.push('no workflow evaluation yet');
  }

  return [
    { title: `L3 Engine ${input.engineId}`, lines: [`generated: ${new Date().toISOString()}`] },
    { title: 'Budget', lines: budgetLines },
    { title: 'Team', lines: teamLines },
    { title: 'Workflow search', lines: evalLines },
  ];
}

/** Top token consumers by source, sorted desc. */
export function topSources(
  usage: Readonly<Record<string, number>>,
  n: number,
): ReadonlyArray<readonly [string, number]> {
  return Object.entries(usage)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n);
}

/** One-line curation summary for logs. */
export function summarizeCuration(result: CurationResult): string {
  const s = result.stats;
  return `curated: ${s.input} → ${s.passedFilters} passed → ${s.deduped} after dedupe → ${s.selected} selected; ${s.pairs} contrastive pairs`;
}

/** Render the search history table (generation, score, efficiency). */
export function renderSearchHistory(
  history: readonly { generation: number; bestFitness: number; bestScore: number; bestEfficiency: number; evaluated: number }[],
): string {
  const header = 'gen | fitness | score | eff(score/ktok) | evals';
  const rows = history.map(
    (h) => `${String(h.generation).padStart(3)} | ${h.bestFitness.toFixed(4)} | ${h.bestScore.toFixed(4)} | ${h.bestEfficiency.toFixed(4)} | ${h.evaluated}`,
  );
  return [header, ...rows].join('\n');
}

/** Budget projection: can N more team tasks fit under the remaining cap? */
export function canAfford(
  budget: BudgetSnapshot,
  estimatedTokensPerTask: number,
  tasks: number,
): { affordable: boolean; shortfall: number } {
  const need = estimatedTokensPerTask * tasks;
  return {
    affordable: need <= budget.remaining,
    shortfall: Math.max(0, need - budget.remaining),
  };
}
