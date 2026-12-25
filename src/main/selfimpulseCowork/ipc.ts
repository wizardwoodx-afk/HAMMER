/**
 * SelfImpulse Enterprise Desktop IPC Handlers: Secure ContextBridge Endpoints.
 * Enforces Zod validation, trusted frame origin assertions, and strict error sanitization.
 */

import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import {
  SELFIMPULSE_ENTERPRISE_IPC,
  SelfImpulseApprovalResolveInputSchema,
  SelfImpulseKillSwitchInputSchema,
  SelfImpulsePolicySimulateInputSchema
} from '../../shared/selfimpulseCowork/ipc'
import { assertTrustedMainFrame } from '../ipcTrust'
import { SelfImpulseToolGateway } from './tools/gateway'
import { SelfImpulseOrchestrator } from './mesh/orchestrator'
import { SelfImpulsePolicyEngine } from './policy/cedar'
import { z } from 'zod'

export interface SelfImpulseEnterpriseInstances {
  orchestrator: SelfImpulseOrchestrator
  gateway: SelfImpulseToolGateway
  policyEngine: SelfImpulsePolicyEngine
}

let enterpriseInstances: SelfImpulseEnterpriseInstances | null = null

export function getSelfImpulseEnterpriseSubsystem(): SelfImpulseEnterpriseInstances {
  if (!enterpriseInstances) {
    const policyEngine = new SelfImpulsePolicyEngine()
    const gateway = new SelfImpulseToolGateway({ policyEngine })
    const orchestrator = new SelfImpulseOrchestrator({ gateway })
    enterpriseInstances = { orchestrator, gateway, policyEngine }
  }
  return enterpriseInstances
}

export function registerSelfImpulseCoworkIpc(): void {
  const { orchestrator, gateway, policyEngine } = getSelfImpulseEnterpriseSubsystem()

  // 1. Mission Management
  ipcMain.handle(SELFIMPULSE_ENTERPRISE_IPC.missionStart, (event: IpcMainInvokeEvent, input: unknown) => {
    assertTrustedMainFrame(event)
    const schema = z.object({
      objective: z.string().min(1),
      dataClassification: z.enum(['public', 'internal', 'confidential', 'restricted']).default('internal'),
      maxTokens: z.number().int().positive().optional(),
      maxUsd: z.number().positive().optional()
    })
    const validated = schema.parse(input)
    return orchestrator.createMission(validated)
  })

  ipcMain.handle(SELFIMPULSE_ENTERPRISE_IPC.missionPlan, (event: IpcMainInvokeEvent, missionId: unknown) => {
    assertTrustedMainFrame(event)
    if (typeof missionId !== 'string') throw new Error('missionId must be a string')
    return orchestrator.getPlan(missionId) || null
  })

  ipcMain.handle(SELFIMPULSE_ENTERPRISE_IPC.missionCancel, (event: IpcMainInvokeEvent, missionId: unknown) => {
    assertTrustedMainFrame(event)
    if (typeof missionId !== 'string') throw new Error('missionId must be a string')
    return orchestrator.getDelegation().cascadeKill(missionId, 'Cancelled by user from Mission Control')
  })

  // 2. Governance & Policy Engine
  ipcMain.handle(SELFIMPULSE_ENTERPRISE_IPC.policyList, (event: IpcMainInvokeEvent) => {
    assertTrustedMainFrame(event)
    return policyEngine.getRules()
  })

  ipcMain.handle(SELFIMPULSE_ENTERPRISE_IPC.policySimulate, async (event: IpcMainInvokeEvent, input: unknown) => {
    assertTrustedMainFrame(event)
    const validated = SelfImpulsePolicySimulateInputSchema.parse(input)
    return policyEngine.simulate(
      validated.proposedPolicyCedar,
      validated.sampleActionRequests || [],
      {
        principalId: 'simulated_user',
        roles: ['operator'],
        runId: 'simulation_run',
        agentRole: 'orchestrator',
        clearance: 'internal',
        delegationDepth: 0
      }
    )
  })

  // 3. Risk-Tiered Approvals
  ipcMain.handle(SELFIMPULSE_ENTERPRISE_IPC.approvalListPending, (event: IpcMainInvokeEvent) => {
    assertTrustedMainFrame(event)
    return gateway.getApprovalQueue().getPending()
  })

  ipcMain.handle(SELFIMPULSE_ENTERPRISE_IPC.approvalResolve, (event: IpcMainInvokeEvent, input: unknown) => {
    assertTrustedMainFrame(event)
    const validated = SelfImpulseApprovalResolveInputSchema.parse(input)
    return gateway.getApprovalQueue().resolve(validated.actionRequestId, {
      approved: validated.approved,
      approverRole: validated.approverRole,
      reason: validated.reason,
      stepUpMfaToken: validated.stepUpMfaToken
    })
  })

  // 4. Audit Ledger & Cryptographic Integrity
  ipcMain.handle(SELFIMPULSE_ENTERPRISE_IPC.auditQuery, (event: IpcMainInvokeEvent, filter: unknown) => {
    assertTrustedMainFrame(event)
    const filterSchema = z.object({
      runId: z.string().optional(),
      type: z.string().optional(),
      limit: z.number().int().positive().optional()
    }).optional()
    const validated = filterSchema.parse(filter)
    return gateway.getLedger().query(validated)
  })

  ipcMain.handle(SELFIMPULSE_ENTERPRISE_IPC.auditVerifyChain, (event: IpcMainInvokeEvent) => {
    assertTrustedMainFrame(event)
    return gateway.getLedger().verifyChain()
  })

  ipcMain.handle(SELFIMPULSE_ENTERPRISE_IPC.auditExportSiem, (event: IpcMainInvokeEvent) => {
    assertTrustedMainFrame(event)
    return gateway.getLedger().exportSiemJsonl()
  })

  // 5. Emergency Kill Switch
  ipcMain.handle(SELFIMPULSE_ENTERPRISE_IPC.killSwitchState, (event: IpcMainInvokeEvent) => {
    assertTrustedMainFrame(event)
    return gateway.getKillSwitch().getActiveLocks()
  })

  ipcMain.handle(SELFIMPULSE_ENTERPRISE_IPC.killSwitchEngage, (event: IpcMainInvokeEvent, input: unknown) => {
    assertTrustedMainFrame(event)
    const validated = SelfImpulseKillSwitchInputSchema.parse(input)
    return gateway.getKillSwitch().engage({
      scope: validated.target,
      targetId: validated.targetId,
      reason: validated.reason,
      engagedBy: 'operator'
    })
  })

  ipcMain.handle(SELFIMPULSE_ENTERPRISE_IPC.killSwitchRelease, (event: IpcMainInvokeEvent, input: unknown) => {
    assertTrustedMainFrame(event)
    const schema = z.object({
      target: z.enum(['global', 'agent_profile', 'tool', 'run']),
      targetId: z.string().optional()
    })
    const validated = schema.parse(input)
    return gateway.getKillSwitch().release(validated.target, validated.targetId)
  })

  // 6. Blackboard
  ipcMain.handle(SELFIMPULSE_ENTERPRISE_IPC.blackboardList, (event: IpcMainInvokeEvent, clearance: unknown) => {
    assertTrustedMainFrame(event)
    const validClearance = z.enum(['public', 'internal', 'confidential', 'restricted']).default('internal').parse(clearance)
    return orchestrator.getBlackboard().listKeys(validClearance)
  })
}
