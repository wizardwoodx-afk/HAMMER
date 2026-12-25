import type { PermissionMode } from '@shared/types'
import type { SubagentToolCategory } from './roles'

/**
 * Permission inheritance for the common sub-agent layer.
 *
 * A sub-agent is staff of the same principal, so it starts from what the
 * parent task was already allowed to do: the same permission mode, the same
 * reachable categories, and the standing approvals the user already gave that
 * task. Inheritance is one-directional: the result is always an intersection,
 * so a run can be narrower than its parent but never wider. The runner
 * grants read-only tools inside this ceiling (see resolveSubagentTools);
 * writes/shell/vault/browser control are excluded by construction.
 */

/** The parent task's already-approved reach, as the runner sees it. */
export interface ParentPermissionSnapshot {
  /** The parent task's permission mode. A request may narrow it, never widen it. */
  permissionMode: PermissionMode
  /** Categories the parent could already reach under its mode and role. */
  categories: readonly SubagentToolCategory[]
  /** Tool names the parent could already use. */
  grantedTools: readonly string[]
  /** Standing "always allow" approvals the user already gave the parent task. */
  approvedGrants?: readonly { tool: string; folder?: string }[]
  /** Folders the parent task may already reach. */
  folders?: readonly string[]
}

/** What one role asks for before inheritance narrows it. */
export interface SubagentPermissionRequest {
  categories: readonly SubagentToolCategory[]
  /** Tool names the role would use. Empty in the read-only slice. */
  tools?: readonly string[]
  /** A mode a caller asks for; it can only narrow the parent's mode. */
  permissionMode?: PermissionMode
}

/** The effective ceiling after inheritance. Every field is a subset of the parent. */
export interface SubagentPermissionGrant {
  permissionMode: PermissionMode
  categories: SubagentToolCategory[]
  grantedTools: string[]
  inheritedGrants: { tool: string; folder?: string }[]
  folders: string[]
  /** Categories the role asked for that the parent could not grant. */
  withheldCategories: SubagentToolCategory[]
}

/** The permission modes from narrowest to widest. */
const PERMISSION_MODE_RANK: Record<PermissionMode, number> = {
  plan: 0,
  manual: 1,
  auto: 2,
  skip: 3
}

/**
 * The narrower of two permission modes. A caller can ask for less access
 * (for example, a sub-agent in plan-like manual mode) but never for more than
 * the parent task already holds.
 */
export function narrowPermissionMode(
  parent: PermissionMode,
  requested?: PermissionMode
): PermissionMode {
  if (requested === undefined) return parent
  return PERMISSION_MODE_RANK[requested] < PERMISSION_MODE_RANK[parent] ? requested : parent
}

/**
 * Compute what one run may inherit. Categories, tools, standing approvals and
 * folders are all filtered through the parent's set; nothing is ever added.
 */
export function inheritPermissions(
  parent: ParentPermissionSnapshot,
  request: SubagentPermissionRequest
): SubagentPermissionGrant {
  const categories = request.categories.filter((category) => parent.categories.includes(category))
  const withheldCategories = request.categories.filter(
    (category) => !parent.categories.includes(category)
  )
  const grantedTools = (request.tools ?? []).filter((tool) => parent.grantedTools.includes(tool))
  const inheritedGrants = (parent.approvedGrants ?? [])
    .filter((grant) => grantedTools.includes(grant.tool))
    .map((grant) => (grant.folder ? { tool: grant.tool, folder: grant.folder } : { tool: grant.tool }))
  // A folder is only reachable when the workspace category survived; a run that
  // cannot touch the workspace inherits no folder at all.
  const folders = categories.includes('workspace') ? [...(parent.folders ?? [])] : []
  return {
    permissionMode: narrowPermissionMode(parent.permissionMode, request.permissionMode),
    categories,
    grantedTools,
    inheritedGrants,
    folders,
    withheldCategories
  }
}
