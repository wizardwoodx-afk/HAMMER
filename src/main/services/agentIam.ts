/**
 * Agent Identity & Access — per-agent service principals, roles, bindings,
 * and restrictions, with fail-closed authorization.
 *
 * A principal is the identity an agent (or a service, or a person) acts
 * under. Agent principals are minted per agent id and are stable: asking
 * again for the same agent returns the same principal. An agent principal
 * starts with no rights at all — there is deliberately no API by which an
 * agent inherits the rights of whoever created it; access arrives only
 * through an explicit role binding for that principal.
 *
 * authorize() fails closed: an unknown principal, a matching restriction,
 * a corrupt store, or any internal inconsistency all deny. A restriction
 * always wins over a grant. Bindings scope a role grant by namespace and,
 * optionally, by one exact resource.
 *
 * Sandbox Grants — when the sandbox stops an action, the denial is
 * recorded here; a person can then approve it into a grant scoped to that
 * namespace and kind, or dismiss it. A revoked grant stops matching
 * immediately.
 *
 * Persisted as plain JSON at `<root>/agent-iam/store.json`, written
 * atomically (see ../atomic) and loaded lazily on first use. A store file
 * that cannot be parsed is never silently overwritten: mutations refuse
 * with AgentIamError and authorization denies everything.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFileSync } from '../atomic'
import { newId, nowIso } from '../util'

export type PermissionAction =
  | 'read'
  | 'create'
  | 'update'
  | 'delete'
  | 'deploy'
  | 'operate'
  | 'administer'
  | 'manage_policy'
  | 'read_logs'

export type PrincipalKind = 'agent' | 'service' | 'human'

export interface ServicePrincipal {
  id: string
  kind: PrincipalKind
  namespaceId: string
  label?: string
  createdAt: string
}

export interface Role {
  id: string
  namespaceId?: string
  name?: string
  permissions: { action: PermissionAction; resourceKind: string }[]
}

export interface AccessBinding {
  id: string
  namespaceId?: string
  subjectId: string
  roleId: string
  resourceKind?: string
  resourceId?: string
}

export interface Restriction {
  id: string
  namespaceId?: string
  action: PermissionAction
  resourceKind: string
  resourceId?: string
}

export interface AuthorizationResult {
  allowed: boolean
  reason: string
  roleId?: string
}

export interface SandboxDenial {
  id: string
  principalId: string
  namespaceId: string
  kind: 'network' | 'filesystem' | 'process'
  detail: string
  status: 'open' | 'granted' | 'dismissed'
  createdAt: string
}

export interface SandboxGrant {
  id: string
  denialId: string
  namespaceId: string
  kind: SandboxDenial['kind']
  detail: string
  approvedBy: string
  createdAt: string
  revoked: boolean
}

export class AgentIamError extends Error {
  override readonly name: string = 'AgentIamError'
}

interface AgentIamStore {
  version: 1
  principals: ServicePrincipal[]
  agentPrincipals: Record<string, string>
  roles: Role[]
  bindings: AccessBinding[]
  restrictions: Restriction[]
  denials: SandboxDenial[]
  grants: SandboxGrant[]
}

const PERMISSION_ACTIONS: ReadonlySet<string> = new Set([
  'read',
  'create',
  'update',
  'delete',
  'deploy',
  'operate',
  'administer',
  'manage_policy',
  'read_logs'
])

const PRINCIPAL_KINDS: ReadonlySet<string> = new Set(['agent', 'service', 'human'])
const DENIAL_KINDS: ReadonlySet<string> = new Set(['network', 'filesystem', 'process'])
const DENIAL_STATUSES: ReadonlySet<string> = new Set(['open', 'granted', 'dismissed'])

function isPermissionAction(value: unknown): value is PermissionAction {
  return typeof value === 'string' && PERMISSION_ACTIONS.has(value)
}

function isPrincipalKind(value: unknown): value is PrincipalKind {
  return typeof value === 'string' && PRINCIPAL_KINDS.has(value)
}

function isDenialKind(value: unknown): value is SandboxDenial['kind'] {
  return typeof value === 'string' && DENIAL_KINDS.has(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function optionalString(value: unknown): string | undefined {
  return isNonEmptyString(value) ? value.trim() : undefined
}

function trimmedOrThrow(value: unknown, what: string): string {
  if (!isNonEmptyString(value)) {
    throw new AgentIamError(`Agent Identity & Access needs ${what}.`)
  }
  return value.trim()
}

function optionalTrimmed(value: unknown, what: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new AgentIamError(`Agent Identity & Access needs ${what} to be text when it is given.`)
  }
  const trimmed = value.trim()
  return trimmed || undefined
}

function emptyStore(): AgentIamStore {
  return {
    version: 1,
    principals: [],
    agentPrincipals: {},
    roles: [],
    bindings: [],
    restrictions: [],
    denials: [],
    grants: []
  }
}

function copyPrincipal(principal: ServicePrincipal): ServicePrincipal {
  return { ...principal }
}

function copyRole(role: Role): Role {
  return { ...role, permissions: role.permissions.map((permission) => ({ ...permission })) }
}

function copyBinding(binding: AccessBinding): AccessBinding {
  return { ...binding }
}

function copyRestriction(restriction: Restriction): Restriction {
  return { ...restriction }
}

function copyDenial(denial: SandboxDenial): SandboxDenial {
  return { ...denial }
}

function copyGrant(grant: SandboxGrant): SandboxGrant {
  return { ...grant }
}

/*
 * Parse and shape-check a store file. Malformed records are dropped (a
 * dropped grant can never authorize anything); a file whose top level is
 * not a version-1 store at all reports null, meaning corrupt.
 */
function parseStore(raw: string): AgentIamStore | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (
    !isRecord(parsed) ||
    parsed.version !== 1 ||
    !Array.isArray(parsed.principals) ||
    !Array.isArray(parsed.roles) ||
    !Array.isArray(parsed.bindings) ||
    !Array.isArray(parsed.restrictions) ||
    !Array.isArray(parsed.denials) ||
    !Array.isArray(parsed.grants)
  ) {
    return null
  }

  const principals: ServicePrincipal[] = []
  for (const entry of parsed.principals as unknown[]) {
    if (
      !isRecord(entry) ||
      !isNonEmptyString(entry.id) ||
      !isPrincipalKind(entry.kind) ||
      !isNonEmptyString(entry.namespaceId) ||
      !isNonEmptyString(entry.createdAt)
    ) {
      continue
    }
    const label = optionalString(entry.label)
    principals.push({
      id: entry.id,
      kind: entry.kind,
      namespaceId: entry.namespaceId.trim(),
      ...(label ? { label } : {}),
      createdAt: entry.createdAt
    })
  }

  const agentPrincipals: Record<string, string> = {}
  if (isRecord(parsed.agentPrincipals)) {
    for (const [agentId, principalId] of Object.entries(parsed.agentPrincipals)) {
      if (isNonEmptyString(agentId) && isNonEmptyString(principalId)) {
        agentPrincipals[agentId] = principalId
      }
    }
  }

  const roles: Role[] = []
  for (const entry of parsed.roles as unknown[]) {
    if (!isRecord(entry) || !isNonEmptyString(entry.id) || !Array.isArray(entry.permissions)) {
      continue
    }
    const permissions: Role['permissions'] = []
    for (const permission of entry.permissions as unknown[]) {
      if (
        isRecord(permission) &&
        isPermissionAction(permission.action) &&
        isNonEmptyString(permission.resourceKind)
      ) {
        permissions.push({ action: permission.action, resourceKind: permission.resourceKind })
      }
    }
    if (!permissions.length) continue
    const name = optionalString(entry.name)
    const namespaceId = optionalString(entry.namespaceId)
    roles.push({
      id: entry.id,
      ...(namespaceId ? { namespaceId } : {}),
      ...(name ? { name } : {}),
      permissions
    })
  }

  const bindings: AccessBinding[] = []
  for (const entry of parsed.bindings as unknown[]) {
    if (
      !isRecord(entry) ||
      !isNonEmptyString(entry.id) ||
      !isNonEmptyString(entry.subjectId) ||
      !isNonEmptyString(entry.roleId)
    ) {
      continue
    }
    const namespaceId = optionalString(entry.namespaceId)
    const resourceKind = optionalString(entry.resourceKind)
    const resourceId = optionalString(entry.resourceId)
    bindings.push({
      id: entry.id,
      ...(namespaceId ? { namespaceId } : {}),
      subjectId: entry.subjectId,
      roleId: entry.roleId,
      ...(resourceKind ? { resourceKind } : {}),
      ...(resourceId ? { resourceId } : {})
    })
  }

  const restrictions: Restriction[] = []
  for (const entry of parsed.restrictions as unknown[]) {
    if (
      !isRecord(entry) ||
      !isNonEmptyString(entry.id) ||
      !isPermissionAction(entry.action) ||
      !isNonEmptyString(entry.resourceKind)
    ) {
      continue
    }
    const namespaceId = optionalString(entry.namespaceId)
    const resourceId = optionalString(entry.resourceId)
    restrictions.push({
      id: entry.id,
      ...(namespaceId ? { namespaceId } : {}),
      action: entry.action,
      resourceKind: entry.resourceKind,
      ...(resourceId ? { resourceId } : {})
    })
  }

  const denials: SandboxDenial[] = []
  for (const entry of parsed.denials as unknown[]) {
    if (
      !isRecord(entry) ||
      !isNonEmptyString(entry.id) ||
      !isNonEmptyString(entry.principalId) ||
      !isNonEmptyString(entry.namespaceId) ||
      !isDenialKind(entry.kind) ||
      typeof entry.detail !== 'string' ||
      typeof entry.status !== 'string' ||
      !DENIAL_STATUSES.has(entry.status) ||
      !isNonEmptyString(entry.createdAt)
    ) {
      continue
    }
    denials.push({
      id: entry.id,
      principalId: entry.principalId,
      namespaceId: entry.namespaceId.trim(),
      kind: entry.kind,
      detail: entry.detail,
      status: entry.status as SandboxDenial['status'],
      createdAt: entry.createdAt
    })
  }

  const grants: SandboxGrant[] = []
  for (const entry of parsed.grants as unknown[]) {
    if (
      !isRecord(entry) ||
      !isNonEmptyString(entry.id) ||
      !isNonEmptyString(entry.denialId) ||
      !isNonEmptyString(entry.namespaceId) ||
      !isDenialKind(entry.kind) ||
      typeof entry.detail !== 'string' ||
      !isNonEmptyString(entry.approvedBy) ||
      !isNonEmptyString(entry.createdAt) ||
      typeof entry.revoked !== 'boolean'
    ) {
      continue
    }
    grants.push({
      id: entry.id,
      denialId: entry.denialId,
      namespaceId: entry.namespaceId.trim(),
      kind: entry.kind,
      detail: entry.detail,
      approvedBy: entry.approvedBy,
      createdAt: entry.createdAt,
      revoked: entry.revoked
    })
  }

  return { version: 1, principals, agentPrincipals, roles, bindings, restrictions, denials, grants }
}

export class AgentIam {
  private readonly rootDirOverride?: string
  private loaded = false
  private corrupt = false
  private store: AgentIamStore = emptyStore()

  /**
   * @param opts.rootDir Data root for tests (the analogue of
   *   `getPaths().root`); the store lives at
   *   `<root>/agent-iam/store.json`. Omit in production to resolve through
   *   getPaths() lazily.
   */
  constructor(opts?: { rootDir?: string }) {
    this.rootDirOverride = opts?.rootDir?.trim() ? opts.rootDir.trim() : undefined
  }

  private storePath(): string {
    const root = this.rootDirOverride ?? getPaths().root
    return join(root, 'agent-iam', 'store.json')
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true
    let raw: string
    try {
      const file = this.storePath()
      if (!existsSync(file)) return
      raw = readFileSync(file, 'utf8')
    } catch {
      this.corrupt = true
      return
    }
    const parsed = parseStore(raw)
    if (parsed === null) {
      this.corrupt = true
      return
    }
    this.store = parsed
  }

  private assertWritable(): void {
    this.ensureLoaded()
    if (this.corrupt) {
      throw new AgentIamError(
        'Agent Identity & Access cannot be opened: the store file is corrupt or unreadable. ' +
          'It was left unchanged — nothing was deleted or overwritten.'
      )
    }
  }

  /**
   * Persist first, swap the cache only on success, so a failed write never
   * leaves memory claiming a change that disk does not hold.
   */
  private commit(next: AgentIamStore): void {
    atomicWriteFileSync(this.storePath(), JSON.stringify(next, null, 2))
    this.store = next
  }

  /**
   * The principal for one agent, minted on first ask and stable forever
   * after (per agent id). A fresh agent principal has no bindings and so
   * no rights: it never inherits anything from its creator.
   */
  ensureAgentPrincipal(agentId: string, namespaceId: string, label?: string): ServicePrincipal {
    const agent = trimmedOrThrow(agentId, 'an agent id for the agent principal')
    const namespace = trimmedOrThrow(namespaceId, 'a namespace id for the agent principal')
    this.ensureLoaded()
    if (this.corrupt) this.assertWritable()
    if (Object.prototype.hasOwnProperty.call(this.store.agentPrincipals, agent)) {
      const existing = this.store.principals.find(
        (principal) => principal.id === this.store.agentPrincipals[agent]
      )
      if (existing) return copyPrincipal(existing)
      // Stale mapping to a missing principal: fall through and re-mint.
    }
    const trimmedLabel = optionalTrimmed(label, 'a label')
    const principal: ServicePrincipal = {
      id: newId('principal'),
      kind: 'agent',
      namespaceId: namespace,
      ...(trimmedLabel ? { label: trimmedLabel } : {}),
      createdAt: nowIso()
    }
    this.commit({
      ...this.store,
      principals: [...this.store.principals, principal],
      agentPrincipals: { ...this.store.agentPrincipals, [agent]: principal.id }
    })
    return copyPrincipal(principal)
  }

  /** Mint a fresh service or human principal. Agents use ensureAgentPrincipal. */
  ensurePrincipal(input: {
    kind: Exclude<PrincipalKind, 'agent'>
    namespaceId: string
    label?: string
  }): ServicePrincipal {
    if (!input || (input.kind !== 'service' && input.kind !== 'human')) {
      throw new AgentIamError(
        'Agent Identity & Access: a principal created this way must be a service or a human principal; agents are minted per agent id.'
      )
    }
    const namespace = trimmedOrThrow(input.namespaceId, 'a namespace id for the principal')
    const label = optionalTrimmed(input.label, 'a label')
    this.assertWritable()
    const principal: ServicePrincipal = {
      id: newId('principal'),
      kind: input.kind,
      namespaceId: namespace,
      ...(label ? { label } : {}),
      createdAt: nowIso()
    }
    this.commit({ ...this.store, principals: [...this.store.principals, principal] })
    return copyPrincipal(principal)
  }

  createRole(input: {
    name?: string
    namespaceId?: string
    permissions: { action: PermissionAction; resourceKind: string }[]
  }): Role {
    if (!input || !Array.isArray(input.permissions) || !input.permissions.length) {
      throw new AgentIamError(
        'Agent Identity & Access: a role needs at least one permission.'
      )
    }
    const deduped = new Map<string, Role['permissions'][number]>()
    for (const permission of input.permissions) {
      const action = permission?.action
      if (!isPermissionAction(action)) {
        throw new AgentIamError(
          `Agent Identity & Access: unknown permission action "${String(action ?? '')}".`
        )
      }
      const resourceKind = trimmedOrThrow(
        permission?.resourceKind,
        'a resource kind for each role permission'
      )
      deduped.set(`${action}\u0000${resourceKind}`, { action, resourceKind })
    }
    const name = optionalTrimmed(input.name, 'a role name')
    const namespaceId = optionalTrimmed(input.namespaceId, 'a namespace id')
    this.assertWritable()
    const role: Role = {
      id: newId('role'),
      ...(namespaceId ? { namespaceId } : {}),
      ...(name ? { name } : {}),
      permissions: [...deduped.values()]
    }
    this.commit({ ...this.store, roles: [...this.store.roles, role] })
    return copyRole(role)
  }

  bind(input: {
    subjectId: string
    roleId: string
    namespaceId?: string
    resourceKind?: string
    resourceId?: string
  }): AccessBinding {
    const subjectId = trimmedOrThrow(input?.subjectId, 'a subject id for the binding')
    const roleId = trimmedOrThrow(input?.roleId, 'a role id for the binding')
    const namespaceId = optionalTrimmed(input?.namespaceId, 'a namespace id')
    const resourceKind = optionalTrimmed(input?.resourceKind, 'a resource kind')
    const resourceId = optionalTrimmed(input?.resourceId, 'a resource id')
    if (Boolean(resourceKind) !== Boolean(resourceId)) {
      throw new AgentIamError(
        'Agent Identity & Access: a binding scopes to one exact resource or to a whole kind — give both a resource kind and a resource id, or neither.'
      )
    }
    this.assertWritable()
    if (!this.store.principals.some((principal) => principal.id === subjectId)) {
      throw new AgentIamError(
        `Agent Identity & Access: no principal with id "${subjectId}" exists to bind.`
      )
    }
    if (!this.store.roles.some((role) => role.id === roleId)) {
      throw new AgentIamError(`Agent Identity & Access: no role with id "${roleId}" exists to bind.`)
    }
    const binding: AccessBinding = {
      id: newId('binding'),
      ...(namespaceId ? { namespaceId } : {}),
      subjectId,
      roleId,
      ...(resourceKind ? { resourceKind } : {}),
      ...(resourceId ? { resourceId } : {})
    }
    this.commit({ ...this.store, bindings: [...this.store.bindings, binding] })
    return copyBinding(binding)
  }

  revokeBinding(id: string): boolean {
    const bindingId = typeof id === 'string' ? id.trim() : ''
    if (!bindingId) return false
    this.ensureLoaded()
    if (!this.store.bindings.some((binding) => binding.id === bindingId)) return false
    this.assertWritable()
    this.commit({
      ...this.store,
      bindings: this.store.bindings.filter((binding) => binding.id !== bindingId)
    })
    return true
  }

  restrict(input: {
    action: PermissionAction
    resourceKind: string
    namespaceId?: string
    resourceId?: string
  }): Restriction {
    if (!isPermissionAction(input?.action)) {
      throw new AgentIamError(
        `Agent Identity & Access: unknown restriction action "${String(input?.action ?? '')}".`
      )
    }
    const resourceKind = trimmedOrThrow(input.resourceKind, 'a resource kind for the restriction')
    const namespaceId = optionalTrimmed(input.namespaceId, 'a namespace id')
    const resourceId = optionalTrimmed(input.resourceId, 'a resource id')
    this.assertWritable()
    const restriction: Restriction = {
      id: newId('restriction'),
      ...(namespaceId ? { namespaceId } : {}),
      action: input.action,
      resourceKind,
      ...(resourceId ? { resourceId } : {})
    }
    this.commit({ ...this.store, restrictions: [...this.store.restrictions, restriction] })
    return copyRestriction(restriction)
  }

  /**
   * Fail-closed authorization. Unknown principal → deny; a matching
   * restriction (installation-wide or in this namespace, kind-wide or for
   * this exact resource) → deny; otherwise any binding for the principal
   * whose role grants this action on this kind and whose scope matches →
   * allow. Anything malformed or inconsistent denies rather than throwing.
   */
  authorize(input: {
    principalId: string
    action: PermissionAction
    resourceKind: string
    resourceId?: string
    namespaceId: string
  }): AuthorizationResult {
    try {
      this.ensureLoaded()
      if (this.corrupt) return { allowed: false, reason: 'no_grant' }
      const principalId = typeof input?.principalId === 'string' ? input.principalId.trim() : ''
      const action = input?.action
      const resourceKind =
        typeof input?.resourceKind === 'string' ? input.resourceKind.trim() : ''
      const namespaceId =
        typeof input?.namespaceId === 'string' ? input.namespaceId.trim() : ''
      const resourceId =
        typeof input?.resourceId === 'string' && input.resourceId.trim()
          ? input.resourceId.trim()
          : undefined
      if (!principalId || !resourceKind || !namespaceId || !isPermissionAction(action)) {
        return { allowed: false, reason: 'no_grant' }
      }
      const principal = this.store.principals.find((entry) => entry.id === principalId)
      if (!principal || !isPrincipalKind(principal.kind) || !principal.namespaceId) {
        return { allowed: false, reason: 'unknown_principal' }
      }
      for (const restriction of this.store.restrictions) {
        if (!isPermissionAction(restriction.action) || !restriction.resourceKind) continue
        if (restriction.action !== action || restriction.resourceKind !== resourceKind) continue
        if (restriction.namespaceId !== undefined && restriction.namespaceId !== namespaceId) {
          continue
        }
        if (restriction.resourceId !== undefined && restriction.resourceId !== resourceId) continue
        return { allowed: false, reason: 'restriction' }
      }
      for (const binding of this.store.bindings) {
        if (binding.subjectId !== principalId) continue
        if (binding.namespaceId !== undefined && binding.namespaceId !== namespaceId) continue
        if (binding.resourceKind !== undefined && binding.resourceKind !== resourceKind) continue
        if (binding.resourceId !== undefined && binding.resourceId !== resourceId) continue
        const role = this.store.roles.find((entry) => entry.id === binding.roleId)
        if (!role) continue
        const granted = role.permissions.some(
          (permission) =>
            isPermissionAction(permission.action) &&
            permission.action === action &&
            permission.resourceKind === resourceKind
        )
        if (granted) return { allowed: true, reason: 'allowed', roleId: role.id }
      }
      return { allowed: false, reason: 'no_grant' }
    } catch {
      return { allowed: false, reason: 'no_grant' }
    }
  }

  /**
   * True iff at least one binding exists for this principal (in any
   * namespace, for any resource). Enforcement is opt-in on this basis: a
   * principal with no bindings has no policy and dispatch should not
   * bother authorizing it. Restrictions do not count — they are
   * namespace/kind-scoped, not subject-bound, so they alone never make a
   * principal opted in. Fail-closed like authorize(): an unknown or
   * malformed principal, a corrupt store, or any internal oddity yields
   * false rather than throwing.
   */
  hasAnyPolicy(principalId: string): boolean {
    try {
      this.ensureLoaded()
      if (this.corrupt) return false
      const id = typeof principalId === 'string' ? principalId.trim() : ''
      if (!id) return false
      const principal = this.store.principals.find((entry) => entry.id === id)
      if (!principal || !isPrincipalKind(principal.kind) || !principal.namespaceId) {
        return false
      }
      return this.store.bindings.some((binding) => binding.subjectId === id)
    } catch {
      return false
    }
  }

  /**
   * Tool-dispatch authorization: delegates to authorize() with
   * resourceKind 'tool' and the tool name as the exact resource id, so a
   * tool grant can be scoped to one tool (or to the whole tool kind).
   *
   * Permission mapping convention for call sites: pass 'read' for
   * read-only tool invocations, 'update' for writes, and 'operate' for
   * execute/network-capable tools. Other actions pass through unchanged.
   * Fails closed like authorize(): a blank tool name denies instead of
   * falling back to a kind-wide match, and nothing here throws.
   */
  authorizeToolUsage(input: {
    principalId: string
    namespaceId: string
    toolName: string
    permission: PermissionAction
  }): AuthorizationResult {
    try {
      const toolName = typeof input?.toolName === 'string' ? input.toolName.trim() : ''
      if (!toolName) return { allowed: false, reason: 'no_grant' }
      return this.authorize({
        principalId: input.principalId,
        action: input.permission,
        resourceKind: 'tool',
        resourceId: toolName,
        namespaceId: input.namespaceId
      })
    } catch {
      return { allowed: false, reason: 'no_grant' }
    }
  }

  /**
   * This principal's bindings (copies safe for callers to mutate) and the
   * distinct role ids they reference, in binding order, for diagnostics
   * and UI. An unknown or malformed principal yields empty arrays rather
   * than throwing; a corrupt store yields empty arrays too, mirroring
   * authorize()'s deny-on-corrupt behavior.
   */
  policiesForPrincipal(principalId: string): { bindings: AccessBinding[]; roleIds: string[] } {
    try {
      this.ensureLoaded()
      if (this.corrupt) return { bindings: [], roleIds: [] }
      const id = typeof principalId === 'string' ? principalId.trim() : ''
      if (!id) return { bindings: [], roleIds: [] }
      const principal = this.store.principals.find((entry) => entry.id === id)
      if (!principal || !isPrincipalKind(principal.kind) || !principal.namespaceId) {
        return { bindings: [], roleIds: [] }
      }
      const bindings = this.store.bindings
        .filter((binding) => binding.subjectId === id)
        .map(copyBinding)
      const roleIds: string[] = []
      for (const binding of bindings) {
        if (binding.roleId && !roleIds.includes(binding.roleId)) {
          roleIds.push(binding.roleId)
        }
      }
      return { bindings, roleIds }
    } catch {
      return { bindings: [], roleIds: [] }
    }
  }

  recordDenial(input: {
    principalId: string
    namespaceId: string
    kind: SandboxDenial['kind']
    detail: string
  }): SandboxDenial {
    const principalId = trimmedOrThrow(input?.principalId, 'a principal id for the sandbox denial')
    const namespaceId = trimmedOrThrow(input?.namespaceId, 'a namespace id for the sandbox denial')
    if (!isDenialKind(input?.kind)) {
      throw new AgentIamError(
        `Sandbox Grants: unknown denial kind "${String(input?.kind ?? '')}". Use network, filesystem, or process.`
      )
    }
    if (!isNonEmptyString(input?.detail)) {
      throw new AgentIamError('Sandbox Grants: a denial needs a detail describing what was refused.')
    }
    this.assertWritable()
    const denial: SandboxDenial = {
      id: newId('denial'),
      principalId,
      namespaceId,
      kind: input.kind,
      detail: input.detail,
      status: 'open',
      createdAt: nowIso()
    }
    this.commit({ ...this.store, denials: [...this.store.denials, denial] })
    return copyDenial(denial)
  }

  listDenials(namespaceId?: string): SandboxDenial[] {
    this.ensureLoaded()
    if (this.corrupt) return []
    const denials =
      namespaceId === undefined
        ? this.store.denials
        : this.store.denials.filter((denial) => denial.namespaceId === namespaceId.trim())
    return denials.map(copyDenial)
  }

  grantFromDenial(denialId: string, approverId: string): SandboxGrant {
    const id = trimmedOrThrow(denialId, 'a denial id for the sandbox grant')
    const approver = trimmedOrThrow(approverId, 'the id of whoever approves the sandbox grant')
    this.assertWritable()
    const denial = this.store.denials.find((entry) => entry.id === id)
    if (!denial) {
      throw new AgentIamError(`Sandbox Grants: no denial with id "${id}" exists.`)
    }
    if (denial.status !== 'open') {
      throw new AgentIamError(
        `Sandbox Grants: denial "${id}" is ${denial.status}, not open, so it cannot be granted.`
      )
    }
    const grant: SandboxGrant = {
      id: newId('grant'),
      denialId: denial.id,
      namespaceId: denial.namespaceId,
      kind: denial.kind,
      detail: denial.detail,
      approvedBy: approver,
      createdAt: nowIso(),
      revoked: false
    }
    this.commit({
      ...this.store,
      denials: this.store.denials.map((entry) =>
        entry.id === denial.id ? { ...entry, status: 'granted' as const } : entry
      ),
      grants: [...this.store.grants, grant]
    })
    return copyGrant(grant)
  }

  dismissDenial(denialId: string): SandboxDenial {
    const id = trimmedOrThrow(denialId, 'a denial id to dismiss')
    this.assertWritable()
    const denial = this.store.denials.find((entry) => entry.id === id)
    if (!denial) {
      throw new AgentIamError(`Sandbox Grants: no denial with id "${id}" exists.`)
    }
    if (denial.status === 'granted') {
      throw new AgentIamError(
        `Sandbox Grants: denial "${id}" was already granted, so it cannot be dismissed.`
      )
    }
    if (denial.status === 'dismissed') return copyDenial(denial)
    const dismissed: SandboxDenial = { ...denial, status: 'dismissed' }
    this.commit({
      ...this.store,
      denials: this.store.denials.map((entry) => (entry.id === id ? dismissed : entry))
    })
    return copyDenial(dismissed)
  }

  revokeGrant(grantId: string): boolean {
    const id = typeof grantId === 'string' ? grantId.trim() : ''
    if (!id) return false
    this.ensureLoaded()
    const grant = this.store.grants.find((entry) => entry.id === id)
    if (!grant || grant.revoked) return false
    this.assertWritable()
    this.commit({
      ...this.store,
      grants: this.store.grants.map((entry) =>
        entry.id === id ? { ...entry, revoked: true } : entry
      )
    })
    return true
  }

  listGrants(namespaceId?: string): SandboxGrant[] {
    this.ensureLoaded()
    if (this.corrupt) return []
    const grants =
      namespaceId === undefined
        ? this.store.grants
        : this.store.grants.filter((grant) => grant.namespaceId === namespaceId.trim())
    return grants.map(copyGrant)
  }

  /** True when a live (non-revoked) grant in this namespace covers a detail containing the text. */
  hasSandboxGrant(
    namespaceId: string,
    kind: SandboxDenial['kind'],
    detailIncludes: string
  ): boolean {
    try {
      this.ensureLoaded()
      if (this.corrupt) return false
      const namespace = typeof namespaceId === 'string' ? namespaceId.trim() : ''
      if (!namespace || !isDenialKind(kind) || typeof detailIncludes !== 'string') return false
      return this.store.grants.some(
        (grant) =>
          !grant.revoked &&
          grant.namespaceId === namespace &&
          grant.kind === kind &&
          grant.detail.includes(detailIncludes)
      )
    } catch {
      return false
    }
  }
}
