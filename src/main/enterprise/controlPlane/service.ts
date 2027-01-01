/**
 * The control-plane service: typed operations over one installation's
 * namespaces.
 *
 * Every public method takes the installation id first, and every namespace
 * operation takes the namespace id and the acting principal. The store only
 * ever opens the file for that one namespace, and the service re-checks the
 * installation and namespace on the loaded document before it decides
 * anything, so a valid id for tenant A can never act on tenant B.
 *
 * Mutations return a typed `ControlPlaneResult` instead of throwing: a refusal
 * (a stale revision, a missing role, a driver that cannot act) is an answer the
 * caller branches on by `code`. A successful mutation appends exactly one
 * audit record in the same atomic document write as the change it describes.
 *
 * The service never runs an agent and never executes a tool. A deployment is a
 * durable intent; the optional `DataPlanePort` is the only way it leaves this
 * process, and no data-plane implementation ships here.
 */
import { z } from 'zod'
import { newId, nowIso } from '../../util'
import {
  ComputeDriverUnavailableError,
  ComputeTargetError,
  dryRunComputeDriver,
  type ComputeDeploymentPlan,
  type ComputeDriver
} from './compute'
import type { DataPlanePort, DataPlaneReceipt } from './dataPlane'
import { revisionContentHash } from './hash'
import { authorityFor, canGrantRole } from './rbac'
import {
  AgentRevisionSpecSchema,
  BindRoleInputSchema,
  CheckPermissionInputSchema,
  CONTROL_PLANE_STATE_VERSION,
  CreateNamespaceInputSchema,
  CreateServicePrincipalInputSchema,
  DefineAgentInputSchema,
  DeployRevisionInputSchema,
  IdSchema,
  OpenInstallationInputSchema,
  RollbackRevisionInputSchema,
  UpdateAgentInputSchema,
  type AgentDefinition,
  type AgentRevision,
  type AgentRevisionSpec,
  type AuditAction,
  type AuditRecord,
  type AuditResourceKind,
  type BindRoleInput,
  type CheckPermissionInput,
  type ComputeDriverKind,
  type ControlPlaneState,
  type CreateServicePrincipalInput,
  type DefineAgentInput,
  type DeployRevisionInput,
  type Deployment,
  type Installation,
  type Namespace,
  type Permission,
  type Role,
  type RoleBinding,
  type RollbackRevisionInput,
  type ServicePrincipal,
  type UpdateAgentInput
} from './schemas'
import { ControlPlaneStore, ControlPlaneStoreError } from './store'

export type ControlPlaneErrorCode =
  | 'validation/invalid'
  | 'installation/not-found'
  | 'installation/mismatch'
  | 'namespace/not-found'
  | 'namespace/exists'
  | 'namespace/archived'
  | 'agent/not-found'
  | 'agent/exists'
  | 'agent/no-change'
  | 'revision/not-found'
  | 'revision/stale'
  | 'revision/not-rollbackable'
  | 'deployment/not-found'
  | 'deployment/current'
  | 'principal/not-found'
  | 'principal/exists'
  | 'principal/disabled'
  | 'roleBinding/exists'
  | 'rbac/denied'
  | 'compute/unavailable'
  | 'compute/invalid-target'
  | 'dataPlane/refused'

export interface ControlPlaneFailure {
  ok: false
  code: ControlPlaneErrorCode
  message: string
  details?: Record<string, unknown>
}

export type ControlPlaneResult<T> = { ok: true; value: T } | ControlPlaneFailure

function ok<T>(value: T): ControlPlaneResult<T> {
  return { ok: true, value }
}

function fail(
  code: ControlPlaneErrorCode,
  message: string,
  details?: Record<string, unknown>
): ControlPlaneFailure {
  return details ? { ok: false, code, message, details } : { ok: false, code, message }
}

function invalid(error: z.ZodError): ControlPlaneFailure {
  const message = error.issues
    .map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
    .join('; ')
  return { ok: false, code: 'validation/invalid', message }
}

function checkIds(values: Array<[string, string]>): ControlPlaneFailure | null {
  for (const [field, value] of values) {
    if (!IdSchema.safeParse(value).success) {
      return fail('validation/invalid', `${field} "${String(value)}" is not a valid identifier.`)
    }
  }
  return null
}

export interface CreateNamespaceResult {
  namespace: Namespace
  owner: ServicePrincipal
}

export interface AgentRevisionResult {
  agent: AgentDefinition
  revision: AgentRevision
}

export interface DeployResult {
  deployment: Deployment
  plan: ComputeDeploymentPlan
  /** Present only when a data plane is attached. */
  receipt: DataPlaneReceipt | null
}

export interface PermissionDecision {
  principalId: string
  permission: Permission
  allowed: boolean
  roles: Role[]
  reason: string
}

export interface ControlPlaneServiceOptions {
  store: ControlPlaneStore
  /** Injected drivers by kind. Defaults to the dry-run driver only. */
  computeDrivers?: Partial<Record<ComputeDriverKind, ComputeDriver>>
  /** Where a deployment may be handed after it is durably recorded. */
  dataPlane?: DataPlanePort
  /** ISO clock, injectable for deterministic tests. */
  clock?: () => string
  /** Id minting, injectable for deterministic tests. */
  idFactory?: (prefix: string) => string
}

type PlacementMode = 'deploy' | 'rollback'

const AuditLimitSchema = z.number().int().min(1).max(1000).optional()

export class ControlPlaneService {
  private readonly store: ControlPlaneStore
  private readonly computeDrivers: Map<ComputeDriverKind, ComputeDriver>
  private readonly dataPlane: DataPlanePort | undefined
  private readonly clock: () => string
  private readonly idFactory: (prefix: string) => string
  /** Serializes whole placement pipelines per tenant, including the dispatch gap. */
  private readonly placementQueues = new Map<string, Promise<void>>()

  constructor(options: ControlPlaneServiceOptions) {
    this.store = options.store
    this.computeDrivers = new Map(
      Object.entries(options.computeDrivers ?? { 'dry-run': dryRunComputeDriver }) as Array<
        [ComputeDriverKind, ComputeDriver]
      >
    )
    this.dataPlane = options.dataPlane
    this.clock = options.clock ?? nowIso
    this.idFactory = options.idFactory ?? newId
  }

  /* ── installation ──────────────────────────────────────────────────────── */

  /** Open this profile's installation once; later calls return the same one. */
  async openInstallation(input: unknown): Promise<ControlPlaneResult<Installation>> {
    const parsed = OpenInstallationInputSchema.safeParse(input)
    if (!parsed.success) return invalid(parsed.error)
    const existing = await this.store.readInstallation()
    if (existing) {
      if (parsed.data.id && parsed.data.id !== existing.id) {
        return fail(
          'installation/mismatch',
          `This profile already belongs to installation "${existing.id}", not "${parsed.data.id}".`
        )
      }
      return ok(existing)
    }
    const now = this.clock()
    const installation: Installation = {
      id: parsed.data.id ?? this.idFactory('ins'),
      name: parsed.data.name,
      createdAt: now,
      updatedAt: now
    }
    try {
      await this.store.createInstallation(installation)
    } catch (error) {
      if (error instanceof ControlPlaneStoreError && error.code === 'installation/exists') {
        const raced = await this.store.readInstallation()
        if (raced) return ok(raced)
      }
      throw error
    }
    return ok(installation)
  }

  async getInstallation(installationId: string): Promise<ControlPlaneResult<Installation>> {
    return this.requireInstallation(installationId)
  }

  private async requireInstallation(
    installationId: string
  ): Promise<ControlPlaneResult<Installation>> {
    const idProblem = checkIds([['installationId', installationId]])
    if (idProblem) return idProblem
    const installation = await this.store.readInstallation()
    if (!installation) {
      return fail(
        'installation/not-found',
        'This profile has no control-plane installation yet; open one first.'
      )
    }
    if (installation.id !== installationId) {
      return fail(
        'installation/mismatch',
        `This profile belongs to installation "${installation.id}", not "${installationId}".`
      )
    }
    return ok(installation)
  }

  /* ── namespaces ────────────────────────────────────────────────────────── */

  /**
   * Create a namespace and its first owner principal. This is the only
   * operation that runs without an existing role: the owner binding it creates
   * is what every later operation is checked against.
   */
  async createNamespace(
    installationId: string,
    input: unknown
  ): Promise<ControlPlaneResult<CreateNamespaceResult>> {
    const installation = await this.requireInstallation(installationId)
    if (!installation.ok) return installation
    const parsed = CreateNamespaceInputSchema.safeParse(input)
    if (!parsed.success) return invalid(parsed.error)

    const now = this.clock()
    const namespaceId = this.idFactory('ns')
    const ownerId = this.idFactory('sp')
    const namespace: Namespace = {
      id: namespaceId,
      installationId,
      name: parsed.data.name,
      ...(parsed.data.description ? { description: parsed.data.description } : {}),
      status: 'active',
      createdAt: now,
      updatedAt: now
    }
    const owner: ServicePrincipal = {
      id: ownerId,
      installationId,
      namespaceId,
      name: parsed.data.owner.name,
      kind: parsed.data.owner.kind,
      disabled: false,
      createdAt: now,
      updatedAt: now
    }
    const ownerBinding: RoleBinding = {
      id: this.idFactory('rb'),
      installationId,
      namespaceId,
      principalId: ownerId,
      role: 'owner',
      createdAt: now,
      createdBy: ownerId
    }
    const state: ControlPlaneState = {
      version: CONTROL_PLANE_STATE_VERSION,
      installationId,
      namespace,
      agents: [],
      revisions: [],
      deployments: [],
      servicePrincipals: [owner],
      roleBindings: [ownerBinding],
      audit: [],
      updatedAt: now
    }
    this.appendAudit(state, now, ownerId, 'namespace.created', 'namespace', namespaceId, {
      name: namespace.name
    })

    try {
      await this.store.createNamespace(state)
    } catch (error) {
      if (error instanceof ControlPlaneStoreError) {
        if (error.code === 'namespace/exists') {
          return fail('namespace/exists', error.message)
        }
        if (error.code === 'store/invalid-id') {
          return fail('validation/invalid', error.message)
        }
      }
      throw error
    }
    return ok({ namespace, owner })
  }

  /** Namespaces in this installation where the actor holds at least one role. */
  async listNamespaces(
    installationId: string,
    actorId: string
  ): Promise<ControlPlaneResult<Namespace[]>> {
    const installation = await this.requireInstallation(installationId)
    if (!installation.ok) return installation
    const idProblem = checkIds([['actorId', actorId]])
    if (idProblem) return idProblem

    const namespaces: Namespace[] = []
    for (const namespaceId of await this.store.listNamespaceIds()) {
      const state = await this.store.getNamespace(namespaceId)
      if (!state || state.installationId !== installationId) continue
      if (authorityFor(state.roleBindings, actorId).roles.length === 0) continue
      namespaces.push(state.namespace)
    }
    return ok(
      namespaces.sort(
        (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
      )
    )
  }

  async getNamespace(
    installationId: string,
    namespaceId: string,
    actorId: string
  ): Promise<ControlPlaneResult<Namespace>> {
    return this.readAuthorized(
      installationId,
      namespaceId,
      actorId,
      'namespace.read',
      (state) => ok(state.namespace)
    )
  }

  /* ── agents and immutable revisions ───────────────────────────────────── */

  /** Create an agent and its first revision (revision 1). */
  async defineAgent(
    installationId: string,
    namespaceId: string,
    actorId: string,
    input: unknown
  ): Promise<ControlPlaneResult<AgentRevisionResult>> {
    const parsed = DefineAgentInputSchema.safeParse(input)
    if (!parsed.success) return invalid(parsed.error)
    const data: DefineAgentInput = parsed.data
    return this.mutate(installationId, namespaceId, actorId, 'agent.write', (draft, context) => {
      if (draft.namespace.status !== 'active') {
        return fail('namespace/archived', `Namespace "${namespaceId}" is ${draft.namespace.status}.`)
      }
      const principalId = data.servicePrincipalId ?? context.actor.id
      const principal = draft.servicePrincipals.find((candidate) => candidate.id === principalId)
      if (!principal) {
        return fail('principal/not-found', `Service principal "${principalId}" does not exist.`)
      }
      if (principal.disabled) {
        return fail('principal/disabled', `Service principal "${principalId}" is disabled.`)
      }
      if (draft.agents.some((agent) => agent.name === data.name)) {
        return fail('agent/exists', `An agent named "${data.name}" already exists in this namespace.`)
      }

      const agentId = this.idFactory('agt')
      const revisionId = this.idFactory('rev')
      const revision: AgentRevision = {
        id: revisionId,
        installationId,
        namespaceId,
        agentId,
        revision: 1,
        spec: data.spec,
        contentHash: revisionContentHash(data.spec),
        createdAt: context.now,
        createdBy: context.actor.id
      }
      const agent: AgentDefinition = {
        id: agentId,
        installationId,
        namespaceId,
        name: data.name,
        ...(data.description ? { description: data.description } : {}),
        servicePrincipalId: principal.id,
        latestRevision: 1,
        currentDeploymentId: null,
        createdAt: context.now,
        updatedAt: context.now
      }
      draft.agents.push(agent)
      draft.revisions.push(revision)
      this.appendAudit(draft, context.now, context.actor.id, 'agent.defined', 'agent', agentId, {
        name: agent.name,
        revision: '1',
        revisionId
      })
      return ok({ agent, revision })
    })
  }

  /**
   * Change an agent by appending a revision. The previous revisions are never
   * touched; the agent's `latestRevision` pointer moves forward only.
   */
  async updateAgent(
    installationId: string,
    namespaceId: string,
    actorId: string,
    input: unknown
  ): Promise<ControlPlaneResult<AgentRevisionResult>> {
    const parsed = UpdateAgentInputSchema.safeParse(input)
    if (!parsed.success) return invalid(parsed.error)
    const data: UpdateAgentInput = parsed.data
    return this.mutate(installationId, namespaceId, actorId, 'agent.write', (draft, context) => {
      if (draft.namespace.status !== 'active') {
        return fail('namespace/archived', `Namespace "${namespaceId}" is ${draft.namespace.status}.`)
      }
      const agent = draft.agents.find((candidate) => candidate.id === data.agentId)
      if (!agent) return fail('agent/not-found', `Agent "${data.agentId}" does not exist.`)
      const latest = draft.revisions.find(
        (revision) => revision.agentId === agent.id && revision.revision === agent.latestRevision
      )
      if (!latest) {
        throw new Error(`Agent "${agent.id}" has no revision ${agent.latestRevision}.`)
      }

      const mergedSpec = AgentRevisionSpecSchema.safeParse({
        ...latest.spec,
        ...(data.spec ?? {})
      })
      if (!mergedSpec.success) return invalid(mergedSpec.error)
      const nextName = data.name ?? agent.name
      const nextDescription = data.description ?? agent.description
      const nextSpec: AgentRevisionSpec = mergedSpec.data
      const specUnchanged = revisionContentHash(nextSpec) === latest.contentHash
      const metaUnchanged = nextName === agent.name && nextDescription === agent.description
      if (specUnchanged && metaUnchanged) {
        return fail('agent/no-change', `Agent "${agent.id}" already matches that definition.`)
      }
      if (
        nextName !== agent.name &&
        draft.agents.some((candidate) => candidate.id !== agent.id && candidate.name === nextName)
      ) {
        return fail('agent/exists', `An agent named "${nextName}" already exists in this namespace.`)
      }

      const nextNumber = agent.latestRevision + 1
      const revision: AgentRevision = {
        id: this.idFactory('rev'),
        installationId,
        namespaceId,
        agentId: agent.id,
        revision: nextNumber,
        spec: nextSpec,
        contentHash: revisionContentHash(nextSpec),
        createdAt: context.now,
        createdBy: context.actor.id
      }
      draft.revisions.push(revision)
      agent.name = nextName
      if (nextDescription !== undefined) agent.description = nextDescription
      agent.latestRevision = nextNumber
      agent.updatedAt = context.now
      this.appendAudit(
        draft,
        context.now,
        context.actor.id,
        'agent.revision.created',
        'agentRevision',
        revision.id,
        { agentId: agent.id, revision: String(nextNumber) }
      )
      return ok({ agent, revision })
    })
  }

  async getAgent(
    installationId: string,
    namespaceId: string,
    actorId: string,
    agentId: string
  ): Promise<ControlPlaneResult<AgentDefinition>> {
    return this.readAuthorized(installationId, namespaceId, actorId, 'agent.read', (state) => {
      const agent = state.agents.find((candidate) => candidate.id === agentId)
      return agent ? ok(agent) : fail('agent/not-found', `Agent "${agentId}" does not exist.`)
    })
  }

  /** Full revision history, oldest first. Revisions are immutable. */
  async listRevisions(
    installationId: string,
    namespaceId: string,
    actorId: string,
    agentId: string
  ): Promise<ControlPlaneResult<AgentRevision[]>> {
    return this.readAuthorized(installationId, namespaceId, actorId, 'revision.read', (state) => {
      const agent = state.agents.find((candidate) => candidate.id === agentId)
      if (!agent) return fail('agent/not-found', `Agent "${agentId}" does not exist.`)
      return ok(
        state.revisions
          .filter((revision) => revision.agentId === agent.id)
          .sort((a, b) => a.revision - b.revision)
      )
    })
  }

  /* ── deployments ──────────────────────────────────────────────────────── */

  /**
   * Deploy exactly the latest revision. An older revision is refused as
   * stale: running it again is a rollback, with its own permission and audit
   * action.
   */
  async deployRevision(
    installationId: string,
    namespaceId: string,
    actorId: string,
    input: unknown
  ): Promise<ControlPlaneResult<DeployResult>> {
    const parsed = DeployRevisionInputSchema.safeParse(input)
    if (!parsed.success) return invalid(parsed.error)
    const data: DeployRevisionInput = parsed.data
    return this.place(
      installationId,
      namespaceId,
      actorId,
      'agent.deploy',
      'deploy',
      { agentId: data.agentId, revision: data.revision, driver: data.driver, target: data.target },
      'deployment.requested'
    )
  }

  /** Deploy an older revision on purpose. It is a new deployment, not a rewrite. */
  async rollbackRevision(
    installationId: string,
    namespaceId: string,
    actorId: string,
    input: unknown
  ): Promise<ControlPlaneResult<DeployResult>> {
    const parsed = RollbackRevisionInputSchema.safeParse(input)
    if (!parsed.success) return invalid(parsed.error)
    const data: RollbackRevisionInput = parsed.data
    return this.place(
      installationId,
      namespaceId,
      actorId,
      'revision.rollback',
      'rollback',
      { agentId: data.agentId, revision: data.toRevision, driver: data.driver, target: data.target },
      'deployment.rolled_back'
    )
  }

  async listDeployments(
    installationId: string,
    namespaceId: string,
    actorId: string,
    agentId?: string
  ): Promise<ControlPlaneResult<Deployment[]>> {
    return this.readAuthorized(installationId, namespaceId, actorId, 'deployment.read', (state) => {
      if (agentId !== undefined && !state.agents.some((agent) => agent.id === agentId)) {
        return fail('agent/not-found', `Agent "${agentId}" does not exist.`)
      }
      return ok(
        state.deployments
          .filter((deployment) => agentId === undefined || deployment.agentId === agentId)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      )
    })
  }

  /* ── principals and roles ─────────────────────────────────────────────── */

  async createServicePrincipal(
    installationId: string,
    namespaceId: string,
    actorId: string,
    input: unknown
  ): Promise<ControlPlaneResult<ServicePrincipal>> {
    const parsed = CreateServicePrincipalInputSchema.safeParse(input)
    if (!parsed.success) return invalid(parsed.error)
    const data: CreateServicePrincipalInput = parsed.data
    return this.mutate(installationId, namespaceId, actorId, 'principal.manage', (draft, context) => {
      if (
        draft.servicePrincipals.some(
          (principal) => principal.name.toLowerCase() === data.name.toLowerCase()
        )
      ) {
        return fail('principal/exists', `A principal named "${data.name}" already exists.`)
      }
      const principal: ServicePrincipal = {
        id: this.idFactory('sp'),
        installationId,
        namespaceId,
        name: data.name,
        kind: data.kind,
        ...(data.description ? { description: data.description } : {}),
        disabled: false,
        createdAt: context.now,
        updatedAt: context.now
      }
      draft.servicePrincipals.push(principal)
      this.appendAudit(
        draft,
        context.now,
        context.actor.id,
        'servicePrincipal.created',
        'servicePrincipal',
        principal.id,
        { name: principal.name, kind: principal.kind }
      )
      return ok(principal)
    })
  }

  async bindRole(
    installationId: string,
    namespaceId: string,
    actorId: string,
    input: unknown
  ): Promise<ControlPlaneResult<RoleBinding>> {
    const parsed = BindRoleInputSchema.safeParse(input)
    if (!parsed.success) return invalid(parsed.error)
    const data: BindRoleInput = parsed.data
    return this.mutate(installationId, namespaceId, actorId, 'role.manage', (draft, context) => {
      const principal = draft.servicePrincipals.find(
        (candidate) => candidate.id === data.principalId
      )
      if (!principal) {
        return fail('principal/not-found', `Service principal "${data.principalId}" does not exist.`)
      }
      if (principal.disabled) {
        return fail('principal/disabled', `Service principal "${data.principalId}" is disabled.`)
      }
      const actorAuthority = authorityFor(draft.roleBindings, context.actor.id)
      if (!canGrantRole(actorAuthority.roles, data.role)) {
        return fail(
          'rbac/denied',
          `Actor "${context.actor.id}" cannot grant "${data.role}"; its highest role is "${actorAuthority.highestRole ?? 'none'}".`
        )
      }
      if (
        draft.roleBindings.some(
          (binding) =>
            binding.principalId === data.principalId && binding.role === data.role
        )
      ) {
        return fail(
          'roleBinding/exists',
          `Principal "${data.principalId}" already holds "${data.role}".`
        )
      }
      const binding: RoleBinding = {
        id: this.idFactory('rb'),
        installationId,
        namespaceId,
        principalId: principal.id,
        role: data.role,
        createdAt: context.now,
        createdBy: context.actor.id
      }
      draft.roleBindings.push(binding)
      this.appendAudit(
        draft,
        context.now,
        context.actor.id,
        'roleBinding.created',
        'roleBinding',
        binding.id,
        { principalId: principal.id, role: data.role }
      )
      return ok(binding)
    })
  }

  async listRoleBindings(
    installationId: string,
    namespaceId: string,
    actorId: string
  ): Promise<ControlPlaneResult<RoleBinding[]>> {
    return this.readAuthorized(installationId, namespaceId, actorId, 'role.read', (state) =>
      ok([...state.roleBindings].sort((a, b) => a.id.localeCompare(b.id)))
    )
  }

  /**
   * What one principal may do in this namespace. A refusal to answer (the
   * actor cannot read roles) is a failure; `allowed: false` is a normal answer
   * about the inspected principal.
   */
  async checkPermission(
    installationId: string,
    namespaceId: string,
    actorId: string,
    input: unknown
  ): Promise<ControlPlaneResult<PermissionDecision>> {
    const parsed = CheckPermissionInputSchema.safeParse(input)
    if (!parsed.success) return invalid(parsed.error)
    const data: CheckPermissionInput = parsed.data
    return this.readAuthorized(installationId, namespaceId, actorId, 'role.read', (state) => {
      const principal = state.servicePrincipals.find(
        (candidate) => candidate.id === data.principalId
      )
      if (!principal) {
        return fail('principal/not-found', `Service principal "${data.principalId}" does not exist.`)
      }
      if (principal.disabled) {
        return fail('principal/disabled', `Service principal "${data.principalId}" is disabled.`)
      }
      const authority = authorityFor(state.roleBindings, principal.id)
      const allowed = authority.permissions.has(data.permission)
      const reason = allowed
        ? `Granted by ${authority.roles.join(', ')}.`
        : authority.roles.length > 0
          ? `Roles ${authority.roles.join(', ')} do not grant "${data.permission}".`
          : 'The principal holds no role in this namespace.'
      return ok({
        principalId: principal.id,
        permission: data.permission,
        allowed,
        roles: authority.roles,
        reason
      })
    })
  }

  /* ── audit ────────────────────────────────────────────────────────────── */

  /** The append-only trail, oldest first. `limit` keeps the most recent N. */
  async listAudit(
    installationId: string,
    namespaceId: string,
    actorId: string,
    limit?: number
  ): Promise<ControlPlaneResult<AuditRecord[]>> {
    const parsedLimit = AuditLimitSchema.safeParse(limit)
    if (!parsedLimit.success) return invalid(parsedLimit.error)
    return this.readAuthorized(installationId, namespaceId, actorId, 'audit.read', (state) => {
      const entries = parsedLimit.data ? state.audit.slice(-parsedLimit.data) : state.audit
      return ok([...entries])
    })
  }

  /* ── shared machinery ─────────────────────────────────────────────────── */

  private authorize(
    state: ControlPlaneState,
    installationId: string,
    actorId: string,
    permission: Permission
  ): ControlPlaneResult<ServicePrincipal> {
    if (
      state.installationId !== installationId ||
      state.namespace.installationId !== installationId
    ) {
      return fail(
        'namespace/not-found',
        `Namespace "${state.namespace.id}" does not exist in this installation.`
      )
    }
    const principal = state.servicePrincipals.find((candidate) => candidate.id === actorId)
    if (!principal) {
      return fail(
        'rbac/denied',
        `Actor "${actorId}" has no identity in namespace "${state.namespace.id}".`
      )
    }
    if (principal.disabled) {
      return fail('rbac/denied', `Actor principal "${actorId}" is disabled.`)
    }
    const authority = authorityFor(state.roleBindings, actorId)
    if (!authority.permissions.has(permission)) {
      return fail(
        'rbac/denied',
        `Actor "${actorId}" holds ${authority.roles.length > 0 ? authority.roles.join(', ') : 'no role'} and lacks "${permission}".`
      )
    }
    return ok(principal)
  }

  private async readAuthorized<T>(
    installationId: string,
    namespaceId: string,
    actorId: string,
    permission: Permission,
    read: (state: ControlPlaneState) => ControlPlaneResult<T>
  ): Promise<ControlPlaneResult<T>> {
    const idProblem = checkIds([
      ['namespaceId', namespaceId],
      ['actorId', actorId]
    ])
    if (idProblem) return idProblem
    const installation = await this.requireInstallation(installationId)
    if (!installation.ok) return installation
    const state = await this.store.getNamespace(namespaceId)
    if (!state) return fail('namespace/not-found', `Namespace "${namespaceId}" does not exist.`)
    const authorized = this.authorize(state, installationId, actorId, permission)
    if (!authorized.ok) return authorized
    return read(state)
  }

  private async mutate<T>(
    installationId: string,
    namespaceId: string,
    actorId: string,
    permission: Permission,
    change: (
      draft: ControlPlaneState,
      context: { now: string; actor: ServicePrincipal }
    ) => ControlPlaneResult<T>
  ): Promise<ControlPlaneResult<T>> {
    const idProblem = checkIds([
      ['namespaceId', namespaceId],
      ['actorId', actorId]
    ])
    if (idProblem) return idProblem
    const installation = await this.requireInstallation(installationId)
    if (!installation.ok) return installation
    try {
      return await this.store.updateNamespace<ControlPlaneResult<T>>(namespaceId, (draft) => {
        const authorized = this.authorize(draft, installationId, actorId, permission)
        if (!authorized.ok) return { changed: false, result: authorized }
        const now = this.clock()
        const outcome = change(draft, { now, actor: authorized.value })
        if (!outcome.ok) return { changed: false, result: outcome }
        draft.updatedAt = now
        return { changed: true, result: outcome }
      })
    } catch (error) {
      if (error instanceof ControlPlaneStoreError) {
        if (error.code === 'namespace/not-found') {
          return fail('namespace/not-found', error.message)
        }
        if (error.code === 'store/invalid-id') {
          return fail('validation/invalid', error.message)
        }
      }
      throw error
    }
  }

  private appendAudit(
    draft: ControlPlaneState,
    now: string,
    actorId: string,
    action: AuditAction,
    resourceKind: AuditResourceKind,
    resourceId: string,
    details: Record<string, string> = {}
  ): void {
    draft.audit.push({
      id: this.idFactory('aud'),
      installationId: draft.installationId,
      namespaceId: draft.namespace.id,
      at: now,
      actorId,
      action,
      resourceKind,
      resourceId,
      outcome: 'success',
      details
    })
  }

  /* ── placement pipeline ───────────────────────────────────────────────── */

  private placementCheck(
    state: ControlPlaneState,
    agent: AgentDefinition,
    revision: AgentRevision,
    mode: PlacementMode
  ): ControlPlaneFailure | null {
    if (mode === 'deploy') {
      if (revision.revision !== agent.latestRevision) {
        return fail(
          'revision/stale',
          `Revision ${revision.revision} is no longer the latest (${agent.latestRevision}); deploy the latest or use rollback.`
        )
      }
      return null
    }
    if (revision.revision >= agent.latestRevision) {
      return fail(
        'revision/not-rollbackable',
        `Rollback targets an older revision; ${revision.revision} is not older than latest ${agent.latestRevision}.`
      )
    }
    const current = agent.currentDeploymentId
      ? state.deployments.find((deployment) => deployment.id === agent.currentDeploymentId)
      : undefined
    if (current && current.revisionId === revision.id) {
      return fail(
        'deployment/current',
        `Revision ${revision.revision} is already the current deployment.`
      )
    }
    return null
  }

  private recordDeployment(
    draft: ControlPlaneState,
    now: string,
    actorId: string,
    agent: AgentDefinition,
    revision: AgentRevision,
    driver: ComputeDriverKind,
    target: string
  ): Deployment {
    for (const existing of draft.deployments) {
      if (
        existing.agentId === agent.id &&
        (existing.status === 'pending' || existing.status === 'active')
      ) {
        existing.status = 'superseded'
        existing.updatedAt = now
      }
    }
    const deployment: Deployment = {
      id: this.idFactory('dep'),
      installationId: draft.installationId,
      namespaceId: draft.namespace.id,
      agentId: agent.id,
      revisionId: revision.id,
      revision: revision.revision,
      computeDriver: driver,
      computeTarget: target,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
      createdBy: actorId
    }
    draft.deployments.push(deployment)
    agent.currentDeploymentId = deployment.id
    agent.updatedAt = now
    return deployment
  }

  /**
   * Serializes the read-plan-write-dispatch pipeline for one tenant. Without
   * it, two concurrent deployments of the same agent could each record
   * themselves as current while one was awaiting its data plane, putting two
   * `pending` deployments in the document and failing the invariant at write.
   */
  private place(
    installationId: string,
    namespaceId: string,
    actorId: string,
    permission: Permission,
    mode: PlacementMode,
    input: { agentId: string; revision: number; driver: ComputeDriverKind; target: string },
    auditAction: AuditAction
  ): Promise<ControlPlaneResult<DeployResult>> {
    const key = `${installationId}:${namespaceId}`
    const run = (): Promise<ControlPlaneResult<DeployResult>> =>
      this.placeLocked(
        installationId,
        namespaceId,
        actorId,
        permission,
        mode,
        input,
        auditAction
      )
    const previous = this.placementQueues.get(key) ?? Promise.resolve()
    const current = previous.then(run, run)
    this.placementQueues.set(
      key,
      current.then(
        () => undefined,
        () => undefined
      )
    )
    return current
  }

  private async placeLocked(
    installationId: string,
    namespaceId: string,
    actorId: string,
    permission: Permission,
    mode: PlacementMode,
    input: { agentId: string; revision: number; driver: ComputeDriverKind; target: string },
    auditAction: AuditAction
  ): Promise<ControlPlaneResult<DeployResult>> {
    const prepared = await this.readAuthorized(
      installationId,
      namespaceId,
      actorId,
      permission,
      (state) => {
        const agent = state.agents.find((candidate) => candidate.id === input.agentId)
        if (!agent) return fail('agent/not-found', `Agent "${input.agentId}" does not exist.`)
        const revision = state.revisions.find(
          (candidate) => candidate.agentId === agent.id && candidate.revision === input.revision
        )
        if (!revision) {
          return fail(
            'revision/not-found',
            `Agent "${agent.id}" has no revision ${input.revision}.`
          )
        }
        const refusal = this.placementCheck(state, agent, revision, mode)
        return refusal ? refusal : ok({ agent, revision })
      }
    )
    if (!prepared.ok) return prepared

    const driver = this.computeDrivers.get(input.driver)
    if (!driver) {
      return fail('compute/unavailable', `No ${input.driver} compute driver is registered.`)
    }
    let target: string
    try {
      target = driver.normalizeTarget(input.target)
    } catch (error) {
      if (error instanceof ComputeTargetError) {
        return fail('compute/invalid-target', error.message)
      }
      throw error
    }
    let plan: ComputeDeploymentPlan
    try {
      plan = await driver.plan({
        installationId,
        namespaceId,
        agentId: prepared.value.agent.id,
        revisionId: prepared.value.revision.id,
        revision: prepared.value.revision.revision,
        target,
        spec: prepared.value.revision.spec
      })
    } catch (error) {
      if (error instanceof ComputeDriverUnavailableError) {
        return fail('compute/unavailable', error.message)
      }
      if (error instanceof ComputeTargetError) {
        return fail('compute/invalid-target', error.message)
      }
      throw error
    }

    const recorded = await this.mutate(
      installationId,
      namespaceId,
      actorId,
      permission,
      (draft, context) => {
        const agent = draft.agents.find((candidate) => candidate.id === input.agentId)
        if (!agent) return fail('agent/not-found', `Agent "${input.agentId}" does not exist.`)
        const revision = draft.revisions.find(
          (candidate) => candidate.id === prepared.value.revision.id
        )
        if (!revision || revision.agentId !== agent.id) {
          return fail('revision/not-found', `Revision ${input.revision} no longer exists.`)
        }
        const refusal = this.placementCheck(draft, agent, revision, mode)
        if (refusal) return refusal
        const deployment = this.recordDeployment(
          draft,
          context.now,
          context.actor.id,
          agent,
          revision,
          driver.kind,
          plan.target
        )
        this.appendAudit(
          draft,
          context.now,
          context.actor.id,
          auditAction,
          'deployment',
          deployment.id,
          {
            agentId: agent.id,
            revision: String(revision.revision),
            driver: deployment.computeDriver,
            target: deployment.computeTarget
          }
        )
        return ok({ deployment: { ...deployment }, plan })
      }
    )
    if (!recorded.ok) return recorded

    const settled = await this.dispatchDeployment(recorded.value.deployment, recorded.value.plan)
    if (!settled.ok) return settled
    return ok({
      deployment: settled.value.deployment,
      plan: recorded.value.plan,
      receipt: settled.value.receipt
    })
  }

  /**
   * Hand a durably recorded deployment to the data plane, if one is attached.
   * The control plane writes the outcome; it never runs the workload itself.
   */
  private async dispatchDeployment(
    deployment: Deployment,
    _plan: ComputeDeploymentPlan
  ): Promise<ControlPlaneResult<{ deployment: Deployment; receipt: DataPlaneReceipt | null }>> {
    if (!this.dataPlane) return ok({ deployment, receipt: null })
    let receipt: DataPlaneReceipt
    try {
      receipt = await this.dataPlane.dispatch({
        deploymentId: deployment.id,
        installationId: deployment.installationId,
        namespaceId: deployment.namespaceId,
        agentId: deployment.agentId,
        revisionId: deployment.revisionId,
        revision: deployment.revision,
        driver: deployment.computeDriver,
        target: deployment.computeTarget
      })
    } catch (error) {
      receipt = {
        accepted: false,
        message: error instanceof Error ? error.message : 'the data plane refused the deployment'
      }
    }

    const settled = await this.store.updateNamespace(deployment.namespaceId, (draft) => {
      const stored = draft.deployments.find((candidate) => candidate.id === deployment.id)
      if (!stored) return { changed: false as const, result: null }
      const now = this.clock()
      stored.updatedAt = now
      draft.updatedAt = now
      if (receipt.accepted) {
        stored.status = 'active'
        this.appendAudit(
          draft,
          now,
          stored.createdBy,
          'deployment.dispatched',
          'deployment',
          stored.id,
          {
            driver: stored.computeDriver,
            target: stored.computeTarget,
            externalId: receipt.externalId ?? ''
          }
        )
      } else {
        stored.status = 'failed'
        const agent = draft.agents.find((candidate) => candidate.id === stored.agentId)
        if (agent && agent.currentDeploymentId === stored.id) agent.currentDeploymentId = null
        this.appendAudit(
          draft,
          now,
          stored.createdBy,
          'deployment.refused',
          'deployment',
          stored.id,
          { message: (receipt.message ?? 'refused').slice(0, 500) }
        )
      }
      return { changed: true as const, result: { ...stored } }
    })

    if (!settled) {
      return fail(
        'deployment/not-found',
        `Deployment "${deployment.id}" disappeared while it was being dispatched.`
      )
    }
    if (!receipt.accepted) {
      return fail(
        'dataPlane/refused',
        receipt.message ?? `The data plane refused deployment "${deployment.id}".`,
        { deploymentId: deployment.id }
      )
    }
    return ok({ deployment: settled, receipt })
  }
}
