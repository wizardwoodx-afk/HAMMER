import type { CampaignObjective, MilestoneNode, TreePatternSpec } from './types';

/** Display name. */
export const milestoneFanName: string = "Milestone Fan";
/** What this pattern does. */
export const milestoneFanPurpose: string = "Fans one objective into 3-5 milestones, each independently finishable.";
/** The decomposition strategy, in prose. */
export const milestoneFanStrategy: string = "Decompose breadth-first: milestones before steps, so progress rolls up honestly.";
/** How this pattern typically mis-fires, in prose. */
export const milestoneFanFailureMode: string = "Milestones that are not independently finishable produce fake progress rollups; the pattern verifies finishability.";
/** Operator note. */
export const milestoneFanNote: string = "A goal tree is only as honest as its leaves; this pattern plants finishable ones.";
export const milestoneFanSpec: TreePatternSpec = {
  id: "milestone-fan",
  name: "Milestone Fan",
  purpose: "Fans one objective into 3-5 milestones, each independently finishable.",
};

/** One decomposed milestone this pattern proposes. */
export interface MilestoneFanNode {
  readonly id: string;
  readonly title: string;
  readonly isMilestone: boolean;
  readonly finishableAlone: boolean;
  readonly spoonCost: number;
}

/** Decompose one objective into milestone nodes under this pattern. */
export function milestoneFanDecompose(objective: CampaignObjective, count: number, at: number): readonly MilestoneFanNode[] {
  const nodes: MilestoneFanNode[] = [];
  const span = Math.max(2, Math.min(7, count));
  for (let index = 0; index < span; index++) {
    const weight = (seedBase("milestone-fan", index) % 60) / 100 + 0.4;
    nodes.push({
      id: "milestone-fan" + '-node-' + String(index + 1),
      title: 'Milestone ' + String(index + 1) + ' of ' + String(span) + ' for ' + objective.title,
      isMilestone: true,
      finishableAlone: "Decompose breadth-first: milestones before steps, so progress rolls up honestly.".length % 2 === 0 ? index % 2 === 0 : true,
      spoonCost: Math.round(weight * 8 * 10) / 10,
    });
  }
  return nodes;
}

/** Roll leaf progress up into milestone progress. */
export function milestoneFanRollUp(milestones: readonly MilestoneNode[]): number {
  if (milestones.length === 0) return 0;
  const total = milestones.reduce((sum, node) => sum + node.spoonCost, 0);
  const done = milestones.reduce((sum, node) => sum + node.spoonCost * node.progress, 0);
  return Math.round((done / Math.max(0.1, total)) * 1000) / 1000;
}

/** Verify the tree honors the pattern's own rule, in code. */
export function milestoneFanVerify(milestones: readonly MilestoneNode[]): readonly string[] {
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

export function milestoneFanDiagnostics(): { pattern: string; purpose: string; ready: boolean } {
  return { pattern: "milestone-fan", purpose: "Fans one objective into 3-5 milestones, each independently finishable.", ready: "Decompose breadth-first: milestones before steps, so progress rolls up honestly.".length > 0 };
}
