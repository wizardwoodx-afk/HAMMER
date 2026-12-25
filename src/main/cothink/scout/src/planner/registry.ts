import { facetSplitDiagnostics } from './facet-split';
import { funnelPlanDiagnostics } from './funnel-plan';
import { contrarianPlanDiagnostics } from './contrarian-plan';
import { recencyPlanDiagnostics } from './recency-plan';
import { sourceTypePlanDiagnostics } from './source-type-plan';
import { quantPlanDiagnostics } from './quant-plan';
import { entityPlanDiagnostics } from './entity-plan';
import { followupPlanDiagnostics } from './followup-plan';
import { stopRuleDiagnostics } from './stop-rule';
import { budgetPlanDiagnostics } from './budget-plan';

/** Module catalog: the ids this family ships, in registration order. */
export const SCOUT_PLANNER_MODULES: readonly string[] = [
  "facet-split",
  "funnel-plan",
  "contrarian-plan",
  "recency-plan",
  "source-type-plan",
  "quant-plan",
  "entity-plan",
  "followup-plan",
  "stop-rule",
  "budget-plan",
];

/** Diagnostics for every module. */
export function scoutPlannerDiagnostics() {
  return [
    facetSplitDiagnostics(),
    funnelPlanDiagnostics(),
    contrarianPlanDiagnostics(),
    recencyPlanDiagnostics(),
    sourceTypePlanDiagnostics(),
    quantPlanDiagnostics(),
    entityPlanDiagnostics(),
    followupPlanDiagnostics(),
    stopRuleDiagnostics(),
    budgetPlanDiagnostics(),
  ];
}
