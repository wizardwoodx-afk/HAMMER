/**
 * Goal radar: turns permitted workspace signals into a small, sourced,
 * expiring set of opportunities, then hands them to the attention governor.
 *
 * The model, when configured, sees only the bounded candidate set that already
 * passed deterministic filtering. It cannot add sources, widen scopes, or
 * bypass the governor.
 */

import {
  workspaceId,
  type AttentionDecision,
  type AttentionPolicy,
  type Goal,
  type Opportunity,
} from "@co-think/contracts";
import type {
  AttentionRepository,
  GoalRepository,
  OpportunityRepository,
} from "@co-think/storage";
import {
  matchGoal,
  normalizeSignals,
  proposeFromSignal,
  scoreSignal,
  type WorkspaceSignal,
} from "./relevance.js";
import { arbitrateBatch, AttentionGovernor } from "./attention.js";

export interface RadarProposalContext {
  readonly signal: WorkspaceSignal;
  readonly goal: Goal;
  readonly score: number;
  readonly now: string;
}

/** Optional model-backed refinement. Must return a complete proposal. */
export interface RadarProposer {
  propose(context: RadarProposalContext): Promise<Opportunity | null>;
}

export interface RadarOptions {
  readonly goals: GoalRepository;
  readonly opportunities: OpportunityRepository;
  readonly attention: AttentionRepository;
  readonly policy: AttentionPolicy;
  readonly proposer?: RadarProposer;
  readonly localMinuteOfDay?: (iso: string) => number;
  readonly maxProposalsPerScan?: number;
}

export interface RadarScanInput {
  readonly signals: readonly WorkspaceSignal[];
  readonly now: string;
  readonly allowedScopes: readonly string[];
  readonly maxAgeMinutes?: number;
}

export interface RadarScanResult {
  readonly normalized: number;
  readonly matched: number;
  readonly created: readonly Opportunity[];
  readonly suppressed: number;
  readonly decisions: readonly AttentionDecision[];
}

export class GoalRadar {
  private readonly goals: GoalRepository;
  private readonly opportunities: OpportunityRepository;
  private readonly attention: AttentionRepository;
  private readonly proposer: RadarProposer | undefined;
  private readonly maxProposalsPerScan: number;
  readonly governor: AttentionGovernor;

  constructor(options: RadarOptions) {
    this.goals = options.goals;
    this.opportunities = options.opportunities;
    this.attention = options.attention;
    this.proposer = options.proposer;
    this.maxProposalsPerScan = Math.min(8, Math.max(1, options.maxProposalsPerScan ?? 4));
    this.governor = new AttentionGovernor({
      repository: options.attention,
      policy: options.policy,
      localMinuteOfDay: options.localMinuteOfDay,
    });
  }

  get policy(): AttentionPolicy {
    return this.governor.getPolicy();
  }

  async scan(input: RadarScanInput): Promise<RadarScanResult> {
    this.opportunities.expireBefore(input.now);
    this.opportunities.wakeSnoozed(input.now);

    const signals = normalizeSignals(input.signals, {
      now: input.now,
      allowedScopes: input.allowedScopes,
      maxAgeMinutes: input.maxAgeMinutes,
    });
    const goals = this.goals.list("active");
    const recentFeedbackByGoal = new Map<string, ReturnType<AttentionRepository["feedbackFor"]>>();
    const since = new Date(Date.parse(input.now) - 30 * 86_400_000).toISOString();

    interface Candidate {
      readonly signal: WorkspaceSignal;
      readonly goal: Goal;
      readonly score: number;
    }
    const candidates: Candidate[] = [];
    for (const signal of signals) {
      const goal = matchGoal(signal, goals);
      if (goal === null) {
        continue;
      }
      let feedback = recentFeedbackByGoal.get(goal.id);
      if (feedback === undefined) {
        feedback = this.attention.feedbackFor(goal.id, since);
        recentFeedbackByGoal.set(goal.id, feedback);
      }
      const { score } = scoreSignal({
        signal,
        goal,
        now: input.now,
        policy: this.policy,
        feedback,
      });
      candidates.push({ signal, goal, score });
    }

    candidates.sort((a, b) => b.score - a.score || a.signal.id.localeCompare(b.signal.id));
    const bounded = candidates.slice(0, this.maxProposalsPerScan);

    const created: Opportunity[] = [];
    for (const candidate of bounded) {
      let proposal = proposeFromSignal(candidate.signal, candidate.goal, candidate.score, input.now);
      if (this.proposer !== undefined) {
        const refined = await this.proposer.propose({
          signal: candidate.signal,
          goal: candidate.goal,
          score: candidate.score,
          now: input.now,
        });
        if (refined !== null && refined.sourceRefs.length > 0) {
          proposal = refined;
        }
      }
      if (this.opportunities.createIfNew(proposal)) {
        created.push(proposal);
      }
    }

    const fresh = this.opportunities
      .list("new")
      .filter((entry) => created.some((candidate) => candidate.id === entry.id));
    const decisions = arbitrateBatch(this.governor, fresh, goals, input.now);

    return {
      normalized: signals.length,
      matched: candidates.length,
      created,
      suppressed: decisions.filter((decision) => decision.decision !== "surface").length,
      decisions,
    };
  }

  /** User decision over an opportunity. Updates attention learning. */
  decide(
    opportunityId: string,
    decision: "accepted" | "dismissed" | "snoozed",
    now: string,
    reason: string | null = null,
    snoozeHours = 24,
  ): Opportunity | null {
    const opportunity = this.opportunities.get(opportunityId);
    if (opportunity === null) {
      return null;
    }
    const snoozedUntil =
      decision === "snoozed" ? new Date(Date.parse(now) + snoozeHours * 3_600_000).toISOString() : null;
    this.opportunities.decide(opportunityId, decision, now, reason, snoozedUntil);
    this.governor.recordFeedback(
      opportunity.goalId,
      decision === "accepted" ? "accepted" : decision === "dismissed" ? "dismissed" : "snoozed",
      now,
    );
    return this.opportunities.get(opportunityId);
  }

  /** Rotate the attention policy at runtime (Controls surface). */
  setPolicy(policy: AttentionPolicy): void {
    this.governor.setPolicy(policy);
  }
}
