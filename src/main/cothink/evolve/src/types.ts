/**
 * Primitives for the self-improvement loop: identifiers, observed outcomes,
 * bottleneck layers, proposal states, and the numeric helpers the engine uses.
 * Failure values use the workspace Result model so callers see the same shape
 * as any other invalid input.
 */

import { errCode, type Result } from "@co-think/contracts";

export type { Result } from "@co-think/contracts";
export { ok, err, errCode, CoWorkError, isErrorCode } from "@co-think/contracts";

/** Milliseconds since the UNIX epoch. */
export type EpochMs = number;

/** Branded id for a self-improvement experiment. */
export type ExperimentId = string & { readonly __brand: "ExperimentId" };

/** Milliseconds in one day. */
export const DAY_MS = 86_400_000;

/** Where a repeated failure was localized during self-diagnosis. */
export const BottleneckLayer = {
  Plan: "plan",
  Tool: "tool",
  Rule: "rule",
  Memory: "memory",
  Model: "model",
  Context: "context",
} as const;
export type BottleneckLayerValue =
  (typeof BottleneckLayer)[keyof typeof BottleneckLayer];

/** Lifecycle states of a proposed change. */
export const ProposalStatus = {
  Draft: "draft",
  Queued: "queued",
  Running: "running",
  Verified: "verified",
  RolledBack: "rolled_back",
  Rejected: "rejected",
} as const;
export type ProposalStatusValue =
  (typeof ProposalStatus)[keyof typeof ProposalStatus];

/** One proposed, reversible change to the engine's own behavior. */
export interface ImprovementProposal {
  readonly id: ExperimentId;
  readonly hypothesis: string;
  readonly layer: BottleneckLayerValue;
  readonly change: Readonly<Record<string, unknown>>;
  readonly reversible: boolean;
  readonly createdAt: EpochMs;
  readonly status: ProposalStatusValue;
}

/** The kinds of outcome that drive learning. */
export const OutcomeKind = {
  Success: "success",
  Failure: "failure",
  Correction: "correction",
  Skip: "skip",
} as const;
export type OutcomeKindValue =
  (typeof OutcomeKind)[keyof typeof OutcomeKind];

/** A single observed outcome of engine work. */
export interface Outcome {
  readonly at: EpochMs;
  readonly subsystem: string;
  readonly kind: OutcomeKindValue;
  readonly detail: string;
  /** Stable signature used to cluster repeats. */
  readonly signature: string;
}

/** A cluster of similar outcomes. */
export interface OutcomeCluster {
  readonly signature: string;
  readonly subsystem: string;
  readonly kind: OutcomeKindValue;
  readonly count: number;
  readonly firstAt: EpochMs;
  readonly lastAt: EpochMs;
  readonly details: readonly string[];
}

/** A localization of a problem cluster to a layer. */
export interface Localization {
  readonly layer: BottleneckLayerValue;
  readonly reasoning: string;
  readonly evidence: readonly string[];
  readonly confidence: number;
}

/** A verification plan attached to a proposal. */
export interface VerificationPlan {
  readonly focus: string;
  readonly sampleSize: number;
  readonly successCriteria: string;
  readonly rollbackTrigger: string;
}

/** A review decision recorded by the human. */
export interface ReviewDecision {
  readonly proposalId: ExperimentId;
  readonly accepted: boolean;
  readonly reviewerNote?: string;
  readonly at: EpochMs;
}

/** Engine counters for a diagnostics snapshot. */
export interface EvolveDiagnostics {
  readonly outcomesObserved: number;
  readonly clustersTracked: number;
  readonly proposalsDrafted: number;
  readonly proposalsVerified: number;
  readonly proposalsRolledBack: number;
  readonly reviewQueueDepth: number;
}

/** One rule used to localize a cluster to a layer. */
export interface LocalizationRule {
  readonly signaturePattern?: RegExp;
  readonly detailPattern?: RegExp;
  readonly layer: BottleneckLayerValue;
  readonly reasoning: string;
  readonly confidence: number;
}

/** Clamp a number into [lo, hi]. */
export function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

/** Round to a fixed number of decimals. */
export function round(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Unique-enough local id generator. */
export function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const time = Date.now().toString(36);
  return `${prefix}_${time}${rand}`;
}

/** Validate an outcome before it enters the loop. */
export function validateOutcome(outcome: Outcome): Result<Outcome> {
  if (!Number.isFinite(outcome.at)) {
    return errCode("common/invalid-input", "An outcome needs a valid observation time.");
  }
  if (outcome.subsystem.trim().length === 0) {
    return errCode("common/invalid-input", "An outcome needs a subsystem.");
  }
  if (outcome.signature.trim().length === 0) {
    return errCode("common/invalid-input", "An outcome needs a stable signature.");
  }
  if (typeof outcome.detail !== "string") {
    return errCode("common/invalid-input", "An outcome needs detail text.");
  }
  const kinds = Object.values(OutcomeKind) as readonly string[];
  if (!kinds.includes(outcome.kind)) {
    return errCode("common/invalid-input", "An outcome needs a known kind.");
  }
  return { ok: true, value: outcome };
}
