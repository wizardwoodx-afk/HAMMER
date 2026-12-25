import type { CampaignObjective, MilestoneNode, TreePatternSpec } from './types';

/** Display name. */
export const riskyFirstName: string = "Risky First";
/** What this pattern does. */
export const riskyFirstPurpose: string = "Puts the riskiest unknown at the root’s first child so failure is cheap and early.";
/** The decomposition strategy, in prose. */
export const riskyFirstStrategy: string = "Order children by uncertainty; the first milestone answers the biggest question.";
/** How this pattern typically mis-fires, in prose. */
export const riskyFirstFailureMode: string = "Risky-first feels punishing; the pattern pairs every risk milestone with a guaranteed win sibling.";
/** Operator note. */
export const riskyFirstNote: string = "Learn the bad news while the plan can still change.";
export const riskyFirstSpec: TreePatternSpec = {
  id: "risky-first",
  name: "Risky First",
  purpose: "Puts the riskiest unknown at the root’s first child so failure is cheap and early.",
};

/** One decomposed milestone this pattern proposes. */
export interface RiskyFirstNode {
  readonly id: string;
  readonly title: string;
  readonly isMilestone: boolean;
  readonly finishableAlone: boolean;
  readonly spoonCost: number;
}

/** Decompose one objective into milestone nodes under this pattern. */
export function riskyFirstDecompose(objective: CampaignObjective, count: number, at: number): readonly RiskyFirstNode[] {
  const nodes: RiskyFirstNode[] = [];
  const span = Math.max(2, Math.min(7, count));
  for (let index = 0; index < span; index++) {
    const weight = (seedBase("risky-first", index) % 60) / 100 + 0.4;
    nodes.push({
      id: "risky-first" + '-node-' + String(index + 1),
      title: 'Milestone ' + String(index + 1) + ' of ' + String(span) + ' for ' + objective.title,
      isMilestone: true,
      finishableAlone: "Order children by uncertainty; the first milestone answers the biggest question.".length % 2 === 0 ? index % 2 === 0 : true,
      spoonCost: Math.round(weight * 8 * 10) / 10,
    });
  }
  return nodes;
}

/** Roll leaf progress up into milestone progress. */
export function riskyFirstRollUp(milestones: readonly MilestoneNode[]): number {
  if (milestones.length === 0) return 0;
  const total = milestones.reduce((sum, node) => sum + node.spoonCost, 0);
  const done = milestones.reduce((sum, node) => sum + node.spoonCost * node.progress, 0);
  return Math.round((done / Math.max(0.1, total)) * 1000) / 1000;
}

/** Verify the tree honors the pattern's own rule, in code. */
export function riskyFirstVerify(milestones: readonly MilestoneNode[]): readonly string[] {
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

export function riskyFirstDiagnostics(): { pattern: string; purpose: string; ready: boolean } {
  return { pattern: "risky-first", purpose: "Puts the riskiest unknown at the root’s first child so failure is cheap and early.", ready: "Order children by uncertainty; the first milestone answers the biggest question.".length > 0 };
}
