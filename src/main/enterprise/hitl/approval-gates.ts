/**
 * SelfImpulse Enterprise Agent Platform
 * src/hitl/approval-gates.ts
 *
 * Configurable Human-in-the-Loop (HITL) approval gates + rollback.
 *
 * Enterprise requirement: risk-tiered approval gates that pause
 * high-impact actions for human sign-off, paired with explicit failure
 * handling, compensating actions, and rollback paths when a tool call
 * fails mid-workflow.
 *
 * Gate model:
 *   - Every ToolSetEntry carries a risk tier.
 *   - The policy engine can add `require-approval:<tier>` obligations.
 *   - Before executing any tool call at/above the configured threshold,
 *     the gateway opens an ApprovalGate and pauses the sub-agent (state
 *     'paused', awaiting-approval observation).
 *   - Gates have SLAs, escalation chains, and expiry.
 *   - On rejection or expiry, the engine executes compensating actions
 *     (rollback plan) and records everything in the audit log.
 */

import type { RiskTier, ToolInvocation, ToolSetEntry } from '../core/types.js';

export type GateDecision = 'approved' | 'rejected' | 'expired' | 'pending' | 'cancelled';

export interface ApprovalGate {
  gateId: string;
  invocation: ToolInvocation;
  requiredTier: RiskTier;
  status: GateDecision;
  /** Who must approve: role names. */
  approverRoles: readonly string[];
  /** Human who approved/rejected, when decided. */
  decidedBySubjectId: string | null;
  decidedAtMs: number | null;
  /** Decision rationale (audit-grade). */
  decisionNote: string | null;
  openedAtMs: number;
  /** SLA deadline before escalation. */
  escalateAtMs: number;
  /** Hard expiry — after this, auto-reject and roll back. */
  expireAtMs: number;
  /** Rollback plan bound at gate open time. */
  rollbackPlan: readonly CompensatingAction[];
  /** Snapshot id of sandbox state for full restore (if applicable). */
  sandboxSnapshotId: string | null;
  escalationChain: readonly string[];
}

export interface CompensatingAction {
  actionId: string;
  /** Tool to invoke to undo. */
  toolId: string;
  params: Readonly<Record<string, unknown>>;
  description: string;
  order: number;
}

export interface ApprovalPolicy {
  /** Tier at which approval is required (default 'high'). */
  requireApprovalAt: RiskTier;
  /** Read-only low-risk tools can auto-pass with logging. */
  autoApproveReadOnlyLowRisk: boolean;
  /** Gate SLA in ms before escalation. */
  gateSlaMs: number;
  /** Hard expiry in ms. */
  gateExpiryMs: number;
  /** Escalation role chain, in order. */
  escalationChain: readonly string[];
}

export const DEFAULT_APPROVAL_POLICY: ApprovalPolicy = {
  requireApprovalAt: 'high',
  autoApproveReadOnlyLowRisk: true,
  gateSlaMs: 15 * 60 * 1000,
  gateExpiryMs: 60 * 60 * 1000,
  escalationChain: ['team-lead', 'duty-manager', 'ciso'],
};

const TIER_ORDER: Readonly<Record<RiskTier, number>> = { low: 0, medium: 1, high: 2, critical: 3 };

export function tierAtLeast(candidate: RiskTier, threshold: RiskTier): boolean {
  return TIER_ORDER[candidate] >= TIER_ORDER[threshold];
}

/**
 * Whether a tool invocation needs a human gate before execution.
 * Combines the tool's static risk tier with the policy decision's
 * obligation-based tier (the stricter wins).
 */
export function needsApproval(tool: ToolSetEntry, obligationTier: RiskTier, policy: ApprovalPolicy, nowMs: number): boolean {
  if (policy.autoApproveReadOnlyLowRisk && tool.readOnly && tool.riskTier === 'low' && obligationTier === 'low') {
    return false;
  }
  const effective = maxTier(tool.riskTier, obligationTier);
  return tierAtLeast(effective, policy.requireApprovalAt);
}

export function maxTier(a: RiskTier, b: RiskTier): RiskTier {
  return TIER_ORDER[a] >= TIER_ORDER[b] ? a : b;
}

/**
 * The gate manager. Opens gates, records decisions, handles SLA
 * escalation and expiry. Sub-agents poll `resolve`; the orchestrator
 * pauses them meanwhile.
 */
export class ApprovalGateManager {
  private readonly gates = new Map<string, ApprovalGate>();
  private seq = 0;
  private readonly policy: ApprovalPolicy;
  private readonly clock: () => number;
  private readonly onExpire: (gate: ApprovalGate) => void;

  constructor(
    policy: Partial<ApprovalPolicy> = {},
    clock: () => number = () => Date.now(),
    onExpire?: (gate: ApprovalGate) => void,
  ) {
    this.policy = { ...DEFAULT_APPROVAL_POLICY, ...policy };
    this.clock = clock;
    this.onExpire = onExpire ?? (() => undefined);
  }

  /** Open a gate for a pending invocation. */
  open(
    invocation: ToolInvocation,
    requiredTier: RiskTier,
    approverRoles: readonly string[],
    rollbackPlan: readonly CompensatingAction[],
    sandboxSnapshotId: string | null,
  ): ApprovalGate {
    const now = this.clock();
    this.seq += 1;
    const gate: ApprovalGate = {
      gateId: 'gate_' + this.seq.toString(36).padStart(6, '0') + '_' + Math.random().toString(36).slice(2, 8),
      invocation,
      requiredTier,
      status: 'pending',
      approverRoles: approverRoles.length > 0 ? approverRoles : ['team-lead'],
      decidedBySubjectId: null,
      decidedAtMs: null,
      decisionNote: null,
      openedAtMs: now,
      escalateAtMs: now + this.policy.gateSlaMs,
      expireAtMs: now + this.policy.gateExpiryMs,
      rollbackPlan: [...rollbackPlan].sort((a, b) => a.order - b.order),
      sandboxSnapshotId,
      escalationChain: this.policy.escalationChain,
    };
    this.gates.set(gate.gateId, gate);
    return gate;
  }

  /** Record a human decision on a gate. */
  decide(
    gateId: string,
    decision: 'approved' | 'rejected' | 'cancelled',
    subjectId: string,
    note: string,
  ): { ok: boolean; error?: string } {
    const gate = this.gates.get(gateId);
    if (!gate) return { ok: false, error: 'unknown gate' };
    if (gate.status !== 'pending') return { ok: false, error: `gate already ${gate.status}` };
    const now = this.clock();
    if (now > gate.expireAtMs) {
      this.expireGate(gate);
      return { ok: false, error: 'gate expired before decision' };
    }
    gate.status = decision;
    gate.decidedBySubjectId = subjectId;
    gate.decidedAtMs = now;
    gate.decisionNote = note;
    return { ok: true };
  }

  /** Resolve the current state of a gate, expiring/escalating as needed. */
  resolve(gateId: string): GateDecision {
    const gate = this.gates.get(gateId);
    if (!gate) return 'cancelled';
    const now = this.clock();
    if (gate.status === 'pending' && now > gate.expireAtMs) {
      this.expireGate(gate);
    }
    return gate.status;
  }

  /** Gates past SLA (escalation worklist). */
  pastSla(): readonly ApprovalGate[] {
    const now = this.clock();
    const out: ApprovalGate[] = [];
    for (const gate of this.gates.values()) {
      if (gate.status === 'pending' && now > gate.escalateAtMs) out.push(gate);
    }
    return out;
  }

  /** All gates for monitoring. */
  all(): readonly ApprovalGate[] {
    return [...this.gates.values()];
  }

  private expireGate(gate: ApprovalGate): void {
    gate.status = 'expired';
    gate.decidedAtMs = this.clock();
    this.onExpire(gate);
  }
}

// ---------------------------------------------------------------------------
// Rollback engine
// ---------------------------------------------------------------------------

export interface RollbackStepResult {
  actionId: string;
  ok: boolean;
  detail: string;
}

export type CompensatingExecutor = (action: CompensatingAction) => Promise<boolean>;

/**
 * Executes a rollback plan in reverse order of the forward workflow.
 * Idempotent actions are retried up to 3 times; a failing compensating
 * action escalates (returns partial status) — never silently continues.
 */
export class RollbackEngine {
  private readonly executor: CompensatingExecutor;

  constructor(executor: CompensatingExecutor) {
    this.executor = executor;
  }

  async rollback(plan: readonly CompensatingAction[]): Promise<{ fullyRolledBack: boolean; steps: readonly RollbackStepResult[] }> {
    const steps: RollbackStepResult[] = [];
    const ordered = [...plan].sort((a, b) => b.order - a.order); // reverse of forward
    for (const action of ordered) {
      let ok = false;
      let detail = '';
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          ok = await this.executor(action);
          if (ok) break;
          detail = `compensating action failed (attempt ${attempt})`;
        } catch (cause) {
          detail = `compensating action threw: ${(cause as Error).message}`;
        }
      }
      steps.push({ actionId: action.actionId, ok, detail: ok ? 'compensated' : detail });
      if (!ok) {
        return { fullyRolledBack: false, steps };
      }
    }
    return { fullyRolledBack: true, steps };
  }
}

/**
 * Build a rollback plan for a sequence of executed invocations using
 * each tool's declared compensating tool. Invocations without a
 * compensating tool break the chain — flagged so the gate can demand
 * human attention.
 */
export function buildRollbackPlan(executed: readonly ToolInvocation[], tools: readonly ToolSetEntry[]): {
  plan: readonly CompensatingAction[];
  gaps: readonly string[];
} {
  const toolById = new Map(tools.map((t) => [t.toolId, t]));
  const plan: CompensatingAction[] = [];
  const gaps: string[] = [];
  let order = 0;
  for (const invocation of [...executed].reverse()) {
    const tool = toolById.get(invocation.toolId);
    order += 1;
    if (!tool || !tool.sideEffect.reversible || !tool.sideEffect.compensatingToolId) {
      gaps.push(invocation.invocationId);
      continue;
    }
    plan.push({
      actionId: 'comp_' + invocation.invocationId,
      toolId: tool.sideEffect.compensatingToolId,
      params: {
        targetInvocationId: invocation.invocationId,
        targetRecordRef: (invocation.params as { recordId?: string; id?: string }).recordId ?? (invocation.params as { id?: string }).id ?? null,
      },
      description: `Undo ${invocation.toolId} via ${tool.sideEffect.compensatingToolId}`,
      order,
    });
  }
  return { plan, gaps };
}
