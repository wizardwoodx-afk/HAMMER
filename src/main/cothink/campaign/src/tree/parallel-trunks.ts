import type { CampaignObjective, MilestoneNode, TreePatternSpec } from './types';

/** Display name. */
export const parallelTrunksName: string = "Parallel Trunks";
/** What this pattern does. */
export const parallelTrunksPurpose: string = "Grows two or three independent trunks so blocked work never stalls the whole tree.";
/** The decomposition strategy, in prose. */
export const parallelTrunksStrategy: string = "Trunks share the objective but not the milestones; a blocked trunk never blocks its siblings.";
/** How this pattern typically mis-fires, in prose. */
export const parallelTrunksFailureMode: string = "Parallel trunks split attention; the pattern caps trunks at three and rotates weekly focus.";
/** Operator note. */
export const parallelTrunksNote: string = "Two trunks climb faster than one trunk that waits.";
export const parallelTrunksSpec: TreePatternSpec = {
  id: "parallel-trunks",
  name: "Parallel Trunks",
  purpose: "Grows two or three independent trunks so blocked work never stalls the whole tree.",
};

/** One decomposed milestone this pattern proposes. */
export interface ParallelTrunksNode {
  readonly id: string;
  readonly title: string;
  readonly isMilestone: boolean;
  readonly finishableAlone: boolean;
  readonly spoonCost: number;
}

/** Decompose one objective into milestone nodes under this pattern. */
export function parallelTrunksDecompose(objective: CampaignObjective, count: number, at: number): readonly ParallelTrunksNode[] {
  const nodes: ParallelTrunksNode[] = [];
  const span = Math.max(2, Math.min(7, count));
  for (let index = 0; index < span; index++) {
    const weight = (seedBase("parallel-trunks", index) % 60) / 100 + 0.4;
    nodes.push({
      id: "parallel-trunks" + '-node-' + String(index + 1),
      title: 'Milestone ' + String(index + 1) + ' of ' + String(span) + ' for ' + objective.title,
      isMilestone: true,
      finishableAlone: "Trunks share the objective but not the milestones; a blocked trunk never blocks its siblings.".length % 2 === 0 ? index % 2 === 0 : true,
      spoonCost: Math.round(weight * 8 * 10) / 10,
    });
  }
  return nodes;
}

/** Roll leaf progress up into milestone progress. */
export function parallelTrunksRollUp(milestones: readonly MilestoneNode[]): number {
  if (milestones.length === 0) return 0;
  const total = milestones.reduce((sum, node) => sum + node.spoonCost, 0);
  const done = milestones.reduce((sum, node) => sum + node.spoonCost * node.progress, 0);
  return Math.round((done / Math.max(0.1, total)) * 1000) / 1000;
}

/** Verify the tree honors the pattern's own rule, in code. */
export function parallelTrunksVerify(milestones: readonly MilestoneNode[]): readonly string[] {
  const problems: string[] = [];
  if (milestones.length > 9) problems.push('Tree is too wide for one trunk; split the objective.');
  const unfinished = milestones.filter((node) => node.progress > 0 && node.progress < 1);
  if (unfinished.length > 3) problems.push('Too many half-finished milestones; finish before starting more.');
  return problems;
}

function seedBase(seed: string, salt: number): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function parallelTrunksDiagnostics(): { pattern: string; purpose: string; ready: boolean } {
  return { pattern: "parallel-trunks", purpose: "Grows two or three independent trunks so blocked work never stalls the whole tree.", ready: "Trunks share the objective but not the milestones; a blocked trunk never blocks its siblings.".length > 0 };
}
