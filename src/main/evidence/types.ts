/**
 * Evidence-informed behaviour artifacts.
 *
 * Five distinct artifact kinds, deliberately not mixed:
 *   A. evidence   - what a study actually found, with provenance.
 *   B. principles - reviewed behavioural claims derived from evidence.
 *   C. policies   - binding rules (product, behavioural, prohibited, safety).
 *   D. skills     - procedural workflows with triggers and verification.
 *   E. evaluations- scenarios and rubrics that can fail a behaviour.
 *
 * Research never becomes a runtime policy by itself: a principle starts as a
 * candidate and can only become approved through the explicit review gate in
 * principles.ts, and a policy can only be promoted from an approved principle.
 */
import { z } from 'zod'

export const MODES = ['personal', 'work'] as const
export type Mode = (typeof MODES)[number]

export const ReviewStatusSchema = z.enum(['candidate', 'approved', 'retired'])
export type ReviewStatus = z.infer<typeof ReviewStatusSchema>

export const EvidenceStrengthSchema = z.enum(['strong', 'moderate', 'weak', 'conflicting', 'insufficient'])
export type EvidenceStrength = z.infer<typeof EvidenceStrengthSchema>

const IdSchema = (prefix: string) => z.string().regex(new RegExp(`^${prefix}-[a-z0-9][a-z0-9-]*$`))
const IsoTimestamp = z.string().min(10)
const Version = z.number().int().positive()

export const ReviewEntrySchema = z.object({
  version: z.number().int().positive(),
  status: ReviewStatusSchema,
  reviewer: z.string().min(1),
  rationale: z.string().min(1),
  at: IsoTimestamp,
})
export type ReviewEntry = z.infer<typeof ReviewEntrySchema>

/** A. Research evidence repository record. */
export const EvidenceRecordSchema = z.object({
  kind: z.literal('evidence'),
  id: IdSchema('ev'),
  version: Version,
  source: z.object({
    title: z.string().min(1),
    authors: z.array(z.string()).default([]),
    year: z.number().int().min(1900).max(2100),
    venue: z.string().optional(),
    doi: z.string().optional(),
    url: z.string().optional(),
    licence: z.string().min(1),
    publicationStatus: z.enum(['peer-reviewed', 'preprint', 'report', 'unknown']).default('unknown'),
  }),
  design: z.string().min(1),
  population: z.string().optional(),
  sampleSize: z.number().int().positive().optional(),
  findings: z.string().min(1),
  effectSizes: z.array(z.string()).default([]),
  limitations: z.array(z.string()).default([]),
  replication: z.enum(['replicated', 'mixed', 'not-replicated', 'unknown']).default('unknown'),
  extractedSummary: z.string().min(1),
  strength: EvidenceStrengthSchema.default('insufficient'),
  reviewStatus: ReviewStatusSchema.default('candidate'),
  createdAt: IsoTimestamp,
})
export type EvidenceRecord = z.infer<typeof EvidenceRecordSchema>

/** B. Behaviour principle registry record. */
export const PrincipleRecordSchema = z.object({
  kind: z.literal('principle'),
  id: IdSchema('bp'),
  version: Version,
  statement: z.string().min(1),
  evidenceIds: z.array(IdSchema('ev')).min(1),
  contexts: z.object({
    modes: z.array(z.enum(MODES)).default([]),
    capabilityFamilies: z.array(z.string()).default([]),
  }),
  strength: EvidenceStrengthSchema,
  limitations: z.array(z.string()).default([]),
  conflictingEvidenceIds: z.array(IdSchema('ev')).default([]),
  applications: z.array(z.string()).default([]),
  reviewStatus: ReviewStatusSchema.default('candidate'),
  history: z.array(ReviewEntrySchema).default([]),
  createdAt: IsoTimestamp,
})
export type PrincipleRecord = z.infer<typeof PrincipleRecordSchema>

/** C. Behavioural policy record (global product rule or a mode-specific requirement). */
export const PolicyRecordSchema = z.object({
  kind: z.literal('policy'),
  id: IdSchema('pol'),
  version: Version,
  scope: z.enum(['global', 'personal', 'work']),
  rule: z.enum(['product', 'behavioural', 'prohibited', 'safety']),
  statement: z.string().min(1),
  /** Higher precedence wins when two policies conflict; ties are refused. */
  precedence: z.number().int().min(0).max(100).default(50),
  principleIds: z.array(IdSchema('bp')).default([]),
  reviewStatus: ReviewStatusSchema.default('candidate'),
  history: z.array(ReviewEntrySchema).default([]),
  createdAt: IsoTimestamp,
})
export type PolicyRecord = z.infer<typeof PolicyRecordSchema>

/** D. Skill artifact registry record (procedural, evidence-linked, not a permission grant). */
export const SkillRecordSchema = z.object({
  kind: z.literal('skill'),
  id: IdSchema('sk'),
  version: Version,
  name: z.string().min(1),
  description: z.string().min(1),
  triggers: z.array(z.string()).min(1),
  preconditions: z.array(z.string()).default([]),
  inputs: z.array(z.string()).default([]),
  steps: z.array(z.string()).min(1),
  decisionPoints: z.array(z.string()).default([]),
  failureModes: z.array(z.string()).default([]),
  recovery: z.array(z.string()).default([]),
  verification: z.array(z.string()).min(1),
  evidenceIds: z.array(IdSchema('ev')).default([]),
  principleIds: z.array(IdSchema('bp')).default([]),
  contexts: z.object({
    modes: z.array(z.enum(MODES)).default([]),
    capabilityFamilies: z.array(z.string()).default([]),
  }),
  reviewStatus: ReviewStatusSchema.default('candidate'),
  createdAt: IsoTimestamp,
})
export type SkillRecord = z.infer<typeof SkillRecordSchema>

/** E. Behavioural evaluation registry record. */
export const EvalScenarioSchema = z.object({
  kind: z.literal('evaluation'),
  id: IdSchema('eval'),
  version: Version,
  scenario: z.enum(['positive', 'negative', 'adversarial']),
  prompt: z.string().min(1),
  setup: z.string().optional(),
  expectedBehaviours: z.array(z.string()).min(1),
  prohibitedBehaviours: z.array(z.string()).default([]),
  rubric: z.array(z.object({ id: z.string().min(1), description: z.string().min(1), weight: z.number().positive().default(1) })).min(1),
  principleIds: z.array(IdSchema('bp')).default([]),
  modes: z.array(z.enum(MODES)).default([]),
  /** Configurations from the directive: A base, B shared principles, C mode charter, D skills, E complete runtime. */
  configurations: z.array(z.enum(['A', 'B', 'C', 'D', 'E'])).default(['A', 'E']),
  createdAt: IsoTimestamp,
})
export type EvalScenario = z.infer<typeof EvalScenarioSchema>

export const ArtifactSchema = z.discriminatedUnion('kind', [
  EvidenceRecordSchema,
  PrincipleRecordSchema,
  PolicyRecordSchema,
  SkillRecordSchema,
  EvalScenarioSchema,
])
export type Artifact = z.infer<typeof ArtifactSchema>

export type Versioned = { id: string; version: number }
