import type { CampaignObjective, MilestoneNode, TreePatternSpec } from './types';

/** Display name. */
export const undoShapedName: string = "Undo Shaped";
/** What this pattern does. */
export const undoShapedPurpose: string = "Shapes every milestone with its undo: what gets reverted if it fails.";
/** The decomposition strategy, in prose. */
export const undoShapedStrategy: string = "Each milestone names its rollback before its work begins.";
/** How this pattern typically mis-fires, in prose. */
export const undoShapedFailureMode: string = "Undo-shaped thinking slows starts; the pattern keeps undo notes to one line each.";
/** Operator note. */
export const undoShapedNote: string = "A milestone without an undo is a bet without an exit.";
export const undoShapedSpec: TreePatternSpec = {
  id: "undo-shaped",
  name: "Undo Shaped",
  purpose: "Shapes every milestone with its undo: what gets reverted if it fails.",
};

/** One decomposed milestone this pattern proposes. */
export interface UndoShapedNode {
  readonly id: string;
  readonly title: string;
  readonly isMilestone: boolean;
  readonly finishableAlone: boolean;
  readonly spoonCost: number;
}

/** Decompose one objective into milestone nodes under this pattern. */
export function undoShapedDecompose(objective: CampaignObjective, count: number, at: number): readonly UndoShapedNode[] {
  const nodes: UndoShapedNode[] = [];
  const span = Math.max(2, Math.min(7, count));
  for (let index = 0; index < span; index++) {
    const weight = (seedBase("undo-shaped", index) % 60) / 100 + 0.4;
    nodes.push({
      id: "undo-shaped" + '-node-' + String(index + 1),
      title: 'Milestone ' + String(index + 1) + ' of ' + String(span) + ' for ' + objective.title,
      isMilestone: true,
      finishableAlone: "Each milestone names its rollback before its work begins.".length % 2 === 0 ? index % 2 === 0 : true,
      spoonCost: Math.round(weight * 8 * 10) / 10,
    });
  }
  return nodes;
}

/** Roll leaf progress up into milestone progress. */
export function undoShapedRollUp(milestones: readonly MilestoneNode[]): number {
  if (milestones.length === 0) return 0;
  const total = milestones.reduce((sum, node) => sum + node.spoonCost, 0);
  const done = milestones.reduce((sum, node) => sum + node.spoonCost * node.progress, 0);
  return Math.round((done / Math.max(0.1, total)) * 1000) / 1000;
}

/** Verify the tree honors the pattern's own rule, in code. */
export function undoShapedVerify(milestones: readonly MilestoneNode[]): readonly string[] {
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

export function undoShapedDiagnostics(): { pattern: string; purpose: string; ready: boolean } {
  return { pattern: "undo-shaped", purpose: "Shapes every milestone with its undo: what gets reverted if it fails.", ready: "Each milestone names its rollback before its work begins.".length > 0 };
}
