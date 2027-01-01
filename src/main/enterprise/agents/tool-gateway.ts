/**
 * SelfImpulse Enterprise Agent Platform
 * src/agents/tool-gateway.ts
 *
 * The governed tool gateway — the ONLY path from an agent to an external
 * system. Every enterprise tool call (MCP tool, A2A action, legacy UI
 * automation step) crosses this gateway, which enforces the full security
 * pipeline in strict order:
 *
 *   1. NHI liveness      — agent must be alive and un-revoked
 *   2. OBO validation    — short-lived token, right audience + scopes
 *   3. Policy decision   — RBAC/ABAC query-time decision for THIS tool
 *   4. HITL gate         — risk-tiered approval if required
 *   5. Input masking     — PII/PHI redaction BEFORE the call goes out
 *   6. Injection scan    — untrusted input wrapping for parameters that
 *                           carry retrieved content
 *   7. Execution         — connector / MCP client / sandbox call
 *   8. Output masking    — PII/PHI redaction before entering agent context
 *   9. Query-time filter — row filter + field projection on results
 *  10. Audit record      — identity, params (masked), decision, result
 *  11. Cost attribution  — FinOps line item per call
 *
 * Skipping the gateway is impossible by construction: connectors only
 * accept calls through it (their transport credentials live here).
 */

import type {
  AgentIdentity,
  PolicyDecision,
  ToolInvocation,
  ToolSetEntry,
  HumanPrincipal,
} from '../core/types.js';
import { OboAuthority } from '../security/identity/obo.js';
import { AgentIdentityRegistry } from '../security/identity/nhi.js';
import { PolicyEngine, type PolicyAction, type ResourceContext } from '../security/authz/policy-engine.js';
import { AuditLog, sanitizeAuditDetails } from '../security/audit/audit-log.js';
import { PiiMasker } from '../security/pii/masker.js';
import { scanForInjection } from '../security/guardrails/injection-guard.js';
import { ApprovalGateManager, needsApproval, type ApprovalPolicy, type CompensatingAction } from '../hitl/approval-gates.js';

/** The executor a connector registers with the gateway. */
export type GatewayExecutor = (params: Readonly<Record<string, unknown>>, meta: GatewayCallMeta) => Promise<unknown>;

export interface GatewayCallMeta {
  tool: ToolSetEntry;
  invocationId: string;
  decision: PolicyDecision;
  principal: HumanPrincipal;
  agentId: string;
}

export interface GatewayCallRequest {
  agentId: string;
  toolId: string;
  params: Readonly<Record<string, unknown>>;
  /** The human whose authority the agent acts with. */
  principal: HumanPrincipal;
  /** Sandbox profile demanded by the spawn options. */
  sandboxProfile: string;
  /** Cost center for FinOps attribution. */
  costCenter: string;
}

export type GatewayCallResult =
  | { ok: true; invocation: ToolInvocation; output: unknown }
  | { ok: false; code: 'AGENT_NOT_ALIVE' | 'TOOL_NOT_FENCED' | 'OBO_FAILED' | 'POLICY_DENIED' | 'AWAITING_APPROVAL' | 'INJECTION_DETECTED' | 'EXECUTION_ERROR'; detail: string; invocation?: ToolInvocation };

/** Per-call cost model (tool cost, excluding model tokens). */
const TOOL_COST_USD: Readonly<Record<string, number>> = {
  read: 0.0004,
  write: 0.0012,
  execute: 0.003,
};

const GATEWAY_POLICY: ApprovalPolicy = {
  requireApprovalAt: 'high',
  autoApproveReadOnlyLowRisk: true,
  gateSlaMs: 15 * 60 * 1000,
  gateExpiryMs: 60 * 60 * 1000,
  escalationChain: ['team-lead', 'duty-manager', 'ciso'],
};

/**
 * The gateway. Holds executor registrations keyed by tool id, plus the
 * tool shapes used for policy and risk evaluation.
 */
export class ToolGateway {
  private readonly executors = new Map<string, GatewayExecutor>();
  private readonly toolShapes = new Map<string, ToolSetEntry>();
  private readonly oboTokens = new Map<string, string>();
  private readonly registry: AgentIdentityRegistry;
  private readonly obo: OboAuthority;
  private readonly policy: PolicyEngine;
  private readonly audit: AuditLog;
  private readonly masker: PiiMasker;
  private readonly gates: ApprovalGateManager;
  private seq = 0;

  constructor(
    registry: AgentIdentityRegistry,
    obo: OboAuthority,
    policy: PolicyEngine,
    audit: AuditLog,
    masker = new PiiMasker(),
    gates = new ApprovalGateManager(),
  ) {
    this.registry = registry;
    this.obo = obo;
    this.policy = policy;
    this.audit = audit;
    this.masker = masker;
    this.gates = gates;
  }

  /** Register a connector executor for a tool id. */
  register(toolId: string, executor: GatewayExecutor): void {
    this.executors.set(toolId, executor);
  }

  /** Register many at once (connector bootstrap). */
  registerMany(entries: Readonly<Record<string, GatewayExecutor>>): void {
    for (const [toolId, executor] of Object.entries(entries)) this.register(toolId, executor);
  }

  /** Register a tool shape (connector bootstrap) so policy has the data. */
  registerToolShape(tool: ToolSetEntry): void {
    this.toolShapes.set(tool.toolId, tool);
  }

  /** Bind a minted OBO token to an agent for an audience (spawner calls this). */
  bindOboToken(agentId: string, audience: string, tokenRef: string): void {
    this.oboTokens.set(agentId + ':' + audience, tokenRef);
  }

  /** Drop agent tokens (called on retire/kill). */
  dropAgentTokens(agentId: string): number {
    let n = 0;
    for (const key of [...this.oboTokens.keys()]) {
      if (key.startsWith(agentId + ':')) {
        this.oboTokens.delete(key);
        n += 1;
      }
    }
    return n;
  }

  /** Resolve the gate manager (for HITL integration). */
  gateManager(): ApprovalGateManager {
    return this.gates;
  }

  /** Expose the masker (for tests and connector output post-processing). */
  getMasker(): PiiMasker {
    return this.masker;
  }

  /**
   * Invoke a tool on behalf of an agent. Runs the full 11-step pipeline.
   * Returns AWAITING_APPROVAL when a gate is pending — the caller pauses
   * the sub-agent and retries after the gate resolves.
   */
  async call(req: GatewayCallRequest): Promise<GatewayCallResult> {
    this.seq += 1;
    const invocationId = 'inv_' + this.seq.toString(36) + '_' + Date.now().toString(36);

    // 1. NHI liveness.
    const identity = this.registry.get(req.agentId);
    if (!identity || !this.registry.isAlive(req.agentId)) {
      return { ok: false, code: 'AGENT_NOT_ALIVE', detail: `agent ${req.agentId} is not alive` };
    }

    // The tool must be registered (fencing happened at spawn; gateway
    // re-resolves shapes for defense in depth).
    const tool = this.toolShapes.get(req.toolId);
    if (!tool || !this.executors.has(req.toolId)) {
      return { ok: false, code: 'TOOL_NOT_FENCED', detail: `tool ${req.toolId} not available to agent` };
    }

    // 2. OBO validation (audience = connector prefix).
    const audience = req.toolId.split('.')[0];
    const tokenRef = this.oboTokens.get(req.agentId + ':' + audience);
    if (!tokenRef) {
      return { ok: false, code: 'OBO_FAILED', detail: `no OBO token for audience ${audience}` };
    }
    const oboValidation = this.obo.validate(tokenRef, audience, tool.requiredScopes, true);
    if (!oboValidation.valid) {
      return { ok: false, code: 'OBO_FAILED', detail: `OBO rejected: ${oboValidation.reason}` };
    }

    // 3. Policy decision (query time).
    const action: PolicyAction = tool.readOnly ? 'read' : 'write';
    const resource: ResourceContext = {
      connector: audience,
      entity: req.toolId.split('.').slice(1).join('.') || 'default',
      dataClass: tool.emitsDataClasses[0] ?? 'internal',
      residency: 'any',
    };
    const decision = this.policy.decide({
      principal: req.principal,
      toolId: req.toolId,
      action,
      resource,
      environment: {
        tenantId: req.principal.tenantId,
        nowMs: Date.now(),
        residencyRegion: 'any',
        channel: 'api',
        agentTier: identity.tier,
      },
    });
    if (decision.effect === 'deny') {
      const deniedInvocation = this.seal(invocationId, req, tool, decision, 'denied', null, { reason: decision.explanation }, 0);
      this.auditToolCall(deniedInvocation, identity, 'denied');
      return { ok: false, code: 'POLICY_DENIED', detail: decision.explanation, invocation: deniedInvocation };
    }

    // 4. HITL gate.
    const obligationTier = this.policy.requiredApprovalTier(decision);
    const effectiveTier = obligationTier === 'none' ? tool.riskTier : obligationTier;
    if (needsApproval(tool, effectiveTier, GATEWAY_POLICY, Date.now())) {
      const gate = this.gates.open(
        this.seal(invocationId, req, tool, decision, 'pending-approval', null, { pending: true }, 0),
        effectiveTier,
        ['team-lead', 'manager'],
        compensatingActionFor(tool, invocationId) ? [compensatingActionFor(tool, invocationId) as CompensatingAction] : [],
        null,
      );
      this.audit.append({
        tenantId: req.principal.tenantId,
        initiatingSubjectId: req.principal.subjectId,
        agentId: req.agentId,
        category: 'approval',
        action: 'gate.opened',
        details: sanitizeAuditDetails({ gateId: gate.gateId, toolId: req.toolId, requiredTier: gate.requiredTier }),
        policyDecisionId: decision.decisionId,
        outcome: 'pending',
      });
      return { ok: false, code: 'AWAITING_APPROVAL', detail: `gate ${gate.gateId} pending` };
    }

    // 5. Input masking (before the call leaves the platform).
    const maskedParams = this.masker.maskJson(req.params);

    // 6. Injection scan on string params that carry retrieved content.
    for (const [key, value] of Object.entries(maskedParams.masked)) {
      if (typeof value === 'string') {
        const scan = scanForInjection(value);
        if (scan.verdict === 'injection-likely') {
          this.audit.append({
            tenantId: req.principal.tenantId,
            initiatingSubjectId: req.principal.subjectId,
            agentId: req.agentId,
            category: 'tool-call',
            action: 'gateway.injection-blocked',
            details: sanitizeAuditDetails({ toolId: req.toolId, param: key, risk: scan.risk, signals: scan.matched.map((m) => m.signalId) }),
            policyDecisionId: decision.decisionId,
            outcome: 'denied',
          });
          return { ok: false, code: 'INJECTION_DETECTED', detail: `param '${key}' triggered injection verdict` };
        }
      }
    }

    // 7. Execute.
    const executor = this.executors.get(req.toolId) as GatewayExecutor;
    const startedAtMs = Date.now();
    let output: unknown;
    try {
      output = await executor(maskedParams.masked as Readonly<Record<string, unknown>>, {
        tool,
        invocationId,
        decision,
        principal: req.principal,
        agentId: req.agentId,
      });
    } catch (cause) {
      const failed = this.seal(invocationId, req, tool, decision, 'failure', startedAtMs, { error: (cause as Error).message }, 0);
      this.auditToolCall(failed, identity, 'failure');
      return { ok: false, code: 'EXECUTION_ERROR', detail: (cause as Error).message, invocation: failed };
    }

    // 8. Output masking.
    const maskedOutput = this.masker.maskJson(output);

    // 9. Query-time row filter + field projection.
    let processed = maskedOutput.masked;
    if (Array.isArray(processed)) {
      const rows = processed as Record<string, unknown>[];
      const env = {
        tenantId: req.principal.tenantId,
        nowMs: Date.now(),
        residencyRegion: 'any' as const,
        channel: 'api' as const,
        agentTier: identity.tier,
      };
      const filtered = this.policy.filterRows(decision, rows, req.principal, env);
      processed = filtered.map((row) => this.policy.projectRecord(decision, row));
    } else if (processed !== null && typeof processed === 'object' && !Array.isArray(processed)) {
      processed = this.policy.projectRecord(decision, processed as Record<string, unknown>);
    }

    // 10-11. Seal + audit + cost.
    const cost = TOOL_COST_USD[action] ?? 0.0004;
    const invocation = this.seal(invocationId, req, tool, decision, 'success', startedAtMs, undefined, cost);
    invocation.redactedOutput = processed;
    this.auditToolCall(invocation, identity, 'success');
    return { ok: true, invocation, output: processed };
  }

  private seal(
    invocationId: string,
    req: GatewayCallRequest,
    tool: ToolSetEntry,
    decision: PolicyDecision,
    outcome: ToolInvocation['outcome'],
    startedAtMs: number | null,
    extra: Readonly<Record<string, unknown>> | undefined,
    costUsd: number,
  ): ToolInvocation {
    return {
      invocationId,
      agentId: req.agentId,
      toolId: tool.toolId,
      oboRef: req.toolId.split('.')[0],
      params: extra ? { ...extra } : {},
      decision,
      approvalGateId: null,
      startedAtMs: startedAtMs ?? Date.now(),
      finishedAtMs: Date.now(),
      outcome,
      redactedOutput: null,
      error: undefined,
      costUsd,
      costCenter: req.costCenter,
    };
  }

  private auditToolCall(invocation: ToolInvocation, identity: AgentIdentity, outcome: 'success' | 'failure' | 'denied'): void {
    this.audit.append({
      tenantId: identity.tenantId,
      initiatingSubjectId: 'via:' + invocation.decision.decisionId,
      agentId: invocation.agentId,
      category: 'tool-call',
      action: invocation.toolId,
      details: sanitizeAuditDetails({
        invocationId: invocation.invocationId,
        outcome,
        policyDecisionId: invocation.decision.decisionId,
        params: invocation.params,
        costUsd: invocation.costUsd,
        costCenter: invocation.costCenter,
      }),
      policyDecisionId: invocation.decision.decisionId,
      outcome,
    });
  }
}

/** Build a rollback-compensating action description for a failed call. */
export function compensatingActionFor(tool: ToolSetEntry, invocationId: string): CompensatingAction | null {
  if (!tool.sideEffect.reversible || !tool.sideEffect.compensatingToolId) return null;
  return {
    actionId: 'comp_' + invocationId,
    toolId: tool.sideEffect.compensatingToolId,
    params: { targetInvocationId: invocationId },
    description: `Compensate ${tool.toolId} via ${tool.sideEffect.compensatingToolId}`,
    order: 1,
  };
}
