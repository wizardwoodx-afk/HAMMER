/**
 * The §11.3 utility model and the hard rules that override it.
 *
 * utility(o) = benefit(o) * calibratedEvidenceConfidence(o)
 *            + deadlineUrgency(o) + userGoalPriority(o)
 *            - interruptionCost(o) - privacyExposure(o)
 *            - estimatedExecutionCost(o) - repetitionPenalty(o)
 *
 * Every term has a documented 0..1 scale except the summed utility. Raw model
 * confidence is not calibrated probability, so evidence arrives as a category
 * (direct-confirmed, source-supported, speculative) with fixed calibration
 * values. Speculative candidates can never produce urgent alerts. Hard rules
 * override the score entirely: no grant → reject; quiet hours → defer;
 * topic cooldown → batch; expired evidence → discard; no goal → keep out of
 * proactive execution.
 */

import type { Goal, Opportunity } from "@co-think/contracts";
import type { EvidenceCategory, UtilityBreakdown } from "@co-think/contracts";
import { deadlinePressure } from "./relevance.js";

/** Calibration per evidence category; speculative never acts urgently. */
export const EVIDENCE_CALIBRATION: Readonly<Record<EvidenceCategory, number>> = {
  "direct-confirmed": 1,
  "source-supported": 0.7,
  speculative: 0.35,
};

export interface UtilityInput {
  /** What completing this is worth, 0..1. */
  readonly benefit: number;
  readonly evidenceCategory: EvidenceCategory;
  /** Raw model confidence, if any; never used as probability directly. */
  readonly rawConfidence?: number;
  readonly goal: Goal | null;
  readonly now: string;
  /** 0..1: how much surfacing this now would interrupt the user. */
  readonly interruptionCost: number;
  /** 0..1: how much sensitive content the suggestion would expose. */
  readonly privacyExposure: number;
  /** 0..1: how expensive acting on this would be. */
  readonly executionCost: number;
  /** 0..1 from dismissal/snooze feedback; 0 means never seen before. */
  readonly repetitionPenalty: number;
}

export function utilityScore(input: UtilityInput): UtilityBreakdown {
  const evidenceConfidence = EVIDENCE_CALIBRATION[input.evidenceCategory];
  const deadlineUrgency = input.goal === null ? 0 : deadlinePressure(input.goal.deadline, Date.parse(input.now));
  const goalPriority = input.goal === null ? 0 : 0.5 + input.goal.priority / 10 * 0.5;
  const utility =
    input.benefit * evidenceConfidence +
    deadlineUrgency +
    goalPriority -
    input.interruptionCost -
    input.privacyExposure -
    input.executionCost -
    input.repetitionPenalty;
  return {
    benefit: round(input.benefit),
    evidenceConfidence,
    deadlineUrgency: round(deadlineUrgency),
    goalPriority: round(goalPriority),
    interruptionCost: round(input.interruptionCost),
    privacyExposure: round(input.privacyExposure),
    executionCost: round(input.executionCost),
    repetitionPenalty: round(input.repetitionPenalty),
    utility: Math.round(utility * 100) / 100,
    evidenceCategory: input.evidenceCategory,
  };
}

/** The hard-rule verdicts; these override any score. */
export type HardVerdict = "proceed" | "reject" | "defer" | "batch" | "discard";

export interface HardRuleContext {
  readonly now: string;
  /** Consent scopes currently granted; empty means nothing is authorized. */
  readonly allowedScopes: readonly string[];
  readonly consentScopeId: string;
  readonly quietHoursActive: boolean;
  /** True when an explicit user exception covers this moment. */
  readonly quietHoursException?: boolean;
  /** True when the same topic was surfaced recently (cooldown active). */
  readonly topicInCooldown: boolean;
  /** True when the evidence's source revision is older than its expiry. */
  readonly evidenceExpired: boolean;
  readonly goal: Goal | null;
  /** A standing instruction may substitute for a goal. */
  readonly standingInstruction: boolean;
  /** The proposal would be delivered as an urgent alert, not an inbox row. */
  readonly urgentAlert: boolean;
}

export interface HardRuleResult {
  readonly verdict: HardVerdict;
  readonly reasonCodes: readonly string[];
}

export function applyHardRules(context: HardRuleContext): HardRuleResult {
  if (!context.allowedScopes.includes(context.consentScopeId)) {
    return { verdict: "reject", reasonCodes: ["no-grant"] };
  }
  if (context.evidenceExpired) {
    return { verdict: "discard", reasonCodes: ["evidence-expired"] };
  }
  if (context.goal === null && !context.standingInstruction) {
    return { verdict: "reject", reasonCodes: ["no-goal-or-instruction"] };
  }
  if (context.quietHoursActive && !context.quietHoursException) {
    return { verdict: "defer", reasonCodes: ["quiet-hours"] };
  }
  if (context.topicInCooldown) {
    return { verdict: "batch", reasonCodes: ["topic-cooldown"] };
  }
  if (context.urgentAlert && context.goal === null) {
    return { verdict: "reject", reasonCodes: ["speculative-urgent"] };
  }
  return { verdict: "proceed", reasonCodes: ["hard-rules-clear"] };
}

/** A speculative candidate may never ride an urgent alert. */
export function canAlert(breakdown: UtilityBreakdown): boolean {
  return breakdown.evidenceCategory !== "speculative";
}

/** Map a utility value onto the 0..1 scale the governor already speaks. */
export function normalizeUtility(utility: number): number {
  // 0 sits at "barely worth it"; 3 is the theoretical ceiling.
  return Math.max(0, Math.min(1, utility / 3));
}

/** Attach the breakdown to an opportunity as its score, for the governor. */
export function withUtilityScore(opportunity: Opportunity, breakdown: UtilityBreakdown): Opportunity {
  return { ...opportunity, score: normalizeUtility(breakdown.utility) };
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
