/**
 * Trust rules for user-controlled knowledge.
 *
 * Memory is a product surface, not a hidden side effect. These rules decide
 * what may become an active claim, what must be quarantined, and what a model
 * is never allowed to write no matter how confident it sounds.
 */

import type { ClaimTrust, WorkspaceProvenance } from "@co-think/contracts";

export const TRUST_WEIGHT: Readonly<Record<ClaimTrust, number>> = {
  "user-stated": 1,
  verified: 0.95,
  inferred: 0.7,
  untrusted: 0.2,
};

export const MAX_CONFIDENCE: Readonly<Record<ClaimTrust, number>> = {
  "user-stated": 1,
  verified: 0.98,
  inferred: 0.75,
  untrusted: 0.4,
};

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9]{20,}\b/u,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/u,
  /\bAKIA[0-9A-Z]{16}\b/u,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/u,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u,
  /\bpassword\s*[:=]\s*\S{6,}/iu,
];

export interface ClaimCandidate {
  readonly statement: string;
  readonly subject: string;
  readonly trust: ClaimTrust;
  readonly confidence: number;
  readonly source: WorkspaceProvenance;
  readonly tags?: readonly string[];
  readonly expiresAt?: string | null;
}

export interface GateResult {
  readonly allowed: boolean;
  readonly status: "active" | "quarantined";
  readonly confidence: number;
  readonly reason: string;
}

/**
 * The write gate. A candidate must have a real source, a permitted trust
 * class, no secret material, and enough confidence. Untrusted input is kept
 * but quarantined so it can be inspected and never silently retrieved.
 */
export function evaluateClaim(candidate: ClaimCandidate): GateResult {
  if (candidate.statement.trim().length < 8) {
    return { allowed: false, status: "quarantined", confidence: 0, reason: "statement too short to be a claim" };
  }
  if (candidate.source.id.trim().length === 0 || candidate.source.label.trim().length === 0) {
    return { allowed: false, status: "quarantined", confidence: 0, reason: "claim has no provenance" };
  }
  if (candidate.source.kind === "claim") {
    return { allowed: false, status: "quarantined", confidence: 0, reason: "claims cannot cite claims as their only source" };
  }
  if (containsSecret(candidate.statement)) {
    return { allowed: false, status: "quarantined", confidence: 0, reason: "claim contains secret-like material" };
  }
  if (candidate.trust === "untrusted") {
    return {
      allowed: true,
      status: "quarantined",
      confidence: Math.min(candidate.confidence, MAX_CONFIDENCE.untrusted),
      reason: "untrusted source is held for review",
    };
  }
  const ceiling = MAX_CONFIDENCE[candidate.trust];
  const confidence = Math.max(0, Math.min(candidate.confidence, ceiling));
  if (confidence < 0.2) {
    return {
      allowed: false,
      status: "quarantined",
      confidence,
      reason: "confidence below the minimum for an active claim",
    };
  }
  return { allowed: true, status: "active", confidence, reason: "provenance and trust accepted" };
}

export function containsSecret(text: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

/** Trust-adjusted ranking score used by retrieval. */
export function retrievalScore(trust: ClaimTrust, confidence: number, recencyDays: number): number {
  const recency = Math.max(0.2, 1 - Math.min(1, recencyDays / 365));
  return TRUST_WEIGHT[trust] * confidence * (0.7 + 0.3 * recency);
}
