/**
 * Retention: the rules that decide what the vault keeps, for how long, and
 * what it refuses to keep at all.
 *
 * Learning is off until the user enables it. Session-only mode keeps context
 * in memory for exactly one session and writes nothing durable. Inferred
 * claims age out on a TTL; untrusted claims that were never reviewed age out
 * faster. Export is the user's right: the whole vault or one subject, with
 * provenance, in plain JSON.
 */

import {
  KnowledgeExportSchema,
  KnowledgeRetentionPolicySchema,
  workspaceId,
  type ContextClaim,
  type KnowledgeExport,
  type KnowledgeRetentionPolicy,
} from "@co-think/contracts";
import type { ClaimRepository } from "@co-think/storage";

export interface RetentionOptions {
  readonly repository: ClaimRepository;
  readonly policy?: Partial<KnowledgeRetentionPolicy>;
}

export interface SweepResult {
  readonly expired: number;
  readonly unreviewDropped: number;
  readonly evicted: number;
}

export interface SessionScope {
  readonly id: string;
  /** Claims held for this session; never written to the database. */
  readonly claims: ContextClaim[];
}

const DAY_MS = 86_400_000;

export class RetentionEngine {
  readonly policy: KnowledgeRetentionPolicy;
  private readonly repository: ClaimRepository;
  private readonly sessions = new Map<string, SessionScope>();

  constructor(options: RetentionOptions) {
    this.repository = options.repository;
    this.policy = KnowledgeRetentionPolicySchema.parse({ ...options.policy });
  }

  /** The write gate for persistence. Learning off means model-generated learning only is blocked. */
  mayPersist(trust: ContextClaim["trust"]): boolean {
    if (this.policy.sessionOnly) return false;
    // Untrusted claims persist quarantined: holding them for review is the
    // point of the review queue. Only inferred (model-learned) claims need
    // the user to have turned learning on.
    if (trust === "inferred" && !this.policy.learningEnabled) return false;
    return true;
  }

  /**
   * Hold a claim for one session only. It participates in retrieval until the
   * session ends, then vanishes without ever touching the database.
   */
  holdForSession(claim: ContextClaim): void {
    const scope = this.sessions.get(claim.sessionId ?? "");
    if (scope === undefined) return;
    scope.claims.push(claim);
  }

  openSession(id: string): SessionScope {
    const existing = this.sessions.get(id);
    if (existing !== undefined) return existing;
    const scope: SessionScope = { id, claims: [] };
    this.sessions.set(id, scope);
    return scope;
  }

  /** End a session: its claims cease to exist. Returns how many were dropped. */
  closeSession(id: string): number {
    const scope = this.sessions.get(id);
    if (scope === undefined) return 0;
    const dropped = scope.claims.length;
    this.sessions.delete(id);
    return dropped;
  }

  /** Claims still held for a session, for retrieval to merge in. */
  sessionClaims(sessionId: string | null): readonly ContextClaim[] {
    if (sessionId === null) return [];
    return this.sessions.get(sessionId)?.claims ?? [];
  }

  /**
   * One retention sweep: expire by TTL, drop never-reviewed untrusted claims
   * past the review window, and evict the lowest-value claims when the vault
   * is over budget. Pinned claims are never evicted by the budget.
   */
  sweep(now: string): SweepResult {
    const expired = this.repository.expireBefore(now);

    const horizon = new Date(Date.parse(now) - this.policy.untrustedReviewDays * DAY_MS).toISOString();
    let unreviewDropped = 0;
    for (const claim of this.repository.list({ includeQuarantined: true, limit: 5000 })) {
      if (claim.trust !== "untrusted" || claim.status !== "quarantined") continue;
      if (claim.createdAt <= horizon) {
        this.repository.setStatus(claim.id, "forgotten", now);
        unreviewDropped += 1;
      }
    }

    let evicted = 0;
    const total = this.repository.countAll();
    if (total > this.policy.maxClaims) {
      const over = total - this.policy.maxClaims;
      const candidates = this.repository
        .list({ includeQuarantined: true, limit: 5000 })
        .filter((claim) => !claim.pinned && claim.trust !== "user-stated" && claim.status !== "forgotten")
        .sort(
          (a, b) =>
            a.confidence - b.confidence ||
            (a.lastUsedAt ?? a.createdAt).localeCompare(b.lastUsedAt ?? b.createdAt) ||
            a.id.localeCompare(b.id),
        );
      for (const claim of candidates.slice(0, over)) {
        this.repository.setStatus(claim.id, "forgotten", now);
        evicted += 1;
      }
    }

    return { expired, unreviewDropped, evicted };
  }

  /** Export the vault or one subject. Forgotten claims are not exported. */
  export(now: string, sources: readonly import("@co-think/contracts").KnowledgeSource[], subject: string | null = null): KnowledgeExport {
    const claims = this.repository
      .list({ includeQuarantined: true, limit: 10_000 })
      .filter((claim) => claim.status !== "forgotten" && (subject === null || claim.subject === subject));
    return KnowledgeExportSchema.parse({
      exportedAt: now,
      claims,
      sources: sources.filter((source) =>
        claims.some((claim) => claim.source.id === source.id),
      ),
    });
  }

  /** Next review reminder for a claim, or null when none is scheduled. */
  reviewDueAt(claim: ContextClaim): string | null {
    if (claim.trust !== "inferred" && claim.trust !== "untrusted") return null;
    const base = Date.parse(claim.updatedAt);
    if (!Number.isFinite(base)) return null;
    const days = claim.trust === "untrusted" ? this.policy.untrustedReviewDays : this.policy.inferredTtlDays;
    return new Date(base + days * DAY_MS).toISOString();
  }

  /** A fresh id for a derived claim's derivation edge. */
  derivationId(): string {
    return workspaceId("deriv");
  }
}
