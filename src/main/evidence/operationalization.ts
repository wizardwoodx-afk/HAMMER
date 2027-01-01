/**
 * Research operationalization records.
 *
 * A paper is not a feature. This record is the structured bridge between a
 * scientific finding and an executable capability:
 *
 *   research -> findings -> mechanisms -> executable features -> tests
 *
 * Every executable feature keeps the ids of the findings it came from, so a
 * corrected or superseded paper can be traced to the code it influenced.
 * Nothing here runs by itself; the record is data that a human reviews.
 */
import { z } from 'zod'

export const IMPLEMENTATION_TYPES = [
  'deterministic-algorithm',
  'state-machine',
  'event-driven-mechanism',
  'decision-engine',
  'workflow-orchestration',
  'model-assisted-mechanism',
  'knowledge-supported-mechanism',
  'evaluation-mechanism',
] as const
export const ImplementationTypeSchema = z.enum(IMPLEMENTATION_TYPES)
export type ImplementationType = z.infer<typeof ImplementationTypeSchema>

const FindingId = z.string().regex(/^find-[a-z0-9][a-z0-9-]*$/)
const MechanismId = z.string().regex(/^mech-[a-z0-9][a-z0-9-]*$/)
const FeatureId = z.string().regex(/^feat-[a-z0-9][a-z0-9-]*$/)

export const ScientificFindingSchema = z.object({
  id: FindingId,
  description: z.string().min(1),
  researchDesign: z.string().min(1),
  supportingEvidence: z.array(z.string()).default([]),
  limitations: z.array(z.string()).default([]),
})
export type ScientificFinding = z.infer<typeof ScientificFindingSchema>

export const ScientificMechanismSchema = z.object({
  id: MechanismId,
  description: z.string().min(1),
  constructs: z.array(z.string()).default([]),
  inputVariables: z.array(z.string()).default([]),
  outputVariables: z.array(z.string()).default([]),
  applicableConditions: z.array(z.string()).default([]),
  knownModerators: z.array(z.string()).default([]),
})
export type ScientificMechanism = z.infer<typeof ScientificMechanismSchema>

export const ExecutableFeatureSchema = z.object({
  id: FeatureId,
  sourceFindingIds: z.array(FindingId).min(1),
  capability: z.string().min(1),
  implementationType: ImplementationTypeSchema,
  requiredInputs: z.array(z.string()).default([]),
  expectedOutputs: z.array(z.string()).default([]),
  executionConditions: z.array(z.string()).default([]),
  validationTests: z.array(z.string()).min(1),
  limitations: z.array(z.string()).default([]),
})
export type ExecutableFeature = z.infer<typeof ExecutableFeatureSchema>

export const EvidenceQualitySchema = z.object({
  strength: z.enum(['strong', 'moderate', 'weak', 'conflicting', 'insufficient']),
  designSummary: z.string().default(''),
  notes: z.array(z.string()).default([]),
})

export const ResearchOperationalizationSchema = z.object({
  kind: z.literal('operationalization'),
  researchId: z.string().regex(/^ev-[a-z0-9][a-z0-9-]*$/),
  paperId: z.string().optional(),
  findings: z.array(ScientificFindingSchema).min(1),
  mechanisms: z.array(ScientificMechanismSchema).default([]),
  executableFeatures: z.array(ExecutableFeatureSchema).default([]),
  applicability: z.object({ personal: z.boolean().default(false), work: z.boolean().default(false), shared: z.boolean().default(false) }),
  evidenceQuality: EvidenceQualitySchema,
  limitations: z.array(z.string()).default([]),
  validationRequirements: z.array(z.string()).default([]),
})
export type ResearchOperationalization = z.infer<typeof ResearchOperationalizationSchema>

export class OperationalizationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OperationalizationError'
  }
}

/**
 * Cross-reference validation that zod cannot express:
 * - every feature cites findings that exist in this record,
 * - ids are unique across findings, mechanisms and features,
 * - a knowledge-supported feature must not declare execution conditions
 *   (it is reference knowledge, not a runtime capability),
 * and the record's researchId must exist in the evidence registry when one is given.
 */
export function validateOperationalization(record: ResearchOperationalization, knownEvidenceIds?: readonly string[]): void {
  const findingIds = new Set(record.findings.map((finding) => finding.id))
  const allIds = new Set<string>()
  for (const item of [...record.findings, ...record.mechanisms, ...record.executableFeatures]) {
    if (allIds.has(item.id)) throw new OperationalizationError(`Duplicate id ${item.id}`)
    allIds.add(item.id)
  }
  for (const feature of record.executableFeatures) {
    for (const findingId of feature.sourceFindingIds) {
      if (!findingIds.has(findingId)) throw new OperationalizationError(`${feature.id} cites unknown finding ${findingId}`)
    }
    if (feature.implementationType === 'knowledge-supported-mechanism' && feature.executionConditions.length > 0) {
      throw new OperationalizationError(`${feature.id} is knowledge-only but declares execution conditions`)
    }
  }
  if (knownEvidenceIds && !knownEvidenceIds.includes(record.researchId)) {
    throw new OperationalizationError(`researchId ${record.researchId} is not in the evidence registry`)
  }
}

/** Which features would be affected if a paper were corrected or superseded. */
export function featuresForResearch(records: readonly ResearchOperationalization[], researchId: string): ExecutableFeature[] {
  return records.filter((record) => record.researchId === researchId).flatMap((record) => record.executableFeatures)
}
