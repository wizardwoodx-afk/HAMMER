/**
 * Unified Governance Policy Seam.
 *
 * Nomos is the single authoritative policy engine for SelfImpulse.
 * This module re-exports the role-based policy evaluation implemented in Nomos
 * (src/main/nomos/policy.ts) to preserve existing imports while keeping a single
 * policy plane.
 */
import {
  authorizeToolWithNomos,
  permittedToolsWithNomos,
  resolveTaskRole as nomosResolveTaskRole,
  type PolicyDecision,
  type PolicyTool
} from '../../nomos/policy'
import type { GovernanceSettings, AgentRole } from '@shared/governance'

export type { PolicyTool, PolicyDecision }

export function resolveTaskRole(
  assigned: AgentRole | undefined,
  settings: GovernanceSettings
): AgentRole {
  return nomosResolveTaskRole(assigned, settings)
}

export const authorizeTool = authorizeToolWithNomos
export const permittedTools = permittedToolsWithNomos
