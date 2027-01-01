/**
 * SelfImpulse Enterprise Policy Engine: In-process Cedar-style Policy-as-Code.
 * Default-deny evaluation with hot reload and "what-if" policy simulation.
 */

import {
  ActionRequest,
  PolicyDecision,
  PrincipalContext,
  SelfImpulseDataClass
} from '../../../shared/selfimpulseCowork/contracts'
import { SelfImpulseRiskScorer } from './riskScorer'

export interface CedarRule {
  id: string
  effect: 'permit' | 'forbid'
  principalPattern: string
  actionPattern: string
  resourcePattern: string
  condition?: (req: ActionRequest, ctx: PrincipalContext) => boolean
  rawText: string
}

const DATA_CLASS_ORDER: Record<SelfImpulseDataClass, number> = {
  public: 0,
  internal: 1,
  confidential: 2,
  restricted: 3
}

export class SelfImpulsePolicyEngine {
  private rules: CedarRule[] = []
  private riskScorer = new SelfImpulseRiskScorer()

  constructor() {
    this.loadDefaultPolicies()
  }

  public loadDefaultPolicies(): void {
    this.rules = []

    this.addRule({
      id: 'default-permit-read',
      effect: 'permit',
      principalPattern: 'Role::*',
      actionPattern: 'Action::tool.invoke',
      resourcePattern: 'tool:*.read',
      condition: (_req, ctx) => DATA_CLASS_ORDER[ctx.clearance] <= DATA_CLASS_ORDER.internal,
      rawText: 'permit (principal in Role::*, action == Action::"tool.invoke", resource in Tool::"*.read") when { context.dataClass <= "internal" };'
    })

    this.addRule({
      id: 'forbid-restricted-egress',
      effect: 'forbid',
      principalPattern: '*',
      actionPattern: 'Action::tool.invoke',
      resourcePattern: 'tool:*.send',
      condition: (_req, ctx) => DATA_CLASS_ORDER[ctx.clearance] >= DATA_CLASS_ORDER.restricted,
      rawText: 'forbid (principal, action == Action::"tool.invoke", resource in Tool::"*.send") when { context.dataClass >= "restricted" };'
    })

    this.addRule({
      id: 'forbid-payments-without-controller',
      effect: 'forbid',
      principalPattern: '*',
      actionPattern: 'Action::tool.invoke',
      resourcePattern: 'tool:payments.*',
      condition: (_req, ctx) => {
        const approvals = ctx.approvalsGranted || []
        const hasController = approvals.some((a) => a.role === 'controller' || a.role === 'ciso')
        return !hasController
      },
      rawText: 'forbid (principal, action == Action::"tool.invoke", resource in ToolGroup::"payments") unless { context.approval.roles.contains("controller") };'
    })
  }

  public addRule(rule: CedarRule): void {
    this.rules.push(rule)
  }

  public clearRules(): void {
    this.rules = []
  }

  public getRules(): CedarRule[] {
    return [...this.rules]
  }

  public async evaluate(req: ActionRequest, ctx: PrincipalContext): Promise<PolicyDecision> {
    const { tier } = this.riskScorer.score(req)

    for (const rule of this.rules) {
      if (rule.effect === 'forbid') {
        if (this.matchesPattern(ctx.agentRole, rule.principalPattern) &&
            this.matchesResource(req.tool, rule.resourcePattern)) {
          if (!rule.condition || rule.condition(req, ctx)) {
            return {
              kind: 'deny',
              tier,
              reason: `Action blocked by security policy rule [${rule.id}]: ${rule.rawText}`,
              ruleId: rule.id
            }
          }
        }
      }
    }

    let matchedPermit = false
    for (const rule of this.rules) {
      if (rule.effect === 'permit') {
        if (this.matchesPattern(ctx.agentRole, rule.principalPattern) &&
            this.matchesResource(req.tool, rule.resourcePattern)) {
          if (!rule.condition || rule.condition(req, ctx)) {
            matchedPermit = true
            break
          }
        }
      }
    }

    if (!matchedPermit) {
      if (tier === 'T2_external' || tier === 'T3_destructive' || tier === 'T4_financial_legal') {
        return {
          kind: 'require_approval',
          tier,
          approvers: tier === 'T4_financial_legal' ? ['controller', 'ciso'] : ['operator', 'admin'],
          ttlMs: 5 * 60 * 1000,
          rationale: `Action requires explicit human approval for risk tier ${tier}`
        }
      }

      return {
        kind: 'deny',
        tier,
        reason: `Default Deny: No explicit policy permitted tool '${req.tool}' for role '${ctx.agentRole}'`,
        ruleId: 'default-deny-001'
      }
    }

    if (tier === 'T0_read') {
      return { kind: 'allow', tier, obligations: [{ type: 'log' }] }
    }

    if (tier === 'T1_reversible') {
      return { kind: 'allow', tier, obligations: [{ type: 'log' }, { type: 'undo_snapshot' }] }
    }

    const hasPriorApproval = ctx.approvalsGranted?.some((a) => a.tier === tier)
    if (hasPriorApproval) {
      return { kind: 'allow', tier, obligations: [{ type: 'log' }, { type: 'audit_anchor' }] }
    }

    return {
      kind: 'require_approval',
      tier,
      approvers: tier === 'T4_financial_legal' ? ['controller', 'ciso'] : ['operator'],
      ttlMs: 10 * 60 * 1000,
      rationale: `Risk tier ${tier} requires operator confirmation`
    }
  }

  public async simulate(
    candidateRulesCedar: string,
    sampleRequests: ActionRequest[],
    ctx: PrincipalContext
  ): Promise<Array<{ requestId: string; decision: PolicyDecision }>> {
    const simulator = new SelfImpulsePolicyEngine()
    const lines = candidateRulesCedar.split(';').map((s) => s.trim()).filter(Boolean)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] + ';'
      const isPermit = line.startsWith('permit')
      simulator.addRule({
        id: `sim-rule-${i}`,
        effect: isPermit ? 'permit' : 'forbid',
        principalPattern: '*',
        actionPattern: '*',
        resourcePattern: '*',
        rawText: line
      })
    }

    const results: Array<{ requestId: string; decision: PolicyDecision }> = []
    for (const req of sampleRequests) {
      const decision = await simulator.evaluate(req, ctx)
      results.push({ requestId: req.id, decision })
    }

    return results
  }

  private matchesPattern(actual?: string, pattern?: string): boolean {
    if (!pattern || pattern === '*' || pattern === 'Role::*') return true
    if (!actual) return false
    if (pattern.startsWith('Role::')) {
      return actual === pattern.replace('Role::', '')
    }
    return actual === pattern
  }

  private matchesResource(actual?: string, pattern?: string): boolean {
    if (!pattern || pattern === '*' || pattern === 'Tool::*') return true
    if (!actual) return false
    const cleanPattern = pattern.replace(/^tool:/, '').replace(/^Tool::/, '')
    const cleanActual = actual.replace(/^tool:/, '').replace(/^Tool::/, '')
    if (cleanPattern === cleanActual) return true
    if (cleanPattern.includes('*')) {
      const regexStr = '^' + cleanPattern.split('*').map((s) => s.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')).join('.*') + '$'
      return new RegExp(regexStr).test(cleanActual)
    }
    return false
  }
}
