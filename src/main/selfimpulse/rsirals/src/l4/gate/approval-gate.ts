/**
 * HumanApprovalGate — HITL routing for high-risk harness patches
 * (ReHarness arXiv:2610.12668 approval workflow; core Approval type from the
 * safety module via the ApprovalGate port). Workflow states:
 *   pending → approved | rejected | expired
 * Patches at/above the configured risk threshold MUST obtain an approval
 * before their variant can be evaluated/promoted; pending or expired
 * approvals block with ApprovalRequiredError (fail-closed).
 */
import { ApprovalRequiredError } from '../errors.js';
import type { ApprovalGate as ApprovalGatePort } from '../ports.js';
import type { GateDecision, PatchKind } from '../schemas.js';

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';

const RISK_ORDER: Record<RiskLevel, number> = { low: 0, medium: 1, high: 2, critical: 3 };

export interface ApprovalGateThresholds {
  /** Patches at/above this risk level require HITL. */
  riskThreshold: RiskLevel;
  approvalTimeoutMs: number;
  riskWeights: {
    code: number;
    prompt: number;
    'tool-config': number;
    workflow: number;
    nearSafetyDirBonus: number;
    largeDiffBonus: number;
  };
}

export interface ApprovalGateInput {
  traceId: string;
  variantId: string;
  patchId: string;
  kind: PatchKind;
  risk: RiskLevel;
  riskScore: number;
  files: readonly string[];
  addedLines: number;
  removedLines: number;
  rationale: string;
  /** Signal for cancelling the wait. */
  signal?: AbortSignal;
  /** Override timeout (tests); default from config. */
  timeoutMs?: number;
  /** Already-obtained approval id (resume path). */
  existingApprovalId?: string;
}

/**
 * Approval gate bound to the safety module's ApprovalGate port.
 * `evaluate` is non-blocking (decision + routing info); `enforce` performs
 * the full HITL round trip and throws when the approval is not granted.
 */
export class HumanApprovalGate {
  constructor(
    private readonly approvalPort: ApprovalGatePort,
    private readonly thresholds: ApprovalGateThresholds,
  ) {}

  /** Does this patch require HITL? (pure routing predicate) */
  requiresApproval(risk: RiskLevel): boolean {
    return RISK_ORDER[risk] >= RISK_ORDER[this.thresholds.riskThreshold];
  }

  /** Non-blocking evaluation: decide routing without waiting. */
  evaluateRouting(input: Pick<ApprovalGateInput, 'risk' | 'patchId' | 'variantId' | 'existingApprovalId'>): {
    requiresApproval: boolean;
    nextAction: 'proceed' | 'request-approval' | 'await-existing';
  } {
    if (!this.requiresApproval(input.risk)) return { requiresApproval: false, nextAction: 'proceed' };
    return {
      requiresApproval: true,
      nextAction: input.existingApprovalId ? 'await-existing' : 'request-approval',
    } as { requiresApproval: boolean; nextAction: 'request-approval' | 'await-existing' };
  }

  /**
   * Full enforcement: request approval (or reuse existing), block until a
   * human decision or expiry, then produce the gate decision.
   * @throws ApprovalRequiredError when not approved (fail-closed).
   */
  async enforce(input: ApprovalGateInput): Promise<GateDecision> {
    if (!this.requiresApproval(input.risk)) {
      return {
        gate: 'approval',
        variantId: input.variantId,
        passed: true,
        reason: `risk ${input.risk} below threshold ${this.thresholds.riskThreshold}; no HITL required`,
        details: { patchId: input.patchId, risk: input.risk, riskScore: input.riskScore },
        decidedAt: Date.now(),
      };
    }

    const approval =
      input.existingApprovalId !== undefined
        ? await this.approvalPort.get(input.existingApprovalId)
        : await this.approvalPort.request({
            traceId: input.traceId,
            subject: {
              kind: 'patch-apply',
              refId: input.patchId,
              summary: `Harness patch ${input.kind} (${input.files.length} files, +${input.addedLines}/-${input.removedLines}): ${input.rationale.slice(0, 400)}`,
              risk: input.risk,
            },
            reason: `patch risk ${input.risk} >= threshold ${this.thresholds.riskThreshold}`,
            now: Date.now(),
            timeoutMs: input.timeoutMs ?? this.thresholds.approvalTimeoutMs,
          });

    if (!approval) {
      throw new ApprovalRequiredError(input.existingApprovalId ?? 'unknown', 'missing');
    }

    const resolved =
      approval.status === 'pending'
        ? await this.approvalPort.awaitDecision(approval.id, input.signal)
        : approval;

    if (resolved.status !== 'approved') {
      throw new ApprovalRequiredError(resolved.id, resolved.status, {
        variantId: input.variantId,
        patchId: input.patchId,
      });
    }

    return {
      gate: 'approval',
      variantId: input.variantId,
      passed: true,
      reason: `approved by ${resolved.decidedBy ?? 'human'}${resolved.rationale ? `: ${resolved.rationale.slice(0, 300)}` : ''}`,
      details: { patchId: input.patchId, risk: input.risk, approvalId: resolved.id },
      decidedAt: resolved.resolvedAt ?? Date.now(),
      approvalId: resolved.id,
    };
  }

  /** Wrap a thrown ApprovalRequiredError into an auditable rejection decision. */
  static rejectionFrom(err: ApprovalRequiredError, variantId: string): GateDecision {
    return {
      gate: 'approval',
      variantId,
      passed: false,
      reason: `HITL approval not granted: approval ${err.approvalId} state '${err.state}'`,
      details: { approvalId: err.approvalId, state: err.state },
      decidedAt: Date.now(),
    };
  }
}
