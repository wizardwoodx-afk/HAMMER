/**
 * SelfImpulse Enterprise: Governed Multi-Agent Desktop System
 * Core Contracts, Zod Schemas, and TypeScript Types.
 */

import { z } from 'zod'

/* ── 1. Data Classification & Security ─────────────────────────────────────── */

export const SelfImpulseDataClassSchema = z.enum(['public', 'internal', 'confidential', 'restricted'])
export type SelfImpulseDataClass = z.infer<typeof SelfImpulseDataClassSchema>

export const SelfImpulseRiskTierSchema = z.enum([
  'T0_read',            // search docs, read file -> auto-allow, logged
  'T1_reversible',      // draft email, edit local file -> auto-allow with undo snapshot
  'T2_external',        // send message, call 3rd party API -> approve once per scope
  'T3_destructive',     // delete, deploy, modify prod -> explicit approval, diff preview
  'T4_financial_legal'  // payments, contracts -> dual approval, MFA step-up
])
export type SelfImpulseRiskTier = z.infer<typeof SelfImpulseRiskTierSchema>

/* ── 2. Agent Roles & Capabilities ─────────────────────────────────────────── */

export const SelfImpulseAgentRoleSchema = z.enum([
  'orchestrator',
  'planner',
  'executor',
  'critic',
  'guardian',
  'curator',
  'research',
  'data',
  'code',
  'ops',
  'legal',
  'finance',
  'support'
])
export type SelfImpulseAgentRole = z.infer<typeof SelfImpulseAgentRoleSchema>

export const CapabilityGrantSchema = z.object({
  resource: z.string(),              // e.g. "tool:fs.read", "tool:mcp.github.*"
  actions: z.array(z.string()),      // e.g. ["read", "query"]
  maxClearance: SelfImpulseDataClassSchema,
  conditions: z.record(z.string(), z.unknown()).optional()
})
export type CapabilityGrant = z.infer<typeof CapabilityGrantSchema>

/* ── 3. Blackboard Memory ─────────────────────────────────────────────────── */

export const BlackboardRefSchema = z.object({
  key: z.string(),
  version: z.number().int().nonnegative(),
  clearance: SelfImpulseDataClassSchema
})
export type BlackboardRef = z.infer<typeof BlackboardRefSchema>

export const BlackboardEntrySchema = z.object({
  key: z.string(),
  value: z.unknown(),
  version: z.number().int().nonnegative(),
  writerAgentId: z.string(),
  clearance: SelfImpulseDataClassSchema,
  allowedReaderRoles: z.array(SelfImpulseAgentRoleSchema).optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  provenance: z.object({
    runId: z.string(),
    sourceEventId: z.string().optional(),
    signature: z.string().optional()
  })
})
export type BlackboardEntry = z.infer<typeof BlackboardEntrySchema>

/* ── 4. Delegation Contract ────────────────────────────────────────────────── */

export const BudgetQuotaSchema = z.object({
  maxTokens: z.number().int().positive(),
  maxUsd: z.number().nonnegative(),
  maxToolCalls: z.number().int().positive(),
  maxWallMs: z.number().int().positive()
})
export type BudgetQuota = z.infer<typeof BudgetQuotaSchema>

export const DelegationLimitsSchema = z.object({
  maxDepth: z.number().int().min(1).max(5).default(3),
  maxChildren: z.number().int().min(1).max(12).default(6)
})
export type DelegationLimits = z.infer<typeof DelegationLimitsSchema>

export const DelegationContractSchema = z.object({
  id: z.string().uuid(),
  parentRunId: z.string(),
  profile: SelfImpulseAgentRoleSchema,
  objective: z.string().min(1),
  successCriteria: z.array(z.string()).min(1),
  inputs: z.array(BlackboardRefSchema),
  capabilities: z.array(CapabilityGrantSchema), // strictly subset of parent capabilities
  budget: BudgetQuotaSchema,                   // carved out of parent budget
  limits: DelegationLimitsSchema,
  dataClearance: SelfImpulseDataClassSchema,   // ceiling: <= parent clearance
  approvalMode: z.enum(['inherit', 'stricter']).default('inherit'),
  expiresAt: z.string().datetime()
})
export type DelegationContract = z.infer<typeof DelegationContractSchema>

/* ── 5. Action Requests & Governance Decisions ────────────────────────────── */

export const ActionRequestSchema = z.object({
  id: z.string().uuid(),
  runId: z.string(),
  agentId: z.string(),
  tool: z.string(),                            // e.g. "mcp:github.create_pr", "shell.exec"
  args: z.unknown(),
  declaredIntent: z.string().min(1),          // required, shown to approver & guardian
  dataLabels: z.array(SelfImpulseDataClassSchema),
  estimatedCost: z.object({
    usd: z.number().nonnegative(),
    tokens: z.number().int().nonnegative()
  })
})
export type ActionRequest = z.infer<typeof ActionRequestSchema>

export const ObligationSchema = z.object({
  type: z.string(),
  parameters: z.record(z.string(), z.unknown()).optional()
})
export type Obligation = z.infer<typeof ObligationSchema>

export const RedactionRuleSchema = z.object({
  field: z.string(),
  pattern: z.string().optional(),
  replacement: z.string().default('[REDACTED]')
})
export type RedactionRule = z.infer<typeof RedactionRuleSchema>

export const PolicyDecisionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('allow'),
    tier: SelfImpulseRiskTierSchema,
    obligations: z.array(ObligationSchema).optional()
  }),
  z.object({
    kind: z.literal('allow_redacted'),
    tier: SelfImpulseRiskTierSchema,
    redactions: z.array(RedactionRuleSchema),
    obligations: z.array(ObligationSchema).optional()
  }),
  z.object({
    kind: z.literal('require_approval'),
    tier: SelfImpulseRiskTierSchema,
    approvers: z.array(z.string()),
    ttlMs: z.number().int().positive(),
    diffPreview: z.string().optional(),
    rationale: z.string()
  }),
  z.object({
    kind: z.literal('deny'),
    tier: SelfImpulseRiskTierSchema,
    reason: z.string(),
    ruleId: z.string()
  })
])
export type PolicyDecision = z.infer<typeof PolicyDecisionSchema>

export interface PrincipalContext {
  principalId: string
  roles: string[]
  runId: string
  agentRole: SelfImpulseAgentRole
  clearance: SelfImpulseDataClass
  delegationDepth: number
  approvalsGranted?: Array<{ role: string; timestamp: number; tier: SelfImpulseRiskTier }>
}

/* ── 6. Tamper-Evident Audit Event ─────────────────────────────────────────── */

export const AuditEventSchema = z.object({
  seq: z.number().int().nonnegative(),
  ts: z.string().datetime(),
  runId: z.string(),
  actor: z.object({
    type: z.enum(['user', 'agent', 'system']),
    id: z.string()
  }),
  type: z.string(),
  payload: z.record(z.string(), z.unknown()),
  payloadHash: z.string(),
  prevHash: z.string(),
  hash: z.string(),
  signature: z.string()
})
export type AuditEvent = z.infer<typeof AuditEventSchema>

/* ── 7. Mission DAG & Steps ────────────────────────────────────────────────── */

export const PlanStepStatusSchema = z.enum([
  'pending',
  'running',
  'verifying',
  'approved',
  'completed',
  'failed',
  'blocked'
])
export type PlanStepStatus = z.infer<typeof PlanStepStatusSchema>

export const PlanStepSchema = z.object({
  id: z.string(),
  title: z.string(),
  assignedRole: SelfImpulseAgentRoleSchema,
  assignedAgentId: z.string().optional(),
  dependencies: z.array(z.string()),
  riskTier: SelfImpulseRiskTierSchema,
  status: PlanStepStatusSchema,
  toolIntended: z.string().optional(),
  outputRef: z.string().optional(),
  criticVerdict: z.object({
    passed: z.boolean(),
    citationsVerified: z.boolean(),
    confidence: z.number().min(0).max(1),
    notes: z.string()
  }).optional()
})
export type PlanStep = z.infer<typeof PlanStepSchema>

export const MissionPlanSchema = z.object({
  missionId: z.string().uuid(),
  objective: z.string(),
  dataClassification: SelfImpulseDataClassSchema,
  steps: z.array(PlanStepSchema),
  createdAt: z.number(),
  status: z.enum(['drafting', 'active', 'paused', 'completed', 'cancelled', 'quarantined'])
})
export type MissionPlan = z.infer<typeof MissionPlanSchema>
