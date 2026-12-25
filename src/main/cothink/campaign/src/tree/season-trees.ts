import type { CampaignObjective, MilestoneNode, TreePatternSpec } from './types';

/** Display name. */
export const seasonTreesName: string = "Season Trees";
/** What this pattern does. */
export const seasonTreesPurpose: string = "Grows a fresh tree per season and archives the old one with its lessons.";
/** The decomposition strategy, in prose. */
export const seasonTreesStrategy: string = "Trees are seasonal artifacts; cross-season continuity lives in the campaign journal, not the tree.";
/** How this pattern typically mis-fires, in prose. */
export const seasonTreesFailureMode: string = "Season boundaries feel arbitrary mid-flight; the pattern aligns them with the operator’s natural seasons.";
/** Operator note. */
export const seasonTreesNote: string = "Goals age; trees that cannot be archived become monuments to drift.";
export const seasonTreesSpec: TreePatternSpec = {
  id: "season-trees",
  name: "Season Trees",
  purpose: "Grows a fresh tree per season and archives the old one with its lessons.",
};

/** One decomposed milestone this pattern proposes. */
export interface SeasonTreesNode {
  readonly id: string;
  readonly title: string;
  readonly isMilestone: boolean;
  readonly finishableAlone: boolean;
  readonly spoonCost: number;
}

/** Decompose one objective into milestone nodes under this pattern. */
export function seasonTreesDecompose(objective: CampaignObjective, count: number, at: number): readonly SeasonTreesNode[] {
  const nodes: SeasonTreesNode[] = [];
  const span = Math.max(2, Math.min(7, count));
  for (let index = 0; index < span; index++) {
    const weight = (seedBase("season-trees", index) % 60) / 100 + 0.4;
    nodes.push({
      id: "season-trees" + '-node-' + String(index + 1),
      title: 'Milestone ' + String(index + 1) + ' of ' + String(span) + ' for ' + objective.title,
      isMilestone: true,
      finishableAlone: "Trees are seasonal artifacts; cross-season continuity lives in the campaign journal, not the tree.".length % 2 === 0 ? index % 2 === 0 : true,
      spoonCost: Math.round(weight * 8 * 10) / 10,
    });
  }
  return nodes;
}

/** Roll leaf progress up into milestone progress. */
export function seasonTreesRollUp(milestones: readonly MilestoneNode[]): number {
  if (milestones.length === 0) return 0;
  const total = milestones.reduce((sum, node) => sum + node.spoonCost, 0);
  const done = milestones.reduce((sum, node) => sum + node.spoonCost * node.progress, 0);
  return Math.round((done / Math.max(0.1, total)) * 1000) / 1000;
}

/** Verify the tree honors the pattern's own rule, in code. */
export function seasonTreesVerify(milestones: readonly MilestoneNode[]): readonly string[] {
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

export function seasonTreesDiagnostics(): { pattern: string; purpose: string; ready: boolean } {
  return { pattern: "season-trees", purpose: "Grows a fresh tree per season and archives the old one with its lessons.", ready: "Trees are seasonal artifacts; cross-season continuity lives in the campaign journal, not the tree.".length > 0 };
}
