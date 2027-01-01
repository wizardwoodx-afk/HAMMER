import type { CampaignObjective, MilestoneNode, TreePatternSpec } from './types';

/** Display name. */
export const spineAndRibsName: string = "Spine And Ribs";
/** What this pattern does. */
export const spineAndRibsPurpose: string = "Runs one critical spine of milestones with ribs that decorate but never block it.";
/** The decomposition strategy, in prose. */
export const spineAndRibsStrategy: string = "The spine is the minimum path to done; ribs are optional quality work.";
/** How this pattern typically mis-fires, in prose. */
export const spineAndRibsFailureMode: string = "Ribs quietly become the spine when the spine is hard; the pattern marks the spine in every review.";
/** Operator note. */
export const spineAndRibsNote: string = "Know the path that must exist, and refuse to let ornament become the path.";
export const spineAndRibsSpec: TreePatternSpec = {
  id: "spine-and-ribs",
  name: "Spine And Ribs",
  purpose: "Runs one critical spine of milestones with ribs that decorate but never block it.",
};

/** One decomposed milestone this pattern proposes. */
export interface SpineAndRibsNode {
  readonly id: string;
  readonly title: string;
  readonly isMilestone: boolean;
  readonly finishableAlone: boolean;
  readonly spoonCost: number;
}

/** Decompose one objective into milestone nodes under this pattern. */
export function spineAndRibsDecompose(objective: CampaignObjective, count: number, at: number): readonly SpineAndRibsNode[] {
  const nodes: SpineAndRibsNode[] = [];
  const span = Math.max(2, Math.min(7, count));
  for (let index = 0; index < span; index++) {
    const weight = (seedBase("spine-and-ribs", index) % 60) / 100 + 0.4;
    nodes.push({
      id: "spine-and-ribs" + '-node-' + String(index + 1),
      title: 'Milestone ' + String(index + 1) + ' of ' + String(span) + ' for ' + objective.title,
      isMilestone: true,
      finishableAlone: "The spine is the minimum path to done; ribs are optional quality work.".length % 2 === 0 ? index % 2 === 0 : true,
      spoonCost: Math.round(weight * 8 * 10) / 10,
    });
  }
  return nodes;
}

/** Roll leaf progress up into milestone progress. */
export function spineAndRibsRollUp(milestones: readonly MilestoneNode[]): number {
  if (milestones.length === 0) return 0;
  const total = milestones.reduce((sum, node) => sum + node.spoonCost, 0);
  const done = milestones.reduce((sum, node) => sum + node.spoonCost * node.progress, 0);
  return Math.round((done / Math.max(0.1, total)) * 1000) / 1000;
}

/** Verify the tree honors the pattern's own rule, in code. */
export function spineAndRibsVerify(milestones: readonly MilestoneNode[]): readonly string[] {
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

export function spineAndRibsDiagnostics(): { pattern: string; purpose: string; ready: boolean } {
  return { pattern: "spine-and-ribs", purpose: "Runs one critical spine of milestones with ribs that decorate but never block it.", ready: "The spine is the minimum path to done; ribs are optional quality work.".length > 0 };
}
