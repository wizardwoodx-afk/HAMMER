/**
 * The company model's shapes, validated by zod.
 *
 * The company is a control plane: it describes who exists, who reports to
 * whom, what they are trying to achieve, what they may spend and when they
 * should be woken. It never grants authority by itself. `capabilities` here
 * are labels the runtime adapter maps onto its own grants; Nomos remains the
 * only place a capability becomes permission.
 *
 * Every record carries `organizationId`. That is not decoration: the store
 * refuses a file whose records disagree with its organization, so a record
 * copied between tenants fails at rest instead of leaking through a query.
 */
import { z } from 'zod'

export const COMPANY_STATE_VERSION = 1

export const COMPANY_LIMITS = {
  agents: 200,
  goals: 500,
  budgets: 500,
  heartbeats: 2000,
  spends: 5000,
  activity: 100_000,
  capabilities: 32,
  moneyCents: 1_000_000_000_000
} as const

/** One path-safe segment: the organization id is also a file name. */
export const IdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'must be a path-safe identifier')

export const IsoDateSchema = z.iso.datetime({ offset: true })

export const OrganizationStatusSchema = z.enum(['active', 'paused', 'archived'])
export type OrganizationStatus = z.infer<typeof OrganizationStatusSchema>

export const OrganizationSchema = z
  .object({
    id: IdSchema,
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(2000).optional(),
    status: OrganizationStatusSchema,
    createdAt: IsoDateSchema,
    updatedAt: IsoDateSchema
  })
  .strict()
export type Organization = z.infer<typeof OrganizationSchema>

export const AgentStatusSchema = z.enum(['active', 'paused', 'inactive'])
export type AgentStatus = z.infer<typeof AgentStatusSchema>

export const CapabilityLabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9._-]*$/, 'a capability label is lowercase, dotted or dashed')

export const AgentMemberSchema = z
  .object({
    id: IdSchema,
    organizationId: IdSchema,
    name: z.string().trim().min(1).max(80),
    /** Short machine-ish role, e.g. "chief-of-staff". */
    role: z.string().trim().min(1).max(64),
    /** Human-readable title shown in the org chart. */
    title: z.string().trim().min(1).max(120),
    /** Exactly one root per organization has `null` here. */
    reportsTo: IdSchema.nullable(),
    capabilities: z.array(CapabilityLabelSchema).max(COMPANY_LIMITS.capabilities),
    status: AgentStatusSchema,
    createdAt: IsoDateSchema,
    updatedAt: IsoDateSchema
  })
  .strict()
export type AgentMember = z.infer<typeof AgentMemberSchema>

export const GoalLevelSchema = z.enum(['company', 'project', 'agent', 'task'])
export type GoalLevel = z.infer<typeof GoalLevelSchema>

export const GoalStatusSchema = z.enum(['planned', 'active', 'achieved', 'dropped'])
export type GoalStatus = z.infer<typeof GoalStatusSchema>

export const GoalSchema = z
  .object({
    id: IdSchema,
    organizationId: IdSchema,
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().max(4000).optional(),
    level: GoalLevelSchema,
    status: GoalStatusSchema,
    parentId: IdSchema.nullable(),
    ownerAgentId: IdSchema.nullable(),
    createdAt: IsoDateSchema,
    updatedAt: IsoDateSchema
  })
  .strict()
export type Goal = z.infer<typeof GoalSchema>

export const BudgetScopeSchema = z.enum(['company', 'project', 'agent'])
export type BudgetScope = z.infer<typeof BudgetScopeSchema>

export const MoneyCentsSchema = z.number().int().min(0).max(COMPANY_LIMITS.moneyCents)

export const BudgetSchema = z
  .object({
    id: IdSchema,
    organizationId: IdSchema,
    scope: BudgetScopeSchema,
    /** Organization id for `company`, an agent id for `agent`, an opaque
     *  project key for `project` (there is no project registry in this slice). */
    scopeId: IdSchema,
    limitCents: MoneyCentsSchema,
    spentCents: MoneyCentsSchema,
    createdAt: IsoDateSchema,
    updatedAt: IsoDateSchema
  })
  .strict()
export type Budget = z.infer<typeof BudgetSchema>

export const HeartbeatTriggerSchema = z.enum([
  'schedule',
  'assignment',
  'comment',
  'manual',
  'approval-resolution'
])
export type HeartbeatTrigger = z.infer<typeof HeartbeatTriggerSchema>

export const HeartbeatStatusSchema = z.enum([
  'queued',
  'dispatched',
  'completed',
  'failed',
  'cancelled'
])
export type HeartbeatStatus = z.infer<typeof HeartbeatStatusSchema>

export const HeartbeatSchema = z
  .object({
    id: IdSchema,
    organizationId: IdSchema,
    agentId: IdSchema,
    trigger: HeartbeatTriggerSchema,
    /** What caused the wake: a task, comment or approval id. External to this model. */
    triggerRef: z.string().max(200).nullable(),
    detail: z.string().max(1000).nullable(),
    status: HeartbeatStatusSchema,
    /** Null means "due now"; a time means "not before". */
    scheduledFor: IsoDateSchema.nullable(),
    attempts: z.number().int().min(0).max(1000),
    runId: z.string().max(200).nullable(),
    /** Set when the runtime parked the wake behind an approval; never resolved here. */
    approvalId: z.string().max(200).nullable(),
    result: z.string().max(2000).nullable(),
    createdAt: IsoDateSchema,
    updatedAt: IsoDateSchema,
    dispatchedAt: IsoDateSchema.nullable(),
    finishedAt: IsoDateSchema.nullable()
  })
  .strict()
export type Heartbeat = z.infer<typeof HeartbeatSchema>

export const SpendRecordSchema = z
  .object({
    id: IdSchema,
    organizationId: IdSchema,
    amountCents: z.number().int().positive().max(COMPANY_LIMITS.moneyCents),
    reason: z.string().trim().min(1).max(300),
    agentId: IdSchema.nullable(),
    projectId: IdSchema.nullable(),
    /** Every budget this spend was charged against. */
    budgetIds: z.array(IdSchema).max(3),
    idempotencyKey: z.string().trim().min(1).max(120).nullable(),
    at: IsoDateSchema
  })
  .strict()
export type SpendRecord = z.infer<typeof SpendRecordSchema>

export const ACTIVITY_KINDS = [
  'organization.created',
  'organization.updated',
  'agent.added',
  'agent.updated',
  'goal.set',
  'budget.set',
  'spend.recorded',
  'spend.refused',
  'heartbeat.requested',
  'heartbeat.dispatched',
  'heartbeat.refused',
  'heartbeat.resolved'
] as const

export const ActivityKindSchema = z.enum(ACTIVITY_KINDS)
export type ActivityKind = z.infer<typeof ActivityKindSchema>

export const ActivityActorSchema = z
  .object({
    kind: z.enum(['human', 'agent', 'system']),
    id: IdSchema.nullable()
  })
  .strict()
export type ActivityActor = z.infer<typeof ActivityActorSchema>

export const ActivityEntrySchema = z
  .object({
    id: IdSchema,
    organizationId: IdSchema,
    at: IsoDateSchema,
    kind: ActivityKindSchema,
    actor: ActivityActorSchema,
    summary: z.string().trim().min(1).max(500),
    /** Flat, non-secret breadcrumbs. Never prompts, never credentials. */
    details: z.record(z.string(), z.string().max(500))
  })
  .strict()
export type ActivityEntry = z.infer<typeof ActivityEntrySchema>

export const CompanyStateSchema = z
  .object({
    version: z.literal(COMPANY_STATE_VERSION),
    organization: OrganizationSchema,
    agents: z.array(AgentMemberSchema).max(COMPANY_LIMITS.agents),
    goals: z.array(GoalSchema).max(COMPANY_LIMITS.goals),
    budgets: z.array(BudgetSchema).max(COMPANY_LIMITS.budgets),
    heartbeats: z.array(HeartbeatSchema).max(COMPANY_LIMITS.heartbeats),
    spends: z.array(SpendRecordSchema).max(COMPANY_LIMITS.spends),
    activity: z.array(ActivityEntrySchema).max(COMPANY_LIMITS.activity),
    updatedAt: IsoDateSchema
  })
  .strict()
export type CompanyState = z.infer<typeof CompanyStateSchema>

/* ── operation inputs ─────────────────────────────────────────────────────
 * Kept beside the record schemas so callers (IPC, tests, future renderer
 * contracts) validate with the same rules the service applies.
 */

export const CreateOrganizationInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(2000).optional()
  })
  .strict()
export type CreateOrganizationInput = z.infer<typeof CreateOrganizationInputSchema>

export const AddAgentInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    role: z.string().trim().min(1).max(64),
    title: z.string().trim().min(1).max(120).optional(),
    reportsTo: IdSchema.nullable().optional(),
    capabilities: z.array(CapabilityLabelSchema).max(COMPANY_LIMITS.capabilities).default([]),
    status: AgentStatusSchema.default('active')
  })
  .strict()
export type AddAgentInput = z.infer<typeof AddAgentInputSchema>

export const UpdateAgentInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    role: z.string().trim().min(1).max(64).optional(),
    title: z.string().trim().min(1).max(120).optional(),
    reportsTo: IdSchema.nullable().optional(),
    capabilities: z.array(CapabilityLabelSchema).max(COMPANY_LIMITS.capabilities).optional(),
    status: AgentStatusSchema.optional()
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: 'at least one field is required' })
export type UpdateAgentInput = z.infer<typeof UpdateAgentInputSchema>

export const SetGoalInputSchema = z
  .object({
    id: IdSchema.optional(),
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().max(4000).optional(),
    level: GoalLevelSchema.optional(),
    status: GoalStatusSchema.optional(),
    parentId: IdSchema.nullable().optional(),
    ownerAgentId: IdSchema.nullable().optional()
  })
  .strict()
export type SetGoalInput = z.infer<typeof SetGoalInputSchema>

export const SetBudgetInputSchema = z
  .object({
    scope: BudgetScopeSchema,
    /** Defaults to the organization id for `company`; required otherwise. */
    scopeId: IdSchema.optional(),
    limitCents: MoneyCentsSchema
  })
  .strict()
export type SetBudgetInput = z.infer<typeof SetBudgetInputSchema>

export const RecordSpendInputSchema = z
  .object({
    amountCents: z.number().int().positive().max(COMPANY_LIMITS.moneyCents),
    reason: z.string().trim().min(1).max(300),
    agentId: IdSchema.optional(),
    projectId: IdSchema.optional(),
    idempotencyKey: z.string().trim().min(1).max(120).optional()
  })
  .strict()
export type RecordSpendInput = z.infer<typeof RecordSpendInputSchema>

export const RequestHeartbeatInputSchema = z
  .object({
    agentId: IdSchema,
    trigger: HeartbeatTriggerSchema,
    triggerRef: z.string().max(200).optional(),
    detail: z.string().max(1000).optional(),
    scheduledFor: IsoDateSchema.optional()
  })
  .strict()
export type RequestHeartbeatInput = z.infer<typeof RequestHeartbeatInputSchema>

export const ResolveHeartbeatInputSchema = z
  .object({
    status: z.enum(['completed', 'failed', 'cancelled']),
    result: z.string().max(2000).optional()
  })
  .strict()
export type ResolveHeartbeatInput = z.infer<typeof ResolveHeartbeatInputSchema>
