/**
 * Knowledge source registry and revocation.
 *
 * A claim cites provenance, but provenance alone cannot answer "what happens
 * when the user deletes the file or disconnects the connector?" — that needs a
 * stable registry of sources and a graph of which claims were derived from
 * which. Revoking a source sweeps every claim that came from it, and every
 * claim derived from those, transitively. Swept claims are quarantined, not
 * destroyed: the exclusion is immediate and recoverable, and the audit trail
 * stays intact.
 */

import type { ContextClaim, KnowledgeSource } from "@co-think/contracts";
import type { ClaimRepository, DerivationRepository, KnowledgeSourceRepository } from "@co-think/storage";

export interface SourceRegistryOptions {
  readonly sources: KnowledgeSourceRepository;
  readonly claims: ClaimRepository;
  readonly derivations: DerivationRepository;
}

export interface RegisterSourceInput {
  readonly id: string;
  readonly kind: KnowledgeSource["kind"];
  readonly label: string;
  readonly rootPath?: string | null;
  readonly consentScope: string;
  readonly revision?: string | null;
  readonly now: string;
}

export interface RevokeSourceResult {
  readonly sourceId: string;
  /** Claims cited directly from this source that were swept. */
  readonly directClaims: readonly string[];
  /** Claims swept only because they were derived from a swept claim. */
  readonly derivedClaims: readonly string[];
}

export class SourceRegistry {
  private readonly sources: KnowledgeSourceRepository;
  private readonly claims: ClaimRepository;
  private readonly derivations: DerivationRepository;

  constructor(options: SourceRegistryOptions) {
    this.sources = options.sources;
    this.claims = options.claims;
    this.derivations = options.derivations;
  }

  register(input: RegisterSourceInput): KnowledgeSource {
    const existing = this.sources.get(input.id);
    const source: KnowledgeSource = {
      id: input.id,
      kind: input.kind,
      label: input.label,
      rootPath: input.rootPath ?? null,
      consentScope: input.consentScope,
      revision: input.revision ?? null,
      registeredAt: existing?.registeredAt ?? input.now,
      revokedAt: null,
    };
    this.sources.upsert(source);
    return source;
  }

  get(id: string): KnowledgeSource | null {
    return this.sources.get(id);
  }

  list(options: { includeRevoked?: boolean; limit?: number } = {}): readonly KnowledgeSource[] {
    return this.sources.list(options);
  }

  /** A revoked source may be re-registered; the sweep is not undone automatically. */
  isRevoked(id: string): boolean {
    const source = this.sources.get(id);
    return source !== null && source.revokedAt !== null;
  }

  /**
   * Revoke a source and quarantine everything it fed. The walk is a breadth-
   * first traversal of the derivation graph, so a claim three derivations
   * away from a revoked file is excluded in the same pass. Claims already
   * forgotten stay forgotten; quarantine never resurrects anything.
   */
  revoke(id: string, now: string): RevokeSourceResult {
    const source = this.sources.get(id);
    if (source === null) {
      throw new Error(`unknown knowledge source: ${id}`);
    }
    this.sources.setRevoked(id, now);

    const direct: string[] = [];
    const derived: string[] = [];
    const swept = new Set<string>();
    const queue: string[] = [];

    for (const claim of this.claims.listBySource(id)) {
      if (claim.status === "forgotten") continue;
      if (claim.status !== "quarantined") {
        this.claims.setStatus(claim.id, "quarantined", now);
      }
      direct.push(claim.id);
      swept.add(claim.id);
      queue.push(claim.id);
    }

    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const edge of this.derivations.childrenOf(current)) {
        if (swept.has(edge.claimId)) continue;
        const claim = this.claims.get(edge.claimId);
        if (claim === null || claim.status === "forgotten") continue;
        if (claim.status !== "quarantined") {
          this.claims.setStatus(claim.id, "quarantined", now);
        }
        derived.push(claim.id);
        swept.add(claim.id);
        queue.push(claim.id);
      }
    }

    return { sourceId: id, directClaims: direct, derivedClaims: derived };
  }

  /** Re-register a source. Swept claims stay quarantined until reviewed. */
  restore(id: string, revision: string | null, now: string): KnowledgeSource | null {
    const source = this.sources.get(id);
    if (source === null) return null;
    const restored: KnowledgeSource = { ...source, revision, revokedAt: null };
    this.sources.upsert(restored);
    return restored;
  }

  /**
   * Record that a claim was derived from another. The engine calls this when
   * a retrieval result feeds a new claim, so revocation can follow the trail.
   */
  recordDerivation(claimId: string, derivedFromId: string, id: string, now: string): void {
    this.derivations.add({ id, claimId, derivedFromId, createdAt: now });
  }

  /** Direct parents of a claim, for provenance display. */
  provenanceChain(claimId: string): readonly string[] {
    return this.derivations.parentsOf(claimId).map((edge) => edge.derivedFromId);
  }

  /** Quarantine sweep as seen from one claim: itself plus revoked ancestors. */
  isExcluded(claim: ContextClaim): boolean {
    if (claim.status === "forgotten" || claim.status === "quarantined") return true;
    if (this.isSourceRevokedFor(claim)) return true;
    const seen = new Set<string>([claim.id]);
    const queue: string[] = [claim.id];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const edge of this.derivations.parentsOf(current)) {
        if (seen.has(edge.derivedFromId)) continue;
        seen.add(edge.derivedFromId);
        const source = this.claims.get(edge.derivedFromId);
        if (source === null) continue;
        if (this.isSourceRevokedFor(source)) return true;
        queue.push(edge.derivedFromId);
      }
    }
    return false;
  }

  private isSourceRevokedFor(claim: ContextClaim): boolean {
    const source = this.sources.get(claim.source.id);
    return source !== null && source.revokedAt !== null;
  }
}
