/**
 * Human-in-the-loop approval manager: lifecycle requested → approved /
 * rejected / expired, timeout/expiry handling, risk-based routing, audit
 * integration, and notification via the ApprovalNotifier port. Expiry is
 * enforced lazily (on read/decision) AND via the explicit expireOverdue sweep
 * so tests and production sweeps share one code path.
 */
import { makeApproval, type Approval, type ApprovalSchema } from '../../core/types/index.js';
import { ApprovalStateError } from '../errors.js';
import type { ApprovalNotifier, SafetyClock } from '../ports.js';
import { RiskScorer, scoreToLevel, type RiskAssessment, type RiskLevel } from './risk.js';

/** Approval storage port (implemented by JSONL store in infra). */
export interface ApprovalRecordStore {
  create(approval: Approval): Promise<void>;
  get(approvalId: string): Promise<Approval | null>;
  listPending(): Promise<Approval[]>;
  update(approval: Approval): Promise<void>;
}

/** In-memory approval store. */
export class MemoryApprovalStore implements ApprovalRecordStore {
  private readonly m = new Map<string, Approval>();
  async create(approval: Approval): Promise<void> {
    this.m.set(approval.id, approval);
  }
  async get(approvalId: string): Promise<Approval | null> {
    return this.m.get(approvalId) ?? null;
  }
  async listPending(): Promise<Approval[]> {
    return [...this.m.values()].filter((a) => a.status === 'pending').sort((a, b) => a.requestedAt - b.requestedAt);
  }
  async update(approval: Approval): Promise<void> {
    this.m.set(approval.id, approval);
  }
}

/** Routing decision made when an action requests approval. */
export interface ApprovalRouting {
  /** 'auto' = low risk auto-approved, no human needed. */
  route: 'auto' | 'single' | 'quorum';
  assessment: RiskAssessment;
  approval: Approval | null;
}

export interface ApprovalManagerOptions {
  /** Default timeout for pending approvals (ms). */
  defaultTimeoutMs: number;
  /** Auto-approve risk level ceiling ('low' by default; 'medium' allows auto). */
  autoApproveLevel?: RiskLevel;
  /** Per-subject-kind quorum overrides. */
  quorumByKind?: Partial<Record<Approval['subject']['kind'], number>>;
  /** Default quorum (1). */
  quorum?: number;
}

export interface ApprovalRequestInput {
  traceId: string;
  kind: Approval['subject']['kind'];
  refId: string;
  summary: string;
  /** Risk scoring inputs (see RiskScorer). */
  riskInputs: Parameters<RiskScorer['score']>[0];
  reason: string;
  /** Per-request timeout override. */
  timeoutMs?: number;
}

/**
 * ApprovalManager — the HITL front door. Every high-risk action enters
 * through request(); only a returned approval with status 'approved' (and
 * unexpired) may proceed.
 */
export class ApprovalManager {
  private readonly riskScorer = new RiskScorer();
  private readonly collected = new Map<string, Array<{ approver: string; approve: boolean; at: number; rationale?: string }>>();
  /** Per-approval tail of the decision chain (see serializeDecision). */
  private readonly decisionChains = new Map<string, Promise<void>>();

  constructor(
    private readonly store: ApprovalRecordStore,
    private readonly clock: SafetyClock,
    private readonly notifier: ApprovalNotifier,
    private readonly opts: ApprovalManagerOptions,
    /** Audit sink: appended for every lifecycle transition. */
    private readonly audit?: (event: { kind: 'approval-request' | 'approval-decision' | 'approval-expired'; approvalId: string; detail: Record<string, unknown> }) => Promise<void>,
  ) {}

  /**
   * Request approval for an action. Low-risk actions are auto-approved with
   * a synthetic approval record (still audited); others create a pending
   * approval and notify.
   */
  async request(input: ApprovalRequestInput): Promise<ApprovalRouting> {
    const now = this.clock.now();
    const assessment = this.riskScorer.score(input.riskInputs);
    const riskLevel = scoreToLevel(assessment.score);
    const autoLevel = this.opts.autoApproveLevel ?? 'low';
    const order: RiskLevel[] = ['low', 'medium', 'high', 'critical'];
    const quorum = this.opts.quorumByKind?.[input.kind] ?? this.opts.quorum ?? 1;

    const approval = makeApproval({
      id: `apr-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      traceId: input.traceId,
      subject: { kind: input.kind, refId: input.refId, summary: input.summary, risk: riskLevel },
      reason: input.reason,
      now,
      timeoutMs: input.timeoutMs ?? this.opts.defaultTimeoutMs,
    });

    if (order.indexOf(riskLevel) <= order.indexOf(autoLevel) && assessment.autoApprovable && quorum === 1) {
      const resolved: Approval = { ...approval, status: 'approved', resolvedAt: now, decidedBy: 'system:auto-approve', rationale: 'low-risk auto-approval' };
      await this.store.create(resolved);
      await this.audit?.({ kind: 'approval-decision', approvalId: resolved.id, detail: { auto: true, risk: riskLevel } });
      return { route: 'auto', assessment, approval: resolved };
    }

    await this.store.create(approval);
    await this.audit?.({ kind: 'approval-request', approvalId: approval.id, detail: { risk: riskLevel, kind: input.kind } });
    await this.notifier.notify({
      approvalId: approval.id,
      traceId: input.traceId,
      summary: input.summary,
      risk: riskLevel,
      reason: input.reason,
      expiresAt: approval.expiresAt,
    }).catch(() => undefined); // notification failure must not block the flow
    this.collected.set(approval.id, []);
    return { route: quorum > 1 ? 'quorum' : 'single', assessment, approval };
  }

  /**
   * Record a human decision. Enforces expiry and double-decision guards.
   *
   * Decisions for one approval are serialized: each call waits for the
   * previous one to settle. Without that, two concurrent decisions both read
   * the same `pending` record, both pass the state guard, and the second
   * `store.update` silently overwrites the first terminal verdict (an
   * approval overwriting a rejection). The chain is per approval id, so
   * unrelated approvals still decide in parallel.
   */
  async decide(approvalId: string, approver: string, approve: boolean, rationale?: string): Promise<Approval> {
    return this.serializeDecision(approvalId, () => this.decideNow(approvalId, approver, approve, rationale));
  }

  /** The decision body; only ever runs under the per-approval lock. */
  private async decideNow(approvalId: string, approver: string, approve: boolean, rationale?: string): Promise<Approval> {
    const now = this.clock.now();
    const approval = await this.getOrThrow(approvalId);
    if (approval.status !== 'pending') {
      throw new ApprovalStateError(`approval '${approvalId}' is already ${approval.status}`, { approvalId, status: approval.status });
    }
    if (now > approval.expiresAt) {
      const expired = await this.expire(approval);
      throw new ApprovalStateError(`approval '${approvalId}' expired at ${expired.expiresAt}`, { approvalId });
    }
    const votes = this.collected.get(approvalId) ?? [];
    if (votes.some((v) => v.approver === approver)) {
      throw new ApprovalStateError(`approver '${approver}' already voted on '${approvalId}'`, { approvalId, approver });
    }
    votes.push({ approver, approve, at: now, rationale });
    this.collected.set(approvalId, votes);

    const needed = this.quorumFor(approval);
    const approvals = votes.filter((v) => v.approve).length;
    const rejections = votes.filter((v) => !v.approve).length;
    // Any rejection blocks; otherwise approval requires quorum approvals.
    const resolved = rejections > 0 ? 'rejected' : approvals >= needed ? 'approved' : null;
    if (resolved === null) {
      await this.audit?.({ kind: 'approval-decision', approvalId, detail: { partial: true, approvals, needed } });
      return approval; // still pending
    }
    const updated: Approval = { ...approval, status: resolved, resolvedAt: now, decidedBy: approver, rationale };
    await this.store.update(updated);
    this.collected.delete(approvalId);
    await this.audit?.({ kind: 'approval-decision', approvalId, detail: { status: resolved, decidedBy: approver } });
    await this.notifier.notifyResolved({ approvalId, status: resolved, decidedBy: approver }).catch(() => undefined);
    return updated;
  }

  /**
   * Run `task` after every earlier task for the same approval id settled
   * (success or failure). The map holds only the tail promise; it is dropped
   * once the tail is reached so ids do not accumulate.
   */
  private serializeDecision<T>(approvalId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.decisionChains.get(approvalId) ?? Promise.resolve();
    const result = previous.then(task, task);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.decisionChains.set(approvalId, tail);
    void tail.then(() => {
      if (this.decisionChains.get(approvalId) === tail) this.decisionChains.delete(approvalId);
    });
    return result;
  }

  /** Expire a single approval (idempotent). */
  async expire(approval: Approval): Promise<Approval> {
    if (approval.status !== 'pending') return approval;
    const expired: Approval = { ...approval, status: 'expired', resolvedAt: this.clock.now() };
    await this.store.update(expired);
    this.collected.delete(expired.id);
    await this.audit?.({ kind: 'approval-expired', approvalId: expired.id, detail: { expiredAt: expired.resolvedAt } });
    await this.notifier.notifyResolved({ approvalId: expired.id, status: 'expired' }).catch(() => undefined);
    return expired;
  }

  /** Sweep all overdue pending approvals; returns expired ids. */
  async expireOverdue(): Promise<string[]> {
    const now = this.clock.now();
    const pending = await this.store.listPending();
    const expired: string[] = [];
    for (const a of pending) {
      if (now > a.expiresAt) {
        await this.expire(a);
        expired.push(a.id);
      }
    }
    return expired;
  }

  /**
   * Check whether an approval permits proceeding: must exist, be approved,
   * and not be expired at decision time (expiry re-checked here — an approval
   * that lapsed between decision and use is invalid).
   */
  async checkUsable(approvalId: string): Promise<{ usable: boolean; approval: Approval | null; reason?: string }> {
    const approval = await this.store.get(approvalId);
    if (!approval) return { usable: false, approval: null, reason: 'unknown approval' };
    if (approval.status === 'pending' && this.clock.now() > approval.expiresAt) {
      const expired = await this.expire(approval);
      return { usable: false, approval: expired, reason: 'expired while pending' };
    }
    if (approval.status !== 'approved') return { usable: false, approval, reason: `status ${approval.status}` };
    if (this.clock.now() > approval.expiresAt) return { usable: false, approval, reason: 'approval lapsed' };
    return { usable: true, approval };
  }

  /** Quorum required for an approval (by subject kind). */
  private quorumFor(approval: Approval): number {
    return this.opts.quorumByKind?.[approval.subject.kind] ?? this.opts.quorum ?? 1;
  }

  private async getOrThrow(approvalId: string): Promise<Approval> {
    const approval = await this.store.get(approvalId);
    if (!approval) throw new ApprovalStateError(`unknown approval '${approvalId}'`, { approvalId });
    return approval;
  }
}

// Re-export for consumers typing against the schema-derived shape.
export type { ApprovalSchema };
