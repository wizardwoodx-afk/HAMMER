/**
 * SelfImpulse Enterprise IPC Contract: Single Zod-typed bridge between Main and Renderer.
 * Everything crossing the contextBridge MUST be declared and validated here.
 */

import { z } from 'zod'
import { ActionRequestSchema } from './contracts'

export const SELFIMPULSE_ENTERPRISE_IPC = {
  // Mission & Multi-Agent Mesh
  missionStart: 'selfimpulse:enterprise:mission:start',
  missionStatus: 'selfimpulse:enterprise:mission:status',
  missionCancel: 'selfimpulse:enterprise:mission:cancel',
  missionPlan: 'selfimpulse:enterprise:mission:plan',

  // Governance & Policy Engine
  policyEvaluate: 'selfimpulse:enterprise:policy:evaluate',
  policyList: 'selfimpulse:enterprise:policy:list',
  policyPublish: 'selfimpulse:enterprise:policy:publish',
  policySimulate: 'selfimpulse:enterprise:policy:simulate',

  // Risk-Tiered Approvals
  approvalListPending: 'selfimpulse:enterprise:approval:list_pending',
  approvalResolve: 'selfimpulse:enterprise:approval:resolve',

  // Audit Ledger & Integrity
  auditQuery: 'selfimpulse:enterprise:audit:query',
  auditVerifyChain: 'selfimpulse:enterprise:audit:verify_chain',
  auditExportSiem: 'selfimpulse:enterprise:audit:export_siem',

  // Kill Switch
  killSwitchState: 'selfimpulse:enterprise:kill_switch:state',
  killSwitchEngage: 'selfimpulse:enterprise:kill_switch:engage',
  killSwitchRelease: 'selfimpulse:enterprise:kill_switch:release',

  // Blackboard
  blackboardRead: 'selfimpulse:enterprise:blackboard:read',
  blackboardList: 'selfimpulse:enterprise:blackboard:list',

  // Budgets & Quotas
  budgetStatus: 'selfimpulse:enterprise:budget:status'
} as const

export const SelfImpulseApprovalResolveInputSchema = z.object({
  actionRequestId: z.string().uuid(),
  approved: z.boolean(),
  approverRole: z.string(),
  reason: z.string().optional(),
  stepUpMfaToken: z.string().optional()
})
export type SelfImpulseApprovalResolveInput = z.infer<typeof SelfImpulseApprovalResolveInputSchema>

export const SelfImpulsePolicySimulateInputSchema = z.object({
  proposedPolicyCedar: z.string().min(1),
  sampleActionRequests: z.array(ActionRequestSchema).optional()
})
export type SelfImpulsePolicySimulateInput = z.infer<typeof SelfImpulsePolicySimulateInputSchema>

export const SelfImpulseKillSwitchInputSchema = z.object({
  target: z.enum(['global', 'agent_profile', 'tool', 'run']),
  targetId: z.string().optional(),
  reason: z.string().min(1)
})
export type SelfImpulseKillSwitchInput = z.infer<typeof SelfImpulseKillSwitchInputSchema>
