import {
  engineError,
  err,
  ErrorCode,
  makeId,
  ok,
  type ApprovalId,
  type EpochMs,
  type RiskLevelValue,
  type Result,
  type TimeInterval,
  RiskLevel,
} from '../../../kernel/src/foundation.js';

/** Verdict issued by the gate for one step. */
export interface GateVerdict {
  readonly allowed: boolean;
  readonly escalated: boolean;
  readonly reason: string;
  readonly riskLevel: RiskLevelValue;
  readonly approvalId: ApprovalId | null;
}

/** The decision a human made on an escalation. */
export interface GateDecision {
  readonly approvalId: ApprovalId;
  readonly approved: boolean;
  readonly decidedAt: EpochMs;
  /** When approved, optionally remember the rule for similar future steps. */
  readonly rememberRule?: string;
}

/** Rules the gate consults. */
export interface GatePolicy {
  /** Above this risk, always escalate. */
  readonly escalateAbove: RiskLevelValue;
  /** Action kinds that are always allowed (pure reads). */
  readonly alwaysAllow: ReadonlySet<string>;
  /** Action kinds that are always denied. */
  readonly alwaysDeny: ReadonlySet<string>;
  /** Auto-approvals remaining today. */
  autoAllowanceRemaining(): number;
  /** Record that an auto-approval was consumed. */
  consumeAutoApproval(): void;
  /** Check a learned rule for an action kind. */
  learnedRuleFor(actionKind: string): 'allow' | 'deny' | 'escalate' | null;
}

/** A pending escalation. */
export interface PendingApproval {
  readonly id: ApprovalId;
  readonly actionKind: string;
  readonly summary: string;
  readonly riskLevel: RiskLevelValue;
  readonly createdAt: EpochMs;
}

/** Statistics for the gate. */
export interface GateStats {
  readonly allowed: number;
  readonly denied: number;
  readonly escalated: number;
  readonly autoApproved: number;
  readonly pending: number;
}

/**
 * PermissionGate: the single choke point for side effects.
 */
export class PermissionGate {
  private readonly pending = new Map<ApprovalId, PendingApproval>();
  private readonly decisions = new Map<ApprovalId, GateDecision>();
  private readonly learnedRules = new Map<string, 'allow' | 'deny' | 'escalate'>();
  private stats: GateStats = {
    allowed: 0,
    denied: 0,
    escalated: 0,
    autoApproved: 0,
    pending: 0,
  };

  constructor(private policy: GatePolicy) {}

  /** Evaluate a step against policy. */
  evaluate(input: {
    actionKind: string;
    summary: string;
    riskLevel: RiskLevelValue;
    quietHours?: TimeInterval | null;
  }): GateVerdict {
    const { actionKind, summary, riskLevel } = input;

    if (this.policy.alwaysDeny.has(actionKind)) {
      this.stats = { ...this.stats, denied: this.stats.denied + 1 };
      return {
        allowed: false,
        escalated: false,
        reason: `action kind "${actionKind}" is denied by policy`,
        riskLevel,
        approvalId: null,
      };
    }

    if (this.policy.alwaysAllow.has(actionKind) && riskLevel <= RiskLevel.Low) {
      this.stats = { ...this.stats, allowed: this.stats.allowed + 1 };
      return {
        allowed: true,
        escalated: false,
        reason: 'read-only action within policy',
        riskLevel,
        approvalId: null,
      };
    }

    const learned = this.policy.learnedRuleFor(actionKind) ?? this.learnedRules.get(actionKind) ?? null;
    if (learned === 'deny') {
      this.stats = { ...this.stats, denied: this.stats.denied + 1 };
      return {
        allowed: false,
        escalated: false,
        reason: `learned rule denies "${actionKind}"`,
        riskLevel,
        approvalId: null,
      };
    }
    if (learned === 'allow' && riskLevel <= RiskLevel.Medium) {
      this.stats = { ...this.stats, allowed: this.stats.allowed + 1 };
      return {
        allowed: true,
        escalated: false,
        reason: `learned rule allows "${actionKind}"`,
        riskLevel,
        approvalId: null,
      };
    }

    if (riskLevel >= this.policy.escalateAbove) {
      const approval = this.escalate(actionKind, summary, riskLevel);
      return {
        allowed: false,
        escalated: true,
        reason: `risk level ${riskLevel} exceeds auto ceiling; escalated to user`,
        riskLevel,
        approvalId: approval.id,
      };
    }

    if (this.policy.autoAllowanceRemaining() > 0) {
      this.policy.consumeAutoApproval();
      this.stats = {
        ...this.stats,
        allowed: this.stats.allowed + 1,
        autoApproved: this.stats.autoApproved + 1,
      };
      return {
        allowed: true,
        escalated: false,
        reason: 'within daily auto-approval budget',
        riskLevel,
        approvalId: null,
      };
    }

    const approval = this.escalate(actionKind, summary, riskLevel);
    return {
      allowed: false,
      escalated: true,
      reason: 'daily auto-approval budget exhausted',
      riskLevel,
      approvalId: approval.id,
    };
  }

  /** Create an escalation. */
  private escalate(actionKind: string, summary: string, riskLevel: RiskLevelValue): PendingApproval {
    const approval: PendingApproval = {
      id: makeId('appr') as ApprovalId,
      actionKind,
      summary,
      riskLevel,
      createdAt: Date.now(),
    };
    this.pending.set(approval.id, approval);
    this.stats = { ...this.stats, escalated: this.stats.escalated + 1, pending: this.pending.size };
    return approval;
  }

  /** List pending approvals, oldest first. */
  pendingApprovals(): readonly PendingApproval[] {
    return [...this.pending.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Submit a human decision. */
  decide(decision: GateDecision): Result<GateVerdict> {
    const approval = this.pending.get(decision.approvalId);
    if (!approval) {
      return err(engineError('gate', ErrorCode.NotFound, 'unknown approval id'));
    }
    this.pending.delete(decision.approvalId);
    this.decisions.set(decision.approvalId, decision);
    this.stats = { ...this.stats, pending: this.pending.size };

    if (decision.rememberRule) {
      this.learnedRules.set(approval.actionKind, decision.approved ? 'allow' : 'deny');
    }

    this.stats = {
      ...this.stats,
      allowed: decision.approved ? this.stats.allowed + 1 : this.stats.allowed,
      denied: decision.approved ? this.stats.denied : this.stats.denied + 1,
    };

    return ok({
      allowed: decision.approved,
      escalated: false,
      reason: decision.approved
        ? 'user approved this action'
        : 'user rejected this action',
      riskLevel: approval.riskLevel,
      approvalId: approval.id,
    });
  }

  /** Expire stale pending approvals. */
  expireOlderThan(ms: number): number {
    const cutoff = Date.now() - ms;
    let expired = 0;
    for (const [id, approval] of this.pending) {
      if (approval.createdAt < cutoff) {
        this.pending.delete(id);
        expired++;
      }
    }
    this.stats = { ...this.stats, pending: this.pending.size };
    return expired;
  }

  /** Snapshot statistics. */
  statistics(): GateStats {
    return { ...this.stats, pending: this.pending.size };
  }

  /** Teach the gate a rule directly (used by the evolve engine). */
  teach(actionKind: string, rule: 'allow' | 'deny' | 'escalate'): void {
    this.learnedRules.set(actionKind, rule);
  }

  /** All learned rules (for the review queue). */
  rules(): ReadonlyMap<string, 'allow' | 'deny' | 'escalate'> {
    return this.learnedRules;
  }
}

/**
 * Default policy implementation backed by plain counters. Hosts with a
 * database wire the counters to storage.
 */
export class CounterGatePolicy implements GatePolicy {
  readonly escalateAbove: RiskLevelValue;
  readonly alwaysAllow: ReadonlySet<string>;
  readonly alwaysDeny: ReadonlySet<string>;
  private remaining: number;
  private readonly dailyBudget: number;
  private readonly learned = new Map<string, 'allow' | 'deny' | 'escalate'>();

  constructor(options?: {
    escalateAbove?: RiskLevelValue;
    dailyBudget?: number;
    alwaysAllow?: readonly string[];
    alwaysDeny?: readonly string[];
  }) {
    this.escalateAbove = options?.escalateAbove ?? RiskLevel.Medium;
    this.dailyBudget = options?.dailyBudget ?? 40;
    this.remaining = this.dailyBudget;
    this.alwaysAllow = new Set(options?.alwaysAllow ?? ['read', 'search', 'summarize', 'recall']);
    this.alwaysDeny = new Set(options?.alwaysDeny ?? ['delete_account', 'transfer_funds', 'send_private_data']);
  }

  autoAllowanceRemaining(): number {
    return this.remaining;
  }

  consumeAutoApproval(): void {
    this.remaining = Math.max(0, this.remaining - 1);
  }

  learnedRuleFor(actionKind: string): 'allow' | 'deny' | 'escalate' | null {
    return this.learned.get(actionKind) ?? null;
  }

  /** Reset the daily budget (called at local midnight). */
  resetDaily(): void {
    this.remaining = this.dailyBudget;
  }

  /** Teach a rule. */
  teach(actionKind: string, rule: 'allow' | 'deny' | 'escalate'): void {
    this.learned.set(actionKind, rule);
  }
}
