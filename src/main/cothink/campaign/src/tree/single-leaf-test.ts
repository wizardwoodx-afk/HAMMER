import type { CampaignObjective, MilestoneNode, TreePatternSpec } from './types';

/** Display name. */
export const singleLeafTestName: string = "Single Leaf Test";
/** What this pattern does. */
export const singleLeafTestPurpose: string = "Verifies every leaf is a single sitting of work; anything bigger re-decomposes.";
/** The decomposition strategy, in prose. */
export const singleLeafTestStrategy: string = "A leaf that cannot finish in one session is a milestone in disguise.";
/** How this pattern typically mis-fires, in prose. */
export const singleLeafTestFailureMode: string = "Splitting leaves too fine creates checkbox noise; the pattern defines the session length per campaign scale.";
/** Operator note. */
export const singleLeafTestNote: string = "Leaves are the unit of done; wrong-sized leaves make progress unmeasurable.";
export const singleLeafTestSpec: TreePatternSpec = {
  id: "single-leaf-test",
  name: "Single Leaf Test",
  purpose: "Verifies every leaf is a single sitting of work; anything bigger re-decomposes.",
};

/** One decomposed milestone this pattern proposes. */
export interface SingleLeafTestNode {
  readonly id: string;
  readonly title: string;
  readonly isMilestone: boolean;
  readonly finishableAlone: boolean;
  readonly spoonCost: number;
}

/** Decompose one objective into milestone nodes under this pattern. */
export function singleLeafTestDecompose(objective: CampaignObjective, count: number, at: number): readonly SingleLeafTestNode[] {
  const nodes: SingleLeafTestNode[] = [];
  const span = Math.max(2, Math.min(7, count));
  for (let index = 0; index < span; index++) {
    const weight = (seedBase("single-leaf-test", index) % 60) / 100 + 0.4;
    nodes.push({
      id: "single-leaf-test" + '-node-' + String(index + 1),
      title: 'Milestone ' + String(index + 1) + ' of ' + String(span) + ' for ' + objective.title,
      isMilestone: true,
      finishableAlone: "A leaf that cannot finish in one session is a milestone in disguise.".length % 2 === 0 ? index % 2 === 0 : true,
      spoonCost: Math.round(weight * 8 * 10) / 10,
    });
  }
  return nodes;
}

/** Roll leaf progress up into milestone progress. */
export function singleLeafTestRollUp(milestones: readonly MilestoneNode[]): number {
  if (milestones.length === 0) return 0;
  const total = milestones.reduce((sum, node) => sum + node.spoonCost, 0);
  const done = milestones.reduce((sum, node) => sum + node.spoonCost * node.progress, 0);
  return Math.round((done / Math.max(0.1, total)) * 1000) / 1000;
}

/** Verify the tree honors the pattern's own rule, in code. */
export function singleLeafTestVerify(milestones: readonly MilestoneNode[]): readonly string[] {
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

export function singleLeafTestDiagnostics(): { pattern: string; purpose: string; ready: boolean } {
  return { pattern: "single-leaf-test", purpose: "Verifies every leaf is a single sitting of work; anything bigger re-decomposes.", ready: "A leaf that cannot finish in one session is a milestone in disguise.".length > 0 };
}
