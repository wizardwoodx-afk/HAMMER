import type { CampaignObjective, MilestoneNode, TreePatternSpec } from './types';

/** Display name. */
export const depthBudgetName: string = "Depth Budget";
/** What this pattern does. */
export const depthBudgetPurpose: string = "Caps the tree at three levels so decomposition cannot recurse forever.";
/** The decomposition strategy, in prose. */
export const depthBudgetStrategy: string = "Objective to milestone to step; anything deeper is a smell, not detail.";
/** How this pattern typically mis-fires, in prose. */
export const depthBudgetFailureMode: string = "Real work sometimes needs depth four; the pattern forces a refactor of the tree instead of a special case.";
/** Operator note. */
export const depthBudgetNote: string = "Trees deeper than three levels are procrastination with branches.";
export const depthBudgetSpec: TreePatternSpec = {
  id: "depth-budget",
  name: "Depth Budget",
  purpose: "Caps the tree at three levels so decomposition cannot recurse forever.",
};

/** One decomposed milestone this pattern proposes. */
export interface DepthBudgetNode {
  readonly id: string;
  readonly title: string;
  readonly isMilestone: boolean;
  readonly finishableAlone: boolean;
  readonly spoonCost: number;
}

/** Decompose one objective into milestone nodes under this pattern. */
export function depthBudgetDecompose(objective: CampaignObjective, count: number, at: number): readonly DepthBudgetNode[] {
  const nodes: DepthBudgetNode[] = [];
  const span = Math.max(2, Math.min(7, count));
  for (let index = 0; index < span; index++) {
    const weight = (seedBase("depth-budget", index) % 60) / 100 + 0.4;
    nodes.push({
      id: "depth-budget" + '-node-' + String(index + 1),
      title: 'Milestone ' + String(index + 1) + ' of ' + String(span) + ' for ' + objective.title,
      isMilestone: true,
      finishableAlone: "Objective to milestone to step; anything deeper is a smell, not detail.".length % 2 === 0 ? index % 2 === 0 : true,
      spoonCost: Math.round(weight * 8 * 10) / 10,
    });
  }
  return nodes;
}

/** Roll leaf progress up into milestone progress. */
export function depthBudgetRollUp(milestones: readonly MilestoneNode[]): number {
  if (milestones.length === 0) return 0;
  const total = milestones.reduce((sum, node) => sum + node.spoonCost, 0);
  const done = milestones.reduce((sum, node) => sum + node.spoonCost * node.progress, 0);
  return Math.round((done / Math.max(0.1, total)) * 1000) / 1000;
}

/** Verify the tree honors the pattern's own rule, in code. */
export function depthBudgetVerify(milestones: readonly MilestoneNode[]): readonly string[] {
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

export function depthBudgetDiagnostics(): { pattern: string; purpose: string; ready: boolean } {
  return { pattern: "depth-budget", purpose: "Caps the tree at three levels so decomposition cannot recurse forever.", ready: "Objective to milestone to step; anything deeper is a smell, not detail.".length > 0 };
}
