/**
 * Work Intelligence capabilities.
 *
 * Each capability is traceable paper -> finding -> feature -> code -> test:
 * the `researchId` is an EvidenceRecord id, the capability `id` is the
 * operationalization feature id, and the test file next to each module covers
 * the happy path, edge cases, invalid input and the finding's mechanism.
 *
 * Capabilities never grant authority. They receive a context the runtime
 * already authorized and return typed outputs plus their own verification.
 */
import type { ExecutableCapability, WorkProfile } from '../capability'
import { hypothesisExperimentCapability } from './hypothesisExperiment'
import { structuredInterviewScoreCapability } from './structuredInterviewScore'
import { intuitionCalibrationCapability } from './intuitionCalibration'
import { cashConversionCycleCapability } from './cashConversionCycle'
import { createPsychologicalSafetyContextCapability } from './psychologicalSafetyContext'
import type { PsychologicalSafetyAnalyzer } from './psychologicalSafetyContext'

export {
  hypothesisExperimentCapability,
  buildExperimentPlan,
  assessFalsifiability,
  HYPOTHESIS_EXPERIMENT_MODES
} from './hypothesisExperiment'
export type { FieldBasis, LabelledField, Direction, HypothesisExperimentPlan, HypothesisExperimentResult } from './hypothesisExperiment'

export {
  structuredInterviewScoreCapability,
  scoreStructuredInterview,
  INTERVIEW_SCALE,
  INTERVIEW_CONFIDENCE_DEFAULTS,
  STRUCTURED_INTERVIEW_MODES
} from './structuredInterviewScore'
export type {
  StructuredInterviewQuestion,
  StructuredInterviewInput,
  StructuredInterviewScore,
  StructuredInterviewResult,
  InterviewConfidence
} from './structuredInterviewScore'

export {
  createPsychologicalSafetyContextCapability,
  analyzePsychologicalSafety,
  conservativeFallback,
  PSYCHOLOGICAL_SAFETY_MODES,
  PSYCHOLOGICAL_SAFETY_TONES,
  PSYCHOLOGICAL_SAFETY_RISKS,
  PSYCHOLOGICAL_SAFETY_DEFAULTS
} from './psychologicalSafetyContext'
export type {
  PsychologicalSafetyAnalyzer,
  PsychologicalSafetyAnalyzerInput,
  PsychologicalSafetyModelResult,
  PsychologicalSafetyAnalysis,
  PsychologicalSafetyIndicator,
  PsychologicalSafetyTone,
  PsychologicalSafetyRisk,
  PsychologicalSafetyRunResult
} from './psychologicalSafetyContext'

export {
  intuitionCalibrationCapability,
  calibrateIntuition,
  INTUITION_CALIBRATION_MODES,
  INTUITION_REGULARITIES,
  INTUITION_FEEDBACK,
  INTUITION_VERDICTS,
  INTUITION_DEFAULTS
} from './intuitionCalibration'
export type {
  IntuitionCalibrationInput,
  IntuitionCalibration,
  IntuitionCalibrationResult,
  IntuitionReason,
  IntuitionVerdict,
  DomainRegularity,
  FeedbackQuality
} from './intuitionCalibration'

export {
  cashConversionCycleCapability,
  computeCashConversionCycle,
  CASH_CONVERSION_FORMULAS,
  CASH_CONVERSION_DEFAULTS,
  CASH_CONVERSION_MODES
} from './cashConversionCycle'
export type { CashConversionCycleInput, CashConversionMetrics, CashConversionResult } from './cashConversionCycle'

export {
  workOperationalizations,
  hypothesisExperimentOperationalization,
  structuredInterviewOperationalization,
  psychologicalSafetyOperationalization,
  intuitionCalibrationOperationalization,
  cashConversionOperationalization
} from './operationalizations'

/**
 * No model is wired inside this module. The default analyzer is deliberately
 * inert, so the capability returns an unknown result instead of pretending to
 * analyze text; the runtime injects a real analyzer. Nothing here calls an LLM.
 */
const unwiredAnalyzer: PsychologicalSafetyAnalyzer = async () => ({
  indicators: [],
  tone: 'unknown',
  risk: 'unknown',
  confidence: 0
})

export const psychologicalSafetyContextCapability = createPsychologicalSafetyContextCapability(unwiredAnalyzer)

export const workCapabilities: ExecutableCapability[] = [
  hypothesisExperimentCapability,
  structuredInterviewScoreCapability,
  psychologicalSafetyContextCapability,
  intuitionCalibrationCapability,
  cashConversionCycleCapability
]

/**
 * Which Work profile each capability primarily serves. The psychological
 * safety and intuition capabilities serve both; the others are representative
 * of one profile each.
 */
export const workCapabilityProfiles: Record<string, readonly WorkProfile[]> = {
  'feat-hypothesis-experiment': ['business_operator'],
  'feat-structured-interview-score': ['professional_coworker'],
  'feat-psafety-context-analysis': ['business_operator', 'professional_coworker'],
  'feat-intuition-calibration': ['business_operator', 'professional_coworker'],
  'feat-cash-conversion-cycle': ['business_operator']
}

export function capabilitiesForProfile(profile: WorkProfile): ExecutableCapability[] {
  return workCapabilities.filter((capability) => (workCapabilityProfiles[capability.id] ?? []).includes(profile))
}
