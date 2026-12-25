// Contrastive pairing (SKILL-KD arXiv:2607.28048): for the same task, pair
// positive (winning) vs negative (failing) trajectories with quality margins
// and generated rationales that describe the differentiator.

import { newId } from '../base.js';
import type { Trajectory } from '../base.js';
import type { ContrastivePair } from '../types.js';

export interface PairingOptions {
  readonly minMargin?: number; // minimum quality gap, default 0.2
  readonly maxPairsPerTask?: number; // default 2
}

/** Group trajectories by taskId. */
export function groupByTask(trajectories: readonly Trajectory[]): Map<string, Trajectory[]> {
  const map = new Map<string, Trajectory[]>();
  for (const t of trajectories) {
    map.set(t.taskId, [...(map.get(t.taskId) ?? []), t]);
  }
  return map;
}

function qualityOf(t: Trajectory): number {
  return t.outcome.qualityScore ?? t.outcome.score;
}

/** Summarize the first divergence between two trajectories as a rationale. */
export function divergenceRationale(positive: Trajectory, negative: Trajectory): string {
  const pActions = positive.steps.map((s) => s.action);
  const nActions = negative.steps.map((s) => s.action);
  const pExtra = pActions.filter((a) => !nActions.includes(a)).slice(0, 3);
  const nFirstFail = negative.steps.find((s) => !s.thought || s.thought.length < 10);
  const parts: string[] = [];
  if (pExtra.length > 0) parts.push(`positive takes additional steps: ${pExtra.join(', ')}`);
  if (nFirstFail) parts.push(`negative first lacks reasoning at step ${nFirstFail.index} (${nFirstFail.action})`);
  if (pExtra.length === 0 && !nFirstFail) parts.push('positive has higher final quality despite similar structure');
  parts.push(`quality margin ${(qualityOf(positive) - qualityOf(negative)).toFixed(2)}`);
  return parts.join('; ');
}

/** Build positive-vs-negative contrastive pairs per task (SKILL-KD). */
export function buildContrastivePairs(
  winners: readonly Trajectory[],
  losers: readonly Trajectory[],
  options: PairingOptions = {},
): ContrastivePair[] {
  const minMargin = options.minMargin ?? 0.2;
  const maxPairsPerTask = options.maxPairsPerTask ?? 2;
  const positivesByTask = groupByTask(winners);
  const negativesByTask = groupByTask(losers);
  const pairs: ContrastivePair[] = [];

  for (const [taskId, positives] of positivesByTask) {
    const negatives = negativesByTask.get(taskId) ?? [];
    if (negatives.length === 0) continue;
    const sortedPos = [...positives].sort((a, b) => qualityOf(b) - qualityOf(a));
    const sortedNeg = [...negatives].sort((a, b) => qualityOf(b) - qualityOf(a)); // hardest negatives first
    let made = 0;
    for (const pos of sortedPos) {
      for (const neg of sortedNeg) {
        if (made >= maxPairsPerTask) break;
        const margin = qualityOf(pos) - qualityOf(neg);
        if (margin < minMargin) continue;
        pairs.push({
          id: newId('pair'),
          taskId,
          positive: pos,
          negative: neg,
          margin,
          rationale: divergenceRationale(pos, neg),
        });
        made++;
        break; // one pair per positive, next positive
      }
      if (made >= maxPairsPerTask) break;
    }
  }
  return pairs;
}

/** Token-budget-aware pair selection: prefer high-margin pairs, cap total
 * prompt+completion tokens at the budget. */
export function selectPairsWithinBudget(
  pairs: readonly ContrastivePair[],
  tokenBudget: number,
  tokensPerPair: (p: ContrastivePair) => number,
): ContrastivePair[] {
  const ranked = [...pairs].sort((a, b) => b.margin - a.margin);
  const selected: ContrastivePair[] = [];
  let used = 0;
  for (const p of ranked) {
    const cost = tokensPerPair(p);
    if (used + cost > tokenBudget) continue;
    selected.push(p);
    used += cost;
  }
  return selected;
}

/** Render a pair as a prompt/completion pair for DPO export. */
export function pairToTexts(
  p: ContrastivePair,
  render: (t: Trajectory) => { prompt: string; completion: string },
): { prompt: string; chosen: string; rejected: string } {
  const pos = render(p.positive);
  const neg = render(p.negative);
  return { prompt: pos.prompt || neg.prompt, chosen: pos.completion, rejected: neg.completion };
}
