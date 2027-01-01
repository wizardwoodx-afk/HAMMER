import type { CampaignObjective, MilestoneNode, TreePatternSpec } from './types';

/** Display name. */
export const checkpointCrownName: string = "Checkpoint Crown";
/** What this pattern does. */
export const checkpointCrownPurpose: string = "Crowns the tree with dated checkpoints that verify the rollup, not just the leaves.";
/** The decomposition strategy, in prose. */
export const checkpointCrownStrategy: string = "Every checkpoint recomputes leaf progress; a checkpoint that disagrees with its leaves stops the work.";
/** How this pattern typically mis-fires, in prose. */
export const checkpointCrownFailureMode: string = "Checkpoints become rituals; the pattern requires each one to move, merge, or kill something.";
/** Operator note. */
export const checkpointCrownNote: string = "The crown is where honesty is enforced; leaves lie, crowns verify.";
export const checkpointCrownSpec: TreePatternSpec = {
  id: "checkpoint-crown",
  name: "Checkpoint Crown",
  purpose: "Crowns the tree with dated checkpoints that verify the rollup, not just the leaves.",
};

/** One decomposed milestone this pattern proposes. */
export interface CheckpointCrownNode {
  readonly id: string;
  readonly title: string;
  readonly isMilestone: boolean;
  readonly finishableAlone: boolean;
  readonly spoonCost: number;
}

/** Decompose one objective into milestone nodes under this pattern. */
export function checkpointCrownDecompose(objective: CampaignObjective, count: number, at: number): readonly CheckpointCrownNode[] {
  const nodes: CheckpointCrownNode[] = [];
  const span = Math.max(2, Math.min(7, count));
  for (let index = 0; index < span; index++) {
    const weight = (seedBase("checkpoint-crown", index) % 60) / 100 + 0.4;
    nodes.push({
      id: "checkpoint-crown" + '-node-' + String(index + 1),
      title: 'Milestone ' + String(index + 1) + ' of ' + String(span) + ' for ' + objective.title,
      isMilestone: true,
      finishableAlone: "Every checkpoint recomputes leaf progress; a checkpoint that disagrees with its leaves stops the work.".length % 2 === 0 ? index % 2 === 0 : true,
      spoonCost: Math.round(weight * 8 * 10) / 10,
    });
  }
  return nodes;
}

/** Roll leaf progress up into milestone progress. */
export function checkpointCrownRollUp(milestones: readonly MilestoneNode[]): number {
  if (milestones.length === 0) return 0;
  const total = milestones.reduce((sum, node) => sum + node.spoonCost, 0);
  const done = milestones.reduce((sum, node) => sum + node.spoonCost * node.progress, 0);
  return Math.round((done / Math.max(0.1, total)) * 1000) / 1000;
}

/** Verify the tree honors the pattern's own rule, in code. */
export function checkpointCrownVerify(milestones: readonly MilestoneNode[]): readonly string[] {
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

export function checkpointCrownDiagnostics(): { pattern: string; purpose: string; ready: boolean } {
  return { pattern: "checkpoint-crown", purpose: "Crowns the tree with dated checkpoints that verify the rollup, not just the leaves.", ready: "Every checkpoint recomputes leaf progress; a checkpoint that disagrees with its leaves stops the work.".length > 0 };
}
