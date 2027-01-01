/**
 * The control plane's records, validated by zod.
 *
 * The control plane describes *what should exist*: installations, namespaces,
 * agent definitions, their immutable revisions, deployments (a revision plus
 * the compute target it was admitted for), service principals and role
 * bindings. It never runs an agent and never executes a tool; where work
 * actually happens is the data plane's business (`dataPlane.ts`).
 *
 * Every record carries both `installationId` and `namespaceId`. That is the
 * tenancy boundary, not decoration: the store refuses a document whose records
 * disagree with the file they live in, so a record copied between tenants
 * fails at rest instead of leaking through a query.
 */
import { z } from 'zod'

export const CONTROL_PLANE_STATE_VERSION = 1

export const CONTROL_PLANE_LIMITS = {
  agents: 100,
  revisions: 5000,
  deployments: 5000,
  servicePrincipals: 500,
  roleBindings: 1000,
  audit: 100_000,
  instructionsChars: 200_000,
  tools: 128,
  targetChars: 512
} as const

/** One path-safe segment: ids double as file names under the profile. */
export const IdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'must be a path-safe identifier')

export const IsoDateSchema = z.iso.datetime({ offset: true })

export const NameSchema = z.string().trim().min(1).max(200)

export const DescriptionSchema = z.string().trim().min(1).max(4000)

/* ── installation ────────────────────────────────────────────────────────── */

/**
 * One control plane per profile. An installation is the outermost tenant: a
 * namespace id only means something inside the installation that owns it.
 */
export const InstallationSchema = z
  .object({
    id: IdSchema,
    name: NameSchema,
    createdAt: IsoDateSchema,
    updatedAt: IsoDateSchema
  })
  .strict()
export type Installation = z.infer<typeof InstallationSchema>

/* ── namespaces ──────────────────────────────────────────────────────────── */

export const NamespaceStatusSchema = z.enum(['active', 'archived'])
export type NamespaceStatus = z.infer<typeof NamespaceStatusSchema>

export const NamespaceSchema = z
  .object({
    id: IdSchema,
    installationId: IdSchema,
    name: NameSchema,
    description: DescriptionSchema.optional(),
    status: NamespaceStatusSchema,
    createdAt: IsoDateSchema,
    updatedAt: IsoDateSchema
  })
  .strict()
export type Namespace = z.infer<typeof NamespaceSchema>

/* ── identity and RBAC ───────────────────────────────────────────────────── */

export const PERMISSIONS = [
  'namespace.read',
  'namespace.manage',
  'agent.read',
  'agent.write',
  'agent.deploy',
  'revision.read',
  'revision.rollback',
  'deployment.read',
  'principal.read',
  'principal.manage',
  'role.read',
  'role.manage',
  'audit.read'
] as const

export const PermissionSchema = z.enum(PERMISSIONS)
export type Permission = z.infer<typeof PermissionSchema>

/**
 * Ordered from least to most authority. The rank is what keeps a bind from
 * quietly widening: an actor can never hand out more than it holds.
 */
export const RoleSchema = z.enum(['viewer', 'operator', 'admin', 'owner'])
export type Role = z.infer<typeof RoleSchema>

export const ServicePrincipalKindSchema = z.enum(['human', 'service', 'agent'])
export type ServicePrincipalKind = z.infer<typeof ServicePrincipalKindSchema>

/**
 * A named identity inside one namespace. Humans, services and agents are all
 * principals; a RoleBinding is what gives a principal authority.
 */
export const ServicePrincipalSchema = z
  .object({
    id: IdSchema,
    installationId: IdSchema,
    namespaceId: IdSchema,
    name: NameSchema,
    kind: ServicePrincipalKindSchema,
    description: DescriptionSchema.optional(),
    disabled: z.boolean(),
    createdAt: IsoDateSchema,
    updatedAt: IsoDateSchema
  })
  .strict()
export type ServicePrincipal = z.infer<typeof ServicePrincipalSchema>

export const RoleBindingSchema = z
  .object({
    id: IdSchema,
    installationId: IdSchema,
    namespaceId: IdSchema,
    principalId: IdSchema,
    role: RoleSchema,
    createdAt: IsoDateSchema,
    createdBy: IdSchema
  })
  .strict()
export type RoleBinding = z.infer<typeof RoleBindingSchema>

/* ── compute placement ───────────────────────────────────────────────────── */

/**
 * Where a deployment is admitted to run. `dry-run` is the only fully
 * implemented driver in this slice; `kubernetes` and `ssh` are declared
 * contracts that validate their configuration and then refuse to act.
 */
export const ComputeDriverKindSchema = z.enum(['dry-run', 'kubernetes', 'ssh'])
export type ComputeDriverKind = z.infer<typeof ComputeDriverKindSchema>

/* ── agents and immutable revisions ─────────────────────────────────────── */

export const ToolNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9._-]*$/, 'a tool name is lowercase, dotted or dashed')

/**
 * Everything that can change an agent's behaviour. It is frozen into a
 * revision: editing an agent appends a revision, it never rewrites one.
 */
export const AgentRevisionSpecSchema = z
  .object({
    instructions: z.string().min(1).max(CONTROL_PLANE_LIMITS.instructionsChars),
    model: z.string().trim().min(1).max(200),
    tools: z.array(ToolNameSchema).max(CONTROL_PLANE_LIMITS.tools),
    executionMode: z.enum(['embedded', 'dedicated'])
  })
  .strict()
export type AgentRevisionSpec = z.infer<typeof AgentRevisionSpecSchema>

export const AgentRevisionSpecPatchSchema = z
  .object({
    instructions: z.string().min(1).max(CONTROL_PLANE_LIMITS.instructionsChars).optional(),
    model: z.string().trim().min(1).max(200).optional(),
    tools: z.array(ToolNameSchema).max(CONTROL_PLANE_LIMITS.tools).optional(),
    executionMode: z.enum(['embedded', 'dedicated']).optional()
  })
  .strict()
export type AgentRevisionSpecPatch = z.infer<typeof AgentRevisionSpecPatchSchema>

/**
 * An agent's identity. `latestRevision` is a pointer, not the revision list:
 * the revisions themselves live beside it and are never edited.
 */
export const AgentDefinitionSchema = z
  .object({
    id: IdSchema,
    installationId: IdSchema,
    namespaceId: IdSchema,
    name: NameSchema,
    description: DescriptionSchema.optional(),
    servicePrincipalId: IdSchema,
    latestRevision: z.number().int().positive(),
    currentDeploymentId: IdSchema.nullable(),
    createdAt: IsoDateSchema,
    updatedAt: IsoDateSchema
  })
  .strict()
export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>

export const AgentRevisionSchema = z
  .object({
    id: IdSchema,
    installationId: IdSchema,
    namespaceId: IdSchema,
    agentId: IdSchema,
    revision: z.number().int().positive(),
    spec: AgentRevisionSpecSchema,
    /** SHA-256 of the canonical spec; rechecked on every load. */
    contentHash: z.string().regex(/^[a-f0-9]{64}$/),
    createdAt: IsoDateSchema,
    createdBy: IdSchema
  })
  .strict()
export type AgentRevision = z.infer<typeof AgentRevisionSchema>

export const DeploymentStatusSchema = z.enum([
  'pending',
  'active',
  'superseded',
  'failed',
  'stopped'
])
export type DeploymentStatus = z.infer<typeof DeploymentStatusSchema>

/**
 * A request to run one exact revision somewhere. The record is the control
 * plane's durable intent; a data plane may act on it, but the control plane
 * itself has no tool to execute.
 */
export const DeploymentSchema = z
  .object({
    id: IdSchema,
    installationId: IdSchema,
    namespaceId: IdSchema,
    agentId: IdSchema,
    revisionId: IdSchema,
    revision: z.number().int().positive(),
    computeDriver: ComputeDriverKindSchema,
    computeTarget: z.string().trim().min(1).max(CONTROL_PLANE_LIMITS.targetChars),
    status: DeploymentStatusSchema,
    createdAt: IsoDateSchema,
    updatedAt: IsoDateSchema,
    createdBy: IdSchema
  })
  .strict()
export type Deployment = z.infer<typeof DeploymentSchema>

/* ── audit ──────────────────────────────────────────────────────────────── */

export const AuditActionSchema = z.enum([
  'namespace.created',
  'agent.defined',
  'agent.revision.created',
  'deployment.requested',
  'deployment.rolled_back',
  'deployment.dispatched',
  'deployment.refused',
  'servicePrincipal.created',
  'roleBinding.created'
])
export type AuditAction = z.infer<typeof AuditActionSchema>

export const AuditResourceKindSchema = z.enum([
  'namespace',
  'agent',
  'agentRevision',
  'deployment',
  'servicePrincipal',
  'roleBinding'
])
export type AuditResourceKind = z.infer<typeof AuditResourceKindSchema>

/**
 * Append-only. Entries are written in the same atomic document write as the
 * mutation they describe, so a persisted mutation without its audit entry is
 * impossible, and an entry is never removed or edited by the service.
 */
export const AuditRecordSchema = z
  .object({
    id: IdSchema,
    installationId: IdSchema,
    namespaceId: IdSchema,
    at: IsoDateSchema,
    actorId: IdSchema,
    action: AuditActionSchema,
    resourceKind: AuditResourceKindSchema,
    resourceId: IdSchema,
    outcome: z.enum(['success', 'denied', 'failure']),
    details: z.record(z.string(), z.string().max(500))
  })
  .strict()
export type AuditRecord = z.infer<typeof AuditRecordSchema>

/* ── the persisted document ─────────────────────────────────────────────── */

export const ControlPlaneStateSchema = z
  .object({
    version: z.literal(CONTROL_PLANE_STATE_VERSION),
    installationId: IdSchema,
    namespace: NamespaceSchema,
    agents: z.array(AgentDefinitionSchema).max(CONTROL_PLANE_LIMITS.agents),
    revisions: z.array(AgentRevisionSchema).max(CONTROL_PLANE_LIMITS.revisions),
    deployments: z.array(DeploymentSchema).max(CONTROL_PLANE_LIMITS.deployments),
    servicePrincipals: z
      .array(ServicePrincipalSchema)
      .max(CONTROL_PLANE_LIMITS.servicePrincipals),
    roleBindings: z.array(RoleBindingSchema).max(CONTROL_PLANE_LIMITS.roleBindings),
    audit: z.array(AuditRecordSchema).max(CONTROL_PLANE_LIMITS.audit),
    updatedAt: IsoDateSchema
  })
  .strict()
export type ControlPlaneState = z.infer<typeof ControlPlaneStateSchema>

/* ── operation inputs ─────────────────────────────────────────────────────
 * Kept beside the record schemas so the service, tests and a future IPC/CLI
 * contract all validate with exactly the same rules.
 */

export const OpenInstallationInputSchema = z
  .object({
    id: IdSchema.optional(),
    name: NameSchema
  })
  .strict()
export type OpenInstallationInput = z.infer<typeof OpenInstallationInputSchema>

export const CreateNamespaceInputSchema = z
  .object({
    name: NameSchema,
    description: DescriptionSchema.optional(),
    /** The first principal is created with the namespace and owns it. */
    owner: z
      .object({
        name: NameSchema,
        kind: ServicePrincipalKindSchema.default('human')
      })
      .strict()
  })
  .strict()
export type CreateNamespaceInput = z.infer<typeof CreateNamespaceInputSchema>

export const DefineAgentInputSchema = z
  .object({
    name: NameSchema,
    description: DescriptionSchema.optional(),
    /** Defaults to the acting principal. Must belong to this namespace. */
    servicePrincipalId: IdSchema.optional(),
    spec: AgentRevisionSpecSchema
  })
  .strict()
export type DefineAgentInput = z.infer<typeof DefineAgentInputSchema>

export const UpdateAgentInputSchema = z
  .object({
    agentId: IdSchema,
    name: NameSchema.optional(),
    description: DescriptionSchema.optional(),
    /** Merged over the latest revision's spec; the result becomes a new revision. */
    spec: AgentRevisionSpecPatchSchema.optional()
  })
  .strict()
  .refine(
    (value) =>
      value.name !== undefined || value.description !== undefined || value.spec !== undefined,
    { message: 'at least one change is required' }
  )
export type UpdateAgentInput = z.infer<typeof UpdateAgentInputSchema>

export const DeployRevisionInputSchema = z
  .object({
    agentId: IdSchema,
    revision: z.number().int().positive(),
    driver: ComputeDriverKindSchema.default('dry-run'),
    target: z.string().trim().min(1).max(CONTROL_PLANE_LIMITS.targetChars)
  })
  .strict()
export type DeployRevisionInput = z.infer<typeof DeployRevisionInputSchema>

export const RollbackRevisionInputSchema = z
  .object({
    agentId: IdSchema,
    toRevision: z.number().int().positive(),
    driver: ComputeDriverKindSchema.default('dry-run'),
    target: z.string().trim().min(1).max(CONTROL_PLANE_LIMITS.targetChars)
  })
  .strict()
export type RollbackRevisionInput = z.infer<typeof RollbackRevisionInputSchema>

export const CreateServicePrincipalInputSchema = z
  .object({
    name: NameSchema,
    kind: ServicePrincipalKindSchema.default('service'),
    description: DescriptionSchema.optional()
  })
  .strict()
export type CreateServicePrincipalInput = z.infer<typeof CreateServicePrincipalInputSchema>

export const BindRoleInputSchema = z
  .object({
    principalId: IdSchema,
    role: RoleSchema
  })
  .strict()
export type BindRoleInput = z.infer<typeof BindRoleInputSchema>

export const CheckPermissionInputSchema = z
  .object({
    principalId: IdSchema,
    permission: PermissionSchema
  })
  .strict()
export type CheckPermissionInput = z.infer<typeof CheckPermissionInputSchema>
