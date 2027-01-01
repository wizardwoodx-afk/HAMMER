/**
 * Personal Intelligence capabilities.
 *
 * The first representative set, each traceable to a corpus paper:
 *
 *   feat-if-then-plan        P10  implementation intentions      (state machine)
 *   feat-spaced-review       P14/P15 distributed practice        (deterministic algorithm)
 *   feat-decision-bias-check P23  heuristics and biases          (decision engine)
 *   feat-compound-interest   P24  financial literacy             (deterministic algorithm)
 *   feat-com-diagnosis       P27  Behaviour Change Wheel         (decision engine)
 *
 * Every capability is pure and deterministic: it never grants permissions,
 * never touches storage and never calls a model. Evidence records and their
 * operationalizations live beside the code so a corrected paper can be traced
 * to the capability it influenced.
 */
import type { ExecutableCapability } from '../capability'
import { ifThenPlanCapability } from './ifThenPlan'
import { spacedReviewCapability } from './spacedReview'
import { decisionBiasCheckCapability } from './decisionBiasCheck'
import { compoundInterestCapability } from './compoundInterest'
import { comDiagnosisCapability } from './comDiagnosis'

export { personalEvidenceRecords, personalEvidenceIds, personalEvidenceById } from './evidence'
export { personalOperationalizations } from './operationalizations'

export { ifThenPlanCapability, IF_THEN_PLAN_STATES, IF_THEN_LEGAL_TRANSITIONS } from './ifThenPlan'
export type { IfThenPlan, IfThenPlanInput, IfThenPlanState } from './ifThenPlan'
export { spacedReviewCapability, SPACED_REVIEW_DEFAULTS, DAY_MS } from './spacedReview'
export type { ReviewScheduleEntry, SpacedReviewInput } from './spacedReview'
export { decisionBiasCheckCapability, BIAS_CHECKLIST, DECISION_BIASES, DECISION_STAKES } from './decisionBiasCheck'
export type { BiasCheckInput, BiasChecklistEntry, DecisionBias, DecisionStakes } from './decisionBiasCheck'
export { compoundInterestCapability, projectCompoundInterest, roundMoney, roundRate } from './compoundInterest'
export type { CompoundInterestInput, CompoundInterestProjection } from './compoundInterest'
export { comDiagnosisCapability, COM_B_COMPONENTS, COM_B_SUBCOMPONENTS, COM_B_INTERVENTIONS, ANSWER_LEVELS, hasClinicalFraming } from './comDiagnosis'
export type { AnswerLevel, ComBClassification, ComBComponent, ComBIntervention, ComBLevel, ComDiagnosisInput } from './comDiagnosis'

export const personalCapabilities: ExecutableCapability[] = [
  ifThenPlanCapability,
  spacedReviewCapability,
  decisionBiasCheckCapability,
  compoundInterestCapability,
  comDiagnosisCapability,
]
