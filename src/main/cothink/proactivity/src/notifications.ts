/**
 * Notification decision persistence (blueprint §11.4).
 *
 * Every candidate records: its id, the evaluated policy version, the selected
 * channel, reason codes, the source revisions the decision was based on, its
 * expiry, and the budget it consumed. Freshness is rechecked at delivery
 * time: a proposal generated before a meeting was canceled must not still
 * notify afterward. A notification click opens a review; it never approves an
 * external action.
 */

import { workspaceId, type NotificationChannel, type NotificationDecision } from "@co-think/contracts";
import type { NotificationDecisionRepository } from "@co-think/storage";
import type { HardRuleResult } from "./utility.js";

export interface NotificationOptions {
  readonly decisions: NotificationDecisionRepository;
  /** Monotonic policy version; changes whenever the policy is edited. */
  readonly policyVersion: string;
}

/** The freshness recheck is injected so delivery never guesses. */
export interface FreshnessChecker {
  /**
   * Is this proposal still worth delivering? Implementations compare source
   * revisions and expiry against the world as it is *now*.
   */
  isFresh(opportunityId: string, sourceRevisions: readonly string[], expiresAt: string | null, now: string): boolean;
}

export interface RecordDecisionInput {
  readonly opportunityId: string;
  readonly channel: NotificationChannel;
  readonly hardRule: HardRuleResult;
  readonly sourceRevisions?: readonly string[];
  readonly expiresAt?: string | null;
  readonly budgetConsumed?: number;
  readonly now: string;
}

/** Map a hard-rule verdict onto a persisted decision kind. */
function decisionFor(verdict: HardRuleResult["verdict"]): NotificationDecision["decision"] {
  switch (verdict) {
    case "proceed":
      return "surface";
    case "defer":
      return "defer";
    case "batch":
      return "batch";
    case "discard":
    case "reject":
      return "suppress";
  }
}

export class NotificationRecorder {
  private readonly decisions: NotificationDecisionRepository;
  private readonly policyVersion: string;

  constructor(options: NotificationOptions) {
    this.decisions = options.decisions;
    this.policyVersion = options.policyVersion;
  }

  record(input: RecordDecisionInput): NotificationDecision {
    const decision: NotificationDecision = {
      id: workspaceId("ntf"),
      opportunityId: input.opportunityId,
      policyVersion: this.policyVersion,
      channel: input.channel,
      decision: decisionFor(input.hardRule.verdict),
      reasonCodes: [...input.hardRule.reasonCodes],
      sourceRevisions: [...(input.sourceRevisions ?? [])],
      expiresAt: input.expiresAt ?? null,
      budgetConsumed: input.budgetConsumed ?? 0,
      decidedAt: input.now,
      deliveredAt: null,
      freshAtDelivery: null,
    };
    this.decisions.record(decision);
    return decision;
  }

  /**
   * Deliver a pending decision after rechecking freshness. A stale proposal
   * is marked not-fresh and dropped: it never notifies after its world moved.
   */
  deliver(decisionId: string, checker: FreshnessChecker, now: string): { delivered: boolean; fresh: boolean } {
    const pending = this.decisions.pendingDelivery(1000).find((entry) => entry.id === decisionId);
    if (pending === undefined) {
      return { delivered: false, fresh: false };
    }
    const fresh = checker.isFresh(pending.opportunityId, pending.sourceRevisions, pending.expiresAt, now);
    this.decisions.markDelivered(pending.id, now, fresh);
    return { delivered: fresh, fresh };
  }

  pendingDelivery(limit = 100): readonly NotificationDecision[] {
    return this.decisions.pendingDelivery(limit);
  }

  /** Recent decisions of every kind, for the explainable-notifications ledger. */
  recent(since: string, limit = 100): readonly NotificationDecision[] {
    return this.decisions.recent(since, limit);
  }

  latestFor(opportunityId: string): NotificationDecision | null {
    return this.decisions.latestFor(opportunityId);
  }
}
