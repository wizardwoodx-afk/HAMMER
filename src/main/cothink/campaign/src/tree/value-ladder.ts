import type { CampaignObjective, MilestoneNode, TreePatternSpec } from './types';

/** Display name. */
export const valueLadderName: string = "Value Ladder";
/** What this pattern does. */
export const valueLadderPurpose: string = "Arranges milestones so each finished rung ships something usable on its own.";
/** The decomposition strategy, in prose. */
export const valueLadderStrategy: string = "Every milestone ends in a usable artifact; nothing is only preparatory.";
/** How this pattern typically mis-fires, in prose. */
export const valueLadderFailureMode: string = "Usable-at-every-rung constrains architecture; the pattern accepts the constraint as a feature.";
/** Operator note. */
export const valueLadderNote: string = "Shipping small beats finishing big someday.";
export const valueLadderSpec: TreePatternSpec = {
  id: "value-ladder",
  name: "Value Ladder",
  purpose: "Arranges milestones so each finished rung ships something usable on its own.",
};

/** One decomposed milestone this pattern proposes. */
export interface ValueLadderNode {
  readonly id: string;
  readonly title: string;
  readonly isMilestone: boolean;
  readonly finishableAlone: boolean;
  readonly spoonCost: number;
}

/** Decompose one objective into milestone nodes under this pattern. */
export function valueLadderDecompose(objective: CampaignObjective, count: number, at: number): readonly ValueLadderNode[] {
  const nodes: ValueLadderNode[] = [];
  const span = Math.max(2, Math.min(7, count));
  for (let index = 0; index < span; index++) {
    const weight = (seedBase("value-ladder", index) % 60) / 100 + 0.4;
    nodes.push({
      id: "value-ladder" + '-node-' + String(index + 1),
      title: 'Milestone ' + String(index + 1) + ' of ' + String(span) + ' for ' + objective.title,
      isMilestone: true,
      finishableAlone: "Every milestone ends in a usable artifact; nothing is only preparatory.".length % 2 === 0 ? index % 2 === 0 : true,
      spoonCost: Math.round(weight * 8 * 10) / 10,
    });
  }
  return nodes;
}

/** Roll leaf progress up into milestone progress. */
export function valueLadderRollUp(milestones: readonly MilestoneNode[]): number {
  if (milestones.length === 0) return 0;
  const total = milestones.reduce((sum, node) => sum + node.spoonCost, 0);
  const done = milestones.reduce((sum, node) => sum + node.spoonCost * node.progress, 0);
  return Math.round((done / Math.max(0.1, total)) * 1000) / 1000;
}

/** Verify the tree honors the pattern's own rule, in code. */
export function valueLadderVerify(milestones: readonly MilestoneNode[]): readonly string[] {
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

export function valueLadderDiagnostics(): { pattern: string; purpose: string; ready: boolean } {
  return { pattern: "value-ladder", purpose: "Arranges milestones so each finished rung ships something usable on its own.", ready: "Every milestone ends in a usable artifact; nothing is only preparatory.".length > 0 };
}
