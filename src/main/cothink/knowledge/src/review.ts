/**
 * The review queue: the only path from quarantined to active.
 *
 * A model proposal, an untrusted web page, or a revoked-source claim can be
 * held, but nothing activates it except a human decision recorded here. An
 * accepted claim is promoted conservatively — its trust becomes `inferred`
 * at most, because the user accepted the statement, not vouched for its
 * origin. A rejected claim is forgotten with its decision kept for audit.
 */

import { workspaceId, type ClaimReview, type ContextClaim } from "@co-think/contracts";
import type { ClaimRepository, ReviewRepository } from "@co-think/storage";
import { MAX_CONFIDENCE } from "./trust.js";

export interface ReviewOptions {
  readonly claims: ClaimRepository;
  readonly reviews: ReviewRepository;
}

export interface ReviewDecisionInput {
  readonly claimId: string;
  readonly decision: "accept" | "reject";
  readonly note?: string;
  readonly now: string;
}

export interface ReviewDecisionResult {
  readonly review: ClaimReview;
  readonly claim: ContextClaim | null;
  readonly activated: boolean;
}

export class ReviewQueue {
  private readonly claims: ClaimRepository;
  private readonly reviews: ReviewRepository;

  constructor(options: ReviewOptions) {
    this.claims = options.claims;
    this.reviews = options.reviews;
  }

  /** Quarantined claims awaiting a decision, oldest first. */
  pending(limit = 50): readonly ContextClaim[] {
    return this.claims
      .list({ includeQuarantined: true, limit: 500 })
      .filter((claim) => claim.status === "quarantined" && !this.reviews.hasDecision(claim.id))
      .slice(0, limit);
  }

  decide(input: ReviewDecisionInput): ReviewDecisionResult {
    const claim = this.claims.get(input.claimId);
    if (claim === null) {
      throw new Error(`unknown claim: ${input.claimId}`);
    }
    if (claim.status !== "quarantined" && !this.reviews.hasDecision(claim.id)) {
      throw new Error(`claim ${input.claimId} is not quarantined (status: ${claim.status})`);
    }
    if (this.reviews.hasDecision(claim.id)) {
      throw new Error(`claim ${input.claimId} has already been reviewed`);
    }

    const review: ClaimReview = {
      id: workspaceId("review"),
      claimId: claim.id,
      decision: input.decision,
      note: (input.note ?? "").slice(0, 2000),
      decidedAt: input.now,
    };
    this.reviews.add(review);

    if (input.decision === "reject") {
      this.claims.setStatus(claim.id, "forgotten", input.now);
      return { review, claim: this.claims.get(claim.id), activated: false };
    }

    // Accept: promote to inferred with the inferred confidence ceiling. The
    // user accepted the statement, but the origin is still not user-stated.
    const ceiling = MAX_CONFIDENCE.inferred;
    const promoted: ContextClaim = {
      ...claim,
      trust: claim.trust === "user-stated" || claim.trust === "verified" ? claim.trust : "inferred",
      confidence: Math.min(Math.max(claim.confidence, 0.5), ceiling),
      status: "active",
      updatedAt: input.now,
    };
    this.applyPromotion(promoted);
    return { review, claim: this.claims.get(claim.id), activated: true };
  }

  history(claimId: string): readonly ClaimReview[] {
    return this.reviews.forClaim(claimId);
  }

  private applyPromotion(promoted: ContextClaim): void {
    this.claims.updateTrust(promoted.id, promoted.trust, promoted.confidence, promoted.updatedAt);
    this.claims.setStatus(promoted.id, "active", promoted.updatedAt);
  }
}
