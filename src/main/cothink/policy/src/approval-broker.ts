/**
 * Approval broker (blueprint §5.3, CW-011).
 *
 * Approval binds to one immutable action digest. Any change of target or
 * payload produces a different digest and invalidates the approval. Approval
 * consumption is guarded by compare-and-set semantics; consuming an approval
 * never proves the remote action happened — it only authorizes one attempt.
 */

import {
  CoWorkError,
  digestEquals,
  nowIso,
  addSeconds,
  isExpired,
  asApprovalId,
  newApprovalId,
  type ApprovalRecord,
  type IsoTimestamp,
  type RiskClass,
} from "@co-think/contracts";

export class ApprovalError extends CoWorkError {
  constructor(
    code:
      | "policy/approval-missing"
      | "policy/approval-expired"
      | "policy/approval-consumed"
      | "policy/approval-mismatch"
      | "common/invalid-state",
    message: string,
    userSafeMessage: string,
  ) {
    super({ code, message, userSafeMessage });
    this.name = "ApprovalError";
  }
}

export interface ApprovalStore {
  put(record: ApprovalRecord): void;
  get(approvalId: string): ApprovalRecord | null;
  getByAction(actionId: string): ApprovalRecord | null;
  listPending(now: IsoTimestamp): readonly ApprovalRecord[];
  listForRun(runId: string): readonly ApprovalRecord[];
  listAll(): readonly ApprovalRecord[];
}

export class MemoryApprovalStore implements ApprovalStore {
  private readonly records = new Map<string, ApprovalRecord>();

  put(record: ApprovalRecord): void {
    this.records.set(record.id, record);
  }

  get(approvalId: string): ApprovalRecord | null {
    return this.records.get(approvalId) ?? null;
  }

  getByAction(actionId: string): ApprovalRecord | null {
    for (const record of this.records.values()) {
      if (record.actionId === actionId) {
        return record;
      }
    }
    return null;
  }

  listPending(now: IsoTimestamp): readonly ApprovalRecord[] {
    return [...this.records.values()]
      .filter((record) => record.decision === "pending" && !isExpired(record.expiresAt, now))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  listForRun(runId: string): readonly ApprovalRecord[] {
    return [...this.records.values()]
      .filter((record) => record.runId === runId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  listAll(): readonly ApprovalRecord[] {
    return [...this.records.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
}

export interface ApprovalRequestInput {
  readonly runId: string;
  readonly actionId: string;
  readonly actionDigest: string;
  readonly verb: string;
  readonly targetSummary: string;
  readonly contentPreview: string | null;
  readonly diffPreview: string | null;
  readonly risk: RiskClass;
  readonly reversible: boolean;
  readonly sourceStepId: string;
  readonly sourceToolId: string;
  readonly ttlSeconds: number;
}

export type ApprovalDecisionInput = "approved" | "rejected";
export type RememberScope = "none" | "this-run" | "this-root";

export class ApprovalBroker {
  private readonly store: ApprovalStore;
  private readonly policyVersion: number;
  private expiryHandler: ((record: ApprovalRecord) => void) | null = null;

  constructor(store: ApprovalStore, policyVersion: number) {
    this.store = store;
    this.policyVersion = policyVersion;
  }

  /** The coordinator uses this to settle runs when a pending approval expires. */
  onExpiry(handler: (record: ApprovalRecord) => void): void {
    this.expiryHandler = handler;
  }

  /** Create a pending approval bound to the exact digest. */
  request(input: ApprovalRequestInput, now: IsoTimestamp): ApprovalRecord {
    const existing = this.store.getByAction(input.actionId);
    if (existing !== null && existing.decision === "pending" && existing.actionDigest === input.actionDigest) {
      return existing;
    }
    const record: ApprovalRecord = {
      id: asApprovalId(newApprovalId()),
      runId: input.runId,
      actionId: input.actionId,
      actionDigest: input.actionDigest,
      verb: input.verb,
      targetSummary: input.targetSummary,
      contentPreview: input.contentPreview,
      diffPreview: input.diffPreview,
      risk: input.risk,
      reversible: input.reversible,
      decision: "pending",
      policyVersion: this.policyVersion,
      createdAt: now,
      expiresAt: addSeconds(now, input.ttlSeconds),
      decidedAt: null,
      consumedAt: null,
      rememberScope: "none",
      feedback: null,
    };
    this.store.put(record);
    return record;
  }

  decide(
    approvalId: string,
    decision: ApprovalDecisionInput,
    now: IsoTimestamp,
    options: { feedback?: string | null; rememberScope?: RememberScope } = {},
  ): ApprovalRecord {
    const record = this.requireRecord(approvalId);
    if (record.decision !== "pending") {
      throw new ApprovalError(
        "common/invalid-state",
        `approval ${record.id} already decided (${record.decision})`,
        "That approval was already handled.",
      );
    }
    if (isExpired(record.expiresAt, now)) {
      this.markExpired(record, now);
      throw new ApprovalError("policy/approval-expired", "approval expired before decision", "That approval expired. Please review the action again.");
    }
    const updated: ApprovalRecord = {
      ...record,
      decision,
      decidedAt: now,
      feedback: options.feedback ?? null,
      rememberScope: options.rememberScope ?? "none",
    };
    this.store.put(updated);
    return updated;
  }

  /**
   * Compare-and-set consumption: succeeds exactly once, only for an approved,
   * unexpired approval whose digest matches the action about to run.
   */
  consume(approvalId: string, actionId: string, actionDigest: string, now: IsoTimestamp): ApprovalRecord {
    const record = this.requireRecord(approvalId);
    if (record.actionId !== actionId) {
      throw new ApprovalError("policy/approval-mismatch", "approval bound to a different action", "This approval belongs to a different action.");
    }
    if (!digestEquals(record.actionDigest, actionDigest)) {
      throw new ApprovalError(
        "policy/approval-mismatch",
        "action digest changed after approval",
        "The action changed since it was approved. Please review it again.",
      );
    }
    if (record.decision === "pending") {
      throw new ApprovalError("policy/approval-missing", "approval not decided yet", "This action has not been approved yet.");
    }
    if (record.decision === "expired") {
      throw new ApprovalError("policy/approval-expired", "approval expired", "That approval expired. Please review the action again.");
    }
    if (record.decision !== "approved") {
      throw new ApprovalError("policy/approval-missing", `approval decision is ${record.decision}`, "This action was not approved.");
    }
    if (record.consumedAt !== null) {
      throw new ApprovalError("policy/approval-consumed", "approval already consumed", "This approval was already used. Actions need a fresh review after changes.");
    }
    if (isExpired(record.expiresAt, now)) {
      this.markExpired(record, now);
      throw new ApprovalError("policy/approval-expired", "approval expired", "That approval expired. Please review the action again.");
    }
    const consumed: ApprovalRecord = { ...record, decision: "consumed", consumedAt: now };
    this.store.put(consumed);
    return consumed;
  }

  /** Digest changed after approval: invalidate deterministically. */
  invalidateForDigestChange(actionId: string, newDigest: string, now: IsoTimestamp): ApprovalRecord | null {
    const record = this.store.getByAction(actionId);
    if (record === null) {
      return null;
    }
    if (digestEquals(record.actionDigest, newDigest)) {
      return record;
    }
    if (record.decision === "pending") {
      const expired: ApprovalRecord = { ...record, decision: "expired", decidedAt: now, feedback: "action changed after request" };
      this.store.put(expired);
      return expired;
    }
    return record;
  }

  /** Expire sweep used at startup and before presenting pending lists. */
  sweepExpired(now: IsoTimestamp): readonly ApprovalRecord[] {
    const expired: ApprovalRecord[] = [];
    for (const record of this.store.listAll()) {
      if (record.decision === "pending" && isExpired(record.expiresAt, now)) {
        expired.push(this.markExpired(record, now));
      }
    }
    return expired;
  }

  pending(now: IsoTimestamp): readonly ApprovalRecord[] {
    this.sweepExpired(now);
    return this.store.listPending(now);
  }

  pendingForRun(runId: string, now: IsoTimestamp): readonly ApprovalRecord[] {
    this.sweepExpired(now);
    return this.store.listForRun(runId).filter(
      (record) => record.decision === "pending" && !isExpired(record.expiresAt, now),
    );
  }

  get(approvalId: string): ApprovalRecord | null {
    return this.store.get(approvalId);
  }

  private requireRecord(approvalId: string): ApprovalRecord {
    const record = this.store.get(approvalId);
    if (record === null) {
      throw new ApprovalError("policy/approval-missing", `unknown approval ${approvalId.slice(0, 8)}`, "That approval no longer exists.");
    }
    return record;
  }

  private markExpired(record: ApprovalRecord, now: IsoTimestamp): ApprovalRecord {
    const expired: ApprovalRecord = { ...record, decision: "expired", decidedAt: record.decidedAt ?? now };
    this.store.put(expired);
    this.expiryHandler?.(expired);
    return expired;
  }
}
