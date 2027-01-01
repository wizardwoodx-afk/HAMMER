/**
 * Context vault: the user-controlled memory store.
 *
 * Retrieval never returns quarantined or forgotten claims, claims from a
 * revoked source, or claims derived from either. Every returned claim keeps
 * its provenance, confidence, sensitivity, and trust label so the UI and the
 * model can cite it. The model may propose claims, but only the write gate in
 * trust.ts can activate them, only the review queue can promote a quarantined
 * claim, and only the retention policy decides what persists at all.
 */

import {
  workspaceId,
  type ContextClaim,
  type KnowledgeExport,
  type KnowledgeQuery,
  type KnowledgeSource,
  type KnowledgeRetentionPolicy,
  type WorkspaceProvenance,
} from "@co-think/contracts";
import type { ClaimRepository, DerivationRepository, KnowledgeSourceRepository, ReviewRepository } from "@co-think/storage";
import { evaluateClaim, type ClaimCandidate } from "./trust.js";
import { SourceRegistry, type RevokeSourceResult } from "./sources.js";
import { HashEmbedding, rankClaims, type ScoredClaim, type SemanticAdapter } from "./retrieval.js";
import { RetentionEngine } from "./retention.js";
import { ReviewQueue } from "./review.js";

export interface ContextVaultOptions {
  readonly repository: ClaimRepository;
  /** Default lifetime for inferred claims. */
  readonly inferredTtlDays?: number;
  /** Full retention policy; `inferredTtlDays` is the legacy spelling of its TTL field. */
  readonly policy?: Partial<KnowledgeRetentionPolicy>;
  readonly sources?: KnowledgeSourceRepository;
  readonly derivations?: DerivationRepository;
  readonly reviews?: ReviewRepository;
  /** Semantic channel of hybrid retrieval; defaults to the local hash embedder. */
  readonly adapter?: SemanticAdapter;
}

export interface AddClaimInput extends ClaimCandidate {
  readonly now: string;
  readonly sensitivity?: ContextClaim["sensitivity"];
  readonly pinned?: boolean;
  /** Set to hold this claim for one session only; it is never persisted. */
  readonly sessionId?: string | null;
  /** Set when this claim was derived from another claim, for revocation trails. */
  readonly derivedFrom?: string | null;
}

export interface AddClaimResult {
  readonly claim: ContextClaim;
  readonly activated: boolean;
  readonly reason: string;
  readonly superseded: readonly string[];
  /** True when the claim was held for a session instead of being persisted. */
  readonly sessionOnly: boolean;
}

export interface RetrievalResult {
  readonly claims: readonly ContextClaim[];
  readonly text: string;
  readonly citations: readonly WorkspaceProvenance[];
  readonly dropped: number;
}

export class ContextVault {
  private readonly repository: ClaimRepository;
  private readonly inferredTtlDays: number;
  readonly retention: RetentionEngine;
  readonly registry: SourceRegistry | null;
  readonly reviewQueue: ReviewQueue | null;
  private readonly adapter: SemanticAdapter;

  constructor(options: ContextVaultOptions) {
    this.repository = options.repository;
    this.inferredTtlDays = options.inferredTtlDays ?? options.policy?.inferredTtlDays ?? 90;
    this.retention = new RetentionEngine({
      repository: options.repository,
      policy: { inferredTtlDays: this.inferredTtlDays, ...options.policy },
    });
    this.registry =
      options.sources !== undefined && options.derivations !== undefined
        ? new SourceRegistry({ sources: options.sources, claims: options.repository, derivations: options.derivations })
        : null;
    this.reviewQueue =
      options.reviews !== undefined ? new ReviewQueue({ claims: options.repository, reviews: options.reviews }) : null;
    this.adapter = options.adapter ?? new HashEmbedding();
  }

  add(input: AddClaimInput): AddClaimResult {
    const gate = evaluateClaim(input);
    const sessionId = input.sessionId ?? null;

    // Session-scope claims skip persistence entirely but still pass the gate
    // so the caller learns whether the statement would have been acceptable.
    if (sessionId !== null || !this.retention.mayPersist(input.trust)) {
      const claim = this.buildClaim(input, gate, sessionId, input.now);
      if (sessionId !== null) {
        this.retention.openSession(sessionId);
        this.retention.holdForSession(claim);
      }
      return {
        claim,
        activated: false,
        reason: sessionId !== null ? "held for this session only" : `retention policy declines persistence: ${gate.reason}`,
        superseded: [],
        sessionOnly: sessionId !== null,
      };
    }

    const expiresAt =
      input.expiresAt !== undefined && input.expiresAt !== null
        ? input.expiresAt
        : input.trust === "inferred"
          ? new Date(Date.parse(input.now) + this.inferredTtlDays * 86_400_000).toISOString()
          : null;
    const id = workspaceId("claim");
    const claim: ContextClaim = {
      id,
      statement: input.statement.trim(),
      subject: input.subject.trim(),
      source: input.source,
      confidence: gate.confidence,
      trust: input.trust,
      status: gate.status,
      sensitivity: input.sensitivity ?? "normal",
      pinned: input.pinned ?? false,
      sessionId: null,
      tags: [...(input.tags ?? [])],
      createdAt: input.now,
      updatedAt: input.now,
      expiresAt,
      lastUsedAt: null,
      supersedesId: null,
    };
    this.repository.add(claim);

    if (input.derivedFrom !== undefined && input.derivedFrom !== null && this.registry !== null) {
      this.registry.recordDerivation(claim.id, input.derivedFrom, workspaceId("deriv"), input.now);
    }

    const superseded: string[] = [];
    if (gate.status === "active" && (input.trust === "user-stated" || input.trust === "verified")) {
      for (const existing of this.repository.search(input.subject, false, 50)) {
        if (existing.id === claim.id || existing.subject !== claim.subject) {
          continue;
        }
        if (existing.trust === "inferred" && normalized(existing.statement) !== normalized(claim.statement)) {
          this.repository.setStatus(existing.id, "expired", input.now);
          superseded.push(existing.id);
        }
      }
    }

    return {
      claim: this.repository.get(id) ?? claim,
      activated: gate.status === "active",
      reason: gate.reason,
      superseded,
      sessionOnly: false,
    };
  }

  retrieve(query: KnowledgeQuery, now: string, sessionId: string | null = null): RetrievalResult {
    this.repository.expireBefore(now);
    const all = [...this.candidatesFor(query), ...this.retention.sessionClaims(sessionId)];
    const ranked = rankClaims(all, { query, now, adapter: this.adapter }).filter((entry) =>
      this.isSurfacable(entry.claim),
    );

    const selected = ranked.slice(0, query.limit);
    for (const entry of selected) {
      if (entry.claim.sessionId === null) {
        this.repository.touch(entry.claim.id, now);
      }
    }

    const citations: WorkspaceProvenance[] = [];
    const lines: string[] = [];
    selected.forEach((entry, index) => {
      citations.push(entry.claim.source);
      lines.push(
        `[K${index + 1}] ${entry.claim.statement} (${entry.claim.trust}, confidence ${entry.claim.confidence.toFixed(2)}; source: ${entry.claim.source.label})`,
      );
    });

    return {
      claims: selected.map((entry) => entry.claim),
      text: lines.join("\n"),
      citations,
      dropped: Math.max(0, ranked.length - selected.length),
    };
  }

  forget(id: string, now: string): boolean {
    const claim = this.repository.get(id);
    if (claim === null) {
      return false;
    }
    this.repository.setStatus(id, "forgotten", now);
    return true;
  }

  quarantine(id: string, now: string): boolean {
    const claim = this.repository.get(id);
    if (claim === null || claim.status === "forgotten") {
      return false;
    }
    this.repository.setStatus(id, "quarantined", now);
    return true;
  }

  restore(id: string, now: string): boolean {
    const claim = this.repository.get(id);
    if (claim === null || claim.status !== "quarantined") {
      return false;
    }
    // A claim quarantined by a source revocation stays excluded until the
    // source itself is restored or the claim is reviewed.
    if (this.registry !== null && this.registry.isExcluded(claim) && claim.source.id.length > 0) {
      const source = this.registry.get(claim.source.id);
      if (source !== null && source.revokedAt !== null) {
        return false;
      }
    }
    this.repository.setStatus(id, "active", now);
    return true;
  }

  /** A user correction rewrites the statement; provenance is untouched. */
  correct(id: string, statement: string, now: string): boolean {
    const claim = this.repository.get(id);
    if (claim === null || claim.status === "forgotten") return false;
    const trimmed = statement.trim();
    if (trimmed.length < 8) return false;
    this.repository.updateStatement(id, trimmed, now);
    return true;
  }

  pin(id: string, pinned: boolean, now: string): boolean {
    const claim = this.repository.get(id);
    if (claim === null || claim.status === "forgotten") return false;
    this.repository.setPinned(id, pinned, now);
    return true;
  }

  expire(now: string): number {
    return this.repository.expireBefore(now);
  }

  /** Revoke a registered source and sweep its claims, direct and derived. */
  revokeSource(sourceId: string, now: string): RevokeSourceResult {
    if (this.registry === null) {
      throw new Error("source registry not configured");
    }
    return this.registry.revoke(sourceId, now);
  }

  registerSource(input: {
    id: string;
    kind: KnowledgeSource["kind"];
    label: string;
    rootPath?: string | null;
    consentScope: string;
    revision?: string | null;
    now: string;
  }): KnowledgeSource {
    if (this.registry === null) {
      throw new Error("source registry not configured");
    }
    return this.registry.register(input);
  }

  exportVault(now: string, subject: string | null = null): KnowledgeExport {
    const sources = this.registry?.list({ includeRevoked: true, limit: 10_000 }) ?? [];
    return this.retention.export(now, sources, subject);
  }

  list(options: { includeQuarantined?: boolean; limit?: number } = {}): readonly ContextClaim[] {
    return this.repository.list({
      includeQuarantined: options.includeQuarantined ?? false,
      limit: options.limit ?? 200,
    });
  }

  /** Render citations for a final answer; never invents a source. */
  cite(claimIds: readonly string[], now: string): string {
    const lines: string[] = [];
    for (const id of claimIds) {
      const claim = this.repository.get(id);
      if (claim === null || claim.status === "forgotten") {
        continue;
      }
      lines.push(`${claim.statement} — ${claim.source.label}`);
      this.repository.touch(id, now);
    }
    return lines.join("\n");
  }

  /** Per-claim ranking detail, for the inspect surface. */
  score(query: KnowledgeQuery, now: string): readonly ScoredClaim[] {
    return rankClaims(this.candidatesFor(query), { query, now, adapter: this.adapter });
  }

  /**
   * The candidate set for a query: keyword search when there is text, the
   * whole vault otherwise, and a full-vault fallback when a text query
   * matches nothing — a query that matches nothing by keyword still deserves
   * provenanced context, ordered by the ranker.
   */
  private candidatesFor(query: KnowledgeQuery): readonly ContextClaim[] {
    const candidates =
      query.text.trim().length > 0 || query.tags.length > 0
        ? this.repository.search(query.text.trim() || query.tags.join(" "), query.includeQuarantined, query.limit * 8)
        : this.repository.list({
            status: query.includeQuarantined ? undefined : "active",
            includeQuarantined: query.includeQuarantined,
            limit: query.limit * 8,
          });
    if (candidates.length === 0 && query.text.trim().length > 0) {
      return this.repository.list({
        status: query.includeQuarantined ? undefined : "active",
        includeQuarantined: query.includeQuarantined,
        limit: query.limit * 8,
      });
    }
    return candidates;
  }

  private isSurfacable(claim: ContextClaim): boolean {
    if (claim.status === "forgotten") return false;
    if (this.registry !== null && this.registry.isExcluded(claim)) return false;
    return true;
  }

  private buildClaim(
    input: AddClaimInput,
    gate: ReturnType<typeof evaluateClaim>,
    sessionId: string | null,
    now: string,
  ): ContextClaim {
    const expiresAt =
      input.expiresAt !== undefined && input.expiresAt !== null
        ? input.expiresAt
        : input.trust === "inferred"
          ? new Date(Date.parse(now) + this.inferredTtlDays * 86_400_000).toISOString()
          : null;
    return {
      id: workspaceId("claim"),
      statement: input.statement.trim(),
      subject: input.subject.trim(),
      source: input.source,
      confidence: gate.confidence,
      trust: input.trust,
      status: gate.status,
      sensitivity: input.sensitivity ?? "normal",
      pinned: input.pinned ?? false,
      sessionId,
      tags: [...(input.tags ?? [])],
      createdAt: now,
      updatedAt: now,
      expiresAt,
      lastUsedAt: null,
      supersedesId: null,
    };
  }
}

function normalized(text: string): string {
  return text.toLowerCase().replace(/\s+/gu, " ").trim();
}
