/**
 * SelfImpulse Enterprise Tool Gateway: Mandatory Governance Plane for All Tools.
 * Deny by Default: Kill Switch -> Policy Engine -> Risk Scorer -> Approvals -> DLP -> Budget -> Secret Broker -> Audit.
 */

import {
  ActionRequest,
  AuditEvent,
  PolicyDecision,
  PrincipalContext
} from '../../../shared/selfimpulseCowork/contracts'
import { SelfImpulsePolicyEngine } from '../policy/cedar'
import { SelfImpulseRiskScorer } from '../policy/riskScorer'
import { SelfImpulseApprovalQueue } from '../policy/approvalQueue'
import { SelfImpulseDlpScanner } from '../security/dlp'
import { SelfImpulseSecretBroker } from '../security/secretBroker'
import { SelfImpulseAuditLedger } from '../audit/ledger'
import { SelfImpulseKillSwitch } from '../killSwitch'
import { SelfImpulseBudgetMeter } from '../budget/meter'

export interface ToolHandler {
  name: string
  execute: (args: unknown, env: Record<string, string>) => Promise<unknown>
}

export interface GatewayExecutionResult {
  success: boolean
  decision: PolicyDecision
  output?: unknown
  error?: string
  auditEvent: AuditEvent
  redacted: boolean
}

export class SelfImpulseToolGateway {
  private policyEngine: SelfImpulsePolicyEngine
  private riskScorer: SelfImpulseRiskScorer
  private approvalQueue: SelfImpulseApprovalQueue
  private dlp: SelfImpulseDlpScanner
  private secretBroker: SelfImpulseSecretBroker
  private auditLedger: SelfImpulseAuditLedger
  private killSwitch: SelfImpulseKillSwitch
  private budgetMeters: Map<string, SelfImpulseBudgetMeter> = new Map()
  private registeredTools: Map<string, ToolHandler> = new Map()

  constructor(options?: {
    policyEngine?: SelfImpulsePolicyEngine
    riskScorer?: SelfImpulseRiskScorer
    approvalQueue?: SelfImpulseApprovalQueue
    dlp?: SelfImpulseDlpScanner
    secretBroker?: SelfImpulseSecretBroker
    auditLedger?: SelfImpulseAuditLedger
    killSwitch?: SelfImpulseKillSwitch
  }) {
    this.policyEngine = options?.policyEngine || new SelfImpulsePolicyEngine()
    this.riskScorer = options?.riskScorer || new SelfImpulseRiskScorer()
    this.approvalQueue = options?.approvalQueue || new SelfImpulseApprovalQueue()
    this.dlp = options?.dlp || new SelfImpulseDlpScanner()
    this.secretBroker = options?.secretBroker || new SelfImpulseSecretBroker()
    this.auditLedger = options?.auditLedger || new SelfImpulseAuditLedger()
    this.killSwitch = options?.killSwitch || new SelfImpulseKillSwitch()
  }

  public registerTool(tool: ToolHandler): void {
    this.registeredTools.set(tool.name, tool)
  }

  public setBudgetMeter(runId: string, meter: SelfImpulseBudgetMeter): void {
    this.budgetMeters.set(runId, meter)
  }

  public async execute(
    request: ActionRequest,
    ctx: PrincipalContext
  ): Promise<GatewayExecutionResult> {
    // 1. Audit: Record Action Requested
    this.auditLedger.appendEvent({
      runId: request.runId,
      actor: { type: 'agent', id: request.agentId },
      type: 'action_requested',
      payload: {
        tool: request.tool,
        declaredIntent: request.declaredIntent,
        dataLabels: request.dataLabels,
        estimatedCost: request.estimatedCost
      }
    })

    // 2. Kill Switch Check
    const killCheck = this.killSwitch.isBlocked({
      runId: request.runId,
      agentRole: ctx.agentRole,
      tool: request.tool
    })
    if (killCheck.blocked) {
      const decision: PolicyDecision = {
        kind: 'deny',
        tier: 'T3_destructive',
        reason: `Emergency Kill Switch Engaged: ${killCheck.lock?.reason}`,
        ruleId: 'kill-switch-active'
      }
      const audit = this.auditLedger.appendEvent({
        runId: request.runId,
        actor: { type: 'system', id: 'kill_switch' },
        type: 'action_blocked_by_kill_switch',
        payload: { reason: decision.reason }
      })
      return { success: false, decision, error: decision.reason, auditEvent: audit, redacted: false }
    }

    // 3. Budget Meter Check
    const meter = this.budgetMeters.get(request.runId)
    if (meter) {
      const budgetCheck = meter.recordUsage({
        tokens: request.estimatedCost.tokens,
        usd: request.estimatedCost.usd,
        toolCalls: 1
      })
      if (budgetCheck.exceeded) {
        const decision: PolicyDecision = {
          kind: 'deny',
          tier: 'T1_reversible',
          reason: budgetCheck.reason || 'Run budget quota exceeded',
          ruleId: 'budget-quota-exceeded'
        }
        const audit = this.auditLedger.appendEvent({
          runId: request.runId,
          actor: { type: 'system', id: 'budget_meter' },
          type: 'action_blocked_by_budget',
          payload: { reason: decision.reason }
        })
        return { success: false, decision, error: decision.reason, auditEvent: audit, redacted: false }
      }
    }

    // 4. Policy Engine Evaluation
    const decision = await this.policyEngine.evaluate(request, ctx)

    // 5. Handle Policy Decisions
    if (decision.kind === 'deny') {
      const audit = this.auditLedger.appendEvent({
        runId: request.runId,
        actor: { type: 'system', id: 'policy_engine' },
        type: 'action_denied_by_policy',
        payload: { reason: decision.reason, ruleId: decision.ruleId }
      })
      return { success: false, decision, error: decision.reason, auditEvent: audit, redacted: false }
    }

    if (decision.kind === 'require_approval') {
      this.approvalQueue.enqueue(request, {
        tier: decision.tier,
        requiredApprovers: decision.approvers,
        ttlMs: decision.ttlMs,
        diffPreview: decision.diffPreview
      })
      const audit = this.auditLedger.appendEvent({
        runId: request.runId,
        actor: { type: 'system', id: 'approval_queue' },
        type: 'action_escalated_for_approval',
        payload: { tier: decision.tier, approvers: decision.approvers, rationale: decision.rationale }
      })
      return {
        success: false,
        decision,
        error: `Action halted: Pending human approval (${decision.tier})`,
        auditEvent: audit,
        redacted: false
      }
    }

    // 6. DLP Scan on Tool Arguments
    const dlpArgScan = this.dlp.scanObject(request.args)
    const finalArgs = dlpArgScan.sanitized
    let wasRedacted = dlpArgScan.redactions.length > 0

    // 7. Secret Broker Credential Injection
    const executionEnv = this.secretBroker.injectCredentials(request.tool)

    // 8. Execute Tool in Sandbox
    const handler = this.registeredTools.get(request.tool)
    if (!handler) {
      const errorMsg = `Tool '${request.tool}' is not registered with the gateway`
      const audit = this.auditLedger.appendEvent({
        runId: request.runId,
        actor: { type: 'system', id: 'tool_gateway' },
        type: 'tool_not_found',
        payload: { tool: request.tool }
      })
      return {
        success: false,
        decision,
        error: errorMsg,
        auditEvent: audit,
        redacted: wasRedacted
      }
    }

    try {
      const rawOutput = await handler.execute(finalArgs, executionEnv)

      const scrubbed =
        typeof rawOutput === 'string'
          ? this.secretBroker.scrubSecrets(rawOutput)
          : rawOutput

      const dlpOutputScan = this.dlp.scanObject(scrubbed)
      const sanitizedOutput = dlpOutputScan.sanitized
      if (dlpOutputScan.redactions.length > 0) wasRedacted = true

      const audit = this.auditLedger.appendEvent({
        runId: request.runId,
        actor: { type: 'agent', id: request.agentId },
        type: 'tool_executed_success',
        payload: {
          tool: request.tool,
          tier: decision.tier,
          redacted: wasRedacted
        }
      })

      return {
        success: true,
        decision,
        output: sanitizedOutput,
        auditEvent: audit,
        redacted: wasRedacted
      }
    } catch (err: unknown) {
      const errorStr = (err as Error).message || String(err)
      const scrubbedError = this.secretBroker.scrubSecrets(errorStr)

      const audit = this.auditLedger.appendEvent({
        runId: request.runId,
        actor: { type: 'agent', id: request.agentId },
        type: 'tool_execution_failed',
        payload: { tool: request.tool, error: scrubbedError }
      })

      return {
        success: false,
        decision,
        error: scrubbedError,
        auditEvent: audit,
        redacted: wasRedacted
      }
    }
  }

  public getLedger(): SelfImpulseAuditLedger {
    return this.auditLedger
  }

  public getPolicyEngine(): SelfImpulsePolicyEngine {
    return this.policyEngine
  }

  public getApprovalQueue(): SelfImpulseApprovalQueue {
    return this.approvalQueue
  }

  public getSecretBroker(): SelfImpulseSecretBroker {
    return this.secretBroker
  }

  public getKillSwitch(): SelfImpulseKillSwitch {
    return this.killSwitch
  }

  public getDlp(): SelfImpulseDlpScanner {
    return this.dlp
  }
}
