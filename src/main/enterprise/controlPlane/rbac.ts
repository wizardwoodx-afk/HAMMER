/**
 * Role-based access control for one namespace.
 *
 * Four roles, ordered. Effective authority is the union of every role bound to
 * a principal, and the rank order is what stops a bind from widening:
 * `bindRole` refuses to grant a role above the actor's own highest role. The
 * permission table is the single place a capability is named, so a new
 * operation cannot invent authority by checking a string of its own.
 */
import type { Permission, Role, RoleBinding } from './schemas'

export const ROLE_RANK: Record<Role, number> = {
  viewer: 1,
  operator: 2,
  admin: 3,
  owner: 4
}

const VIEWER_PERMISSIONS = [
  'namespace.read',
  'agent.read',
  'revision.read',
  'deployment.read',
  'principal.read',
  'role.read',
  'audit.read'
] as const satisfies readonly Permission[]

const OPERATOR_PERMISSIONS = [
  ...VIEWER_PERMISSIONS,
  'agent.deploy',
  'revision.rollback'
] as const satisfies readonly Permission[]

const ADMIN_PERMISSIONS = [
  ...OPERATOR_PERMISSIONS,
  'agent.write',
  'principal.manage'
] as const satisfies readonly Permission[]

const OWNER_PERMISSIONS = [
  ...ADMIN_PERMISSIONS,
  'namespace.manage',
  'role.manage'
] as const satisfies readonly Permission[]

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  viewer: VIEWER_PERMISSIONS,
  operator: OPERATOR_PERMISSIONS,
  admin: ADMIN_PERMISSIONS,
  owner: OWNER_PERMISSIONS
}

export interface EffectiveAuthority {
  roles: Role[]
  permissions: Set<Permission>
  highestRole: Role | null
}

/** The union of every role bound to one principal in one namespace. */
export function authorityFor(
  bindings: readonly RoleBinding[],
  principalId: string
): EffectiveAuthority {
  const roles = [...new Set(bindings.filter((binding) => binding.principalId === principalId).map((binding) => binding.role))].sort(
    (a, b) => ROLE_RANK[a] - ROLE_RANK[b]
  )
  const permissions = new Set<Permission>()
  for (const role of roles) for (const permission of ROLE_PERMISSIONS[role]) permissions.add(permission)
  const highestRole = roles.length > 0 ? roles[roles.length - 1] : null
  return { roles, permissions, highestRole }
}

export function hasPermission(
  bindings: readonly RoleBinding[],
  principalId: string,
  permission: Permission
): boolean {
  return authorityFor(bindings, principalId).permissions.has(permission)
}

/** Whether `actorRole` is allowed to grant `role` (never upward). */
export function canGrantRole(actorRoles: readonly Role[], role: Role): boolean {
  if (actorRoles.length === 0) return false
  const highest = Math.max(...actorRoles.map((candidate) => ROLE_RANK[candidate]))
  return ROLE_RANK[role] <= highest
}
