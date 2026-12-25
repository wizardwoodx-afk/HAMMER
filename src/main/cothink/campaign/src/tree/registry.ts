import { milestoneFanDiagnostics } from './milestone-fan';
import { riskyFirstDiagnostics } from './risky-first';
import { valueLadderDiagnostics } from './value-ladder';
import { depthBudgetDiagnostics } from './depth-budget';
import { parallelTrunksDiagnostics } from './parallel-trunks';
import { checkpointCrownDiagnostics } from './checkpoint-crown';
import { spineAndRibsDiagnostics } from './spine-and-ribs';
import { seasonTreesDiagnostics } from './season-trees';
import { undoShapedDiagnostics } from './undo-shaped';
import { singleLeafTestDiagnostics } from './single-leaf-test';

/** Module catalog: the ids this family ships, in registration order. */
export const TREE_MODULES: readonly string[] = [
  "milestone-fan",
  "risky-first",
  "value-ladder",
  "depth-budget",
  "parallel-trunks",
  "checkpoint-crown",
  "spine-and-ribs",
  "season-trees",
  "undo-shaped",
  "single-leaf-test",
];

/** Diagnostics for every module. */
export function treeDiagnostics() {
  return [
    milestoneFanDiagnostics(),
    riskyFirstDiagnostics(),
    valueLadderDiagnostics(),
    depthBudgetDiagnostics(),
    parallelTrunksDiagnostics(),
    checkpointCrownDiagnostics(),
    spineAndRibsDiagnostics(),
    seasonTreesDiagnostics(),
    undoShapedDiagnostics(),
    singleLeafTestDiagnostics(),
  ];
}
