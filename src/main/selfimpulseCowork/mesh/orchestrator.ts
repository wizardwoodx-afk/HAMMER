/**
 * SelfImpulse Enterprise Multi-Agent Mesh Orchestrator.
 * Decomposes missions into plan DAGs, delegates to sub-agents, enforces the agent loop:
 * Perceive -> Plan -> Authorize -> Act -> Observe -> Verify -> Reflect -> Commit.
 */

import {
  ActionRequest,
  MissionPlan,
  PlanStep,
  SelfImpulseDataClass
} from '../../../shared/selfimpulseCowork/contracts'
import { SelfImpulseToolGateway } from '../tools/gateway'
import { SelfImpulseDelegationManager } from './delegation'
import { SelfImpulseBlackboard } from './blackboard'
import { SelfImpulseCriticVerifier } from './critic'
import { SelfImpulseGuardianWatcher } from '../security/guardian'
import { randomUUID } from 'node:crypto'

export interface MissionInput {
  objective: string
  dataClassification: SelfImpulseDataClass
  maxTokens?: number
  maxUsd?: number
}

export class SelfImpulseOrchestrator {
  private gateway: SelfImpulseToolGateway
  private delegation: SelfImpulseDelegationManager
  private blackboard: SelfImpulseBlackboard
  private critic: SelfImpulseCriticVerifier
  private guardian: SelfImpulseGuardianWatcher
  private activePlans: Map<string, MissionPlan> = new Map()

  constructor(options?: {
    gateway?: SelfImpulseToolGateway
    delegation?: SelfImpulseDelegationManager
    blackboard?: SelfImpulseBlackboard
    critic?: SelfImpulseCriticVerifier
    guardian?: SelfImpulseGuardianWatcher
  }) {
    this.gateway = options?.gateway || new SelfImpulseToolGateway()
    this.delegation = options?.delegation || new SelfImpulseDelegationManager()
    this.blackboard = options?.blackboard || new SelfImpulseBlackboard()
    this.critic = options?.critic || new SelfImpulseCriticVerifier()
    this.guardian = options?.guardian || new SelfImpulseGuardianWatcher()
  }

  public createMission(input: MissionInput): MissionPlan {
    const missionId = randomUUID()

    this.delegation.registerRootAgent(missionId, {
      profile: 'orchestrator',
      objective: input.objective,
      successCriteria: ['Produce verified synthesized report', 'Comply with enterprise security policies'],
      inputs: [],
      capabilities: [
        { resource: '*', actions: ['*'], maxClearance: input.dataClassification }
      ],
      budget: {
        maxTokens: input.maxTokens || 100000,
        maxUsd: input.maxUsd || 5.0,
        maxToolCalls: 50,
        maxWallMs: 30 * 60 * 1000
      },
      limits: {
        maxDepth: 3,
        maxChildren: 6
      },
      dataClearance: input.dataClassification,
      approvalMode: 'inherit'
    })

    const steps: PlanStep[] = [
      {
        id: `${missionId}-s1`,
        title: 'Gather enterprise context & search documents',
        assignedRole: 'research',
        dependencies: [],
        riskTier: 'T0_read',
        status: 'pending',
        toolIntended: 'tool:docs.read'
      },
      {
        id: `${missionId}-s2`,
        title: 'Extract structured data & analyze metrics',
        assignedRole: 'data',
        dependencies: [`${missionId}-s1`],
        riskTier: 'T0_read',
        status: 'pending',
        toolIntended: 'tool:sql.query'
      },
      {
        id: `${missionId}-s3`,
        title: 'Synthesize findings and draft executive report',
        assignedRole: 'curator',
        dependencies: [`${missionId}-s2`],
        riskTier: 'T1_reversible',
        status: 'pending',
        toolIntended: 'tool:report.draft'
      }
    ]

    const plan: MissionPlan = {
      missionId,
      objective: input.objective,
      dataClassification: input.dataClassification,
      steps,
      createdAt: Date.now(),
      status: 'active'
    }

    this.activePlans.set(missionId, plan)
    return plan
  }

  public async executeStep(
    missionId: string,
    stepId: string,
    stepExecution: {
      tool: string
      args: unknown
      declaredIntent: string
      citations?: string[]
    }
  ): Promise<{
    step: PlanStep
    success: boolean
    output?: unknown
    error?: string
  }> {
    const plan = this.activePlans.get(missionId)
    if (!plan) throw new Error(`Mission '${missionId}' not found`)

    const step = plan.steps.find((s) => s.id === stepId)
    if (!step) throw new Error(`Step '${stepId}' not found in mission '${missionId}'`)

    const unmet = step.dependencies.filter((depId) => {
      const dep = plan.steps.find((s) => s.id === depId)
      return !dep || dep.status !== 'completed'
    })
    if (unmet.length > 0) {
      step.status = 'blocked'
      return { step, success: false, error: `Step blocked by unmet dependencies: ${unmet.join(', ')}` }
    }

    step.status = 'running'

    const actionReq: ActionRequest = {
      id: randomUUID(),
      runId: missionId,
      agentId: `${missionId}-${step.assignedRole}`,
      tool: stepExecution.tool,
      args: stepExecution.args,
      declaredIntent: stepExecution.declaredIntent,
      dataLabels: [plan.dataClassification],
      estimatedCost: { usd: 0.01, tokens: 500 }
    }

    const guardianCheck = this.guardian.inspectAction(plan.objective, actionReq)
    if (!guardianCheck.safe) {
      step.status = 'failed'
      return {
        step,
        success: false,
        error: `Guardian Alert triggered: ${guardianCheck.alert?.details}`
      }
    }

    const gatewayResult = await this.gateway.execute(actionReq, {
      principalId: `agent:${step.assignedRole}`,
      roles: [step.assignedRole],
      runId: missionId,
      agentRole: step.assignedRole,
      clearance: plan.dataClassification,
      delegationDepth: 1
    })

    if (!gatewayResult.success) {
      step.status = 'failed'
      return { step, success: false, error: gatewayResult.error }
    }

    step.status = 'verifying'
    const outputStr = typeof gatewayResult.output === 'string' ? gatewayResult.output : JSON.stringify(gatewayResult.output)
    const verification = this.critic.verify(
      step.title,
      ['accurate output generated', 'follows security guidelines'],
      outputStr,
      stepExecution.citations || ['internal_kb_doc_1']
    )

    step.criticVerdict = {
      passed: verification.passed,
      citationsVerified: verification.citationsVerified,
      confidence: verification.confidence,
      notes: verification.rejectionReason || 'Critic verification approved'
    }

    if (!verification.passed) {
      step.status = 'failed'
      return { step, success: false, error: verification.rejectionReason }
    }

    this.blackboard.write(
      `result:${step.id}`,
      gatewayResult.output,
      {
        agentId: actionReq.agentId,
        role: step.assignedRole,
        clearance: plan.dataClassification,
        runId: missionId
      }
    )

    step.status = 'completed'
    step.outputRef = `result:${step.id}`

    const allDone = plan.steps.every((s) => s.status === 'completed')
    if (allDone) {
      plan.status = 'completed'
    }

    return { step, success: true, output: gatewayResult.output }
  }

  public getPlan(missionId: string): MissionPlan | undefined {
    return this.activePlans.get(missionId)
  }

  public getGateway(): SelfImpulseToolGateway {
    return this.gateway
  }

  public getBlackboard(): SelfImpulseBlackboard {
    return this.blackboard
  }

  public getDelegation(): SelfImpulseDelegationManager {
    return this.delegation
  }

  public getGuardian(): SelfImpulseGuardianWatcher {
    return this.guardian
  }
}
