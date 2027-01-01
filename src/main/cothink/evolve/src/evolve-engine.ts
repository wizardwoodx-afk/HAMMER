/**
 * The self-improvement loop: observe -> localize -> propose -> verify -> review.
 *
 * The engine adapts to one user through small, reversible, reviewed changes,
 * never through large rewrites or a single angry correction. Failures and
 * corrections are clustered by signature; once a pattern repeats, exactly one
 * change is drafted for the weekly review queue. Nothing applies silently.
 */

import { BottleneckLayer, OutcomeKind, ProposalStatus } from "./types.js";
import {
  DEFAULT_LOCALIZATION_RULES,
  DEFAULT_REPEAT_THRESHOLD,
  DEFAULT_VERIFICATION_SAMPLE_SIZE,
  FALLBACK_LOCALIZATION,
  REJECTION_COOLDOWN_MS,
} from "./defaults.js";
import {
  clamp,
  makeId,
  round,
  validateOutcome,
  type BottleneckLayerValue,
  type EpochMs,
  type ExperimentId,
  type EvolveDiagnostics,
  type ImprovementProposal,
  type Localization,
  type LocalizationRule,
  type Outcome,
  type OutcomeCluster,
  type ProposalStatusValue,
  type Result,
  type ReviewDecision,
  type VerificationPlan,
} from "./types.js";

/** Detects repeats, drafts one change at a time, and gates it on review. */
export class EvolveEngine {
  private readonly outcomes: Outcome[] = [];
  private readonly clusters = new Map<string, OutcomeCluster>();
  private readonly proposals = new Map<ExperimentId, ImprovementProposal>();
  private readonly rejections = new Map<string, EpochMs>();
  private readonly rejectionKeys = new Map<ExperimentId, string>();
  private readonly verifications = new Map<ExperimentId, VerificationPlan>();
  private readonly reviewQueue: ExperimentId[] = [];
  private readonly decisionLog: ReviewDecision[] = [];
  private readonly threshold: number;
  private readonly rules: readonly LocalizationRule[];
  private diag: EvolveDiagnostics = {
    outcomesObserved: 0,
    clustersTracked: 0,
    proposalsDrafted: 0,
    proposalsVerified: 0,
    proposalsRolledBack: 0,
    reviewQueueDepth: 0,
  };

  constructor(
    threshold = DEFAULT_REPEAT_THRESHOLD,
    rules: readonly LocalizationRule[] = DEFAULT_LOCALIZATION_RULES,
  ) {
    this.threshold = Math.max(2, threshold);
    this.rules = rules;
  }

  /** Record an outcome; failures and corrections feed learning. */
  observe(outcome: Outcome): Result<void> {
    const checked = validateOutcome(outcome);
    if (!checked.ok) return checked;

    this.outcomes.push({ ...outcome });
    if (this.outcomes.length > 2000) {
      this.outcomes.splice(0, 500);
    }
    this.diag = { ...this.diag, outcomesObserved: this.diag.outcomesObserved + 1 };

    if (outcome.kind === OutcomeKind.Success || outcome.kind === OutcomeKind.Skip) {
      return { ok: true, value: undefined };
    }

    const key = clusterKey(outcome);
    const existing = this.clusters.get(key);
    if (existing) {
      this.clusters.set(key, {
        ...existing,
        count: existing.count + 1,
        lastAt: outcome.at,
        details: [...existing.details.slice(-9), outcome.detail],
      });
    } else {
      this.clusters.set(key, {
        signature: outcome.signature,
        subsystem: outcome.subsystem,
        kind: outcome.kind,
        count: 1,
        firstAt: outcome.at,
        lastAt: outcome.at,
        details: [outcome.detail],
      });
      this.diag = { ...this.diag, clustersTracked: this.clusters.size };
    }
    return { ok: true, value: undefined };
  }

  /** Clusters that have crossed the repeat threshold. */
  ripeClusters(): readonly OutcomeCluster[] {
    return [...this.clusters.values()]
      .filter((c) => c.count >= this.threshold)
      .sort((a, b) => b.count - a.count);
  }

  /** Localize a cluster to the layer most likely at fault. */
  localize(cluster: OutcomeCluster): Localization {
    const evidence = cluster.details.slice(0, 4);
    const detail = cluster.details.join(" ");
    for (const rule of this.rules) {
      const signatureHit = rule.signaturePattern?.test(cluster.signature) ?? false;
      const detailHit = rule.detailPattern?.test(detail) ?? false;
      if (signatureHit || detailHit) {
        return {
          layer: rule.layer,
          reasoning: rule.reasoning,
          evidence,
          confidence: rule.confidence,
        };
      }
    }
    return { ...FALLBACK_LOCALIZATION, evidence };
  }

  /** Draft exactly ONE small reversible proposal for a ripe cluster. */
  propose(cluster: OutcomeCluster, now: EpochMs): ImprovementProposal | null {
    if (this.recentlyRejected(cluster.signature, now)) {
      return null;
    }
    const localization = this.localize(cluster);
    const proposal: ImprovementProposal = {
      id: makeId("exp") as ExperimentId,
      hypothesis: hypothesisFor(localization.layer, cluster),
      layer: localization.layer,
      change: changeForLayer(localization.layer, cluster),
      reversible: true,
      createdAt: now,
      status: ProposalStatus.Queued,
    };
    this.proposals.set(proposal.id, proposal);
    this.rejectionKeys.set(proposal.id, cluster.signature);
    this.reviewQueue.push(proposal.id);
    this.verifications.set(
      proposal.id,
      verificationPlanFor(localization.layer, cluster),
    );
    this.diag = {
      ...this.diag,
      proposalsDrafted: this.diag.proposalsDrafted + 1,
      reviewQueueDepth: this.reviewQueue.length,
    };
    // The cluster is consumed: it must re-accumulate before proposing again.
    this.clusters.delete(clusterKey(cluster));
    return proposal;
  }

  /** The weekly review pass: present the queue, apply decisions. */
  runReview(
    now: EpochMs,
    decisions: readonly ReviewDecision[],
  ): readonly ImprovementProposal[] {
    const applied: ImprovementProposal[] = [];
    for (const decision of decisions) {
      this.decisionLog.push(decision);
      const proposal = this.proposals.get(decision.proposalId);
      if (!proposal) continue;
      if (decision.accepted) {
        const accepted: ImprovementProposal = {
          ...proposal,
          status: ProposalStatus.Running,
        };
        this.proposals.set(proposal.id, accepted);
        applied.push(accepted);
      } else {
        const rejected: ImprovementProposal = {
          ...proposal,
          status: ProposalStatus.Rejected,
        };
        this.proposals.set(proposal.id, rejected);
        this.rejections.set(
          this.rejectionKeys.get(proposal.id) ?? proposalSignature(proposal),
          now,
        );
      }
    }
    for (const decision of decisions) {
      const index = this.reviewQueue.indexOf(decision.proposalId);
      if (index >= 0) this.reviewQueue.splice(index, 1);
    }
    this.diag = { ...this.diag, reviewQueueDepth: this.reviewQueue.length };
    return applied;
  }

  /** Mark a running proposal verified so its change can load at boot. */
  verify(proposalId: ExperimentId): ImprovementProposal | null {
    const proposal = this.proposals.get(proposalId);
    if (!proposal || proposal.status !== ProposalStatus.Running) return null;
    const verified: ImprovementProposal = {
      ...proposal,
      status: ProposalStatus.Verified,
    };
    this.proposals.set(proposalId, verified);
    this.diag = {
      ...this.diag,
      proposalsVerified: this.diag.proposalsVerified + 1,
    };
    return verified;
  }

  /** Roll a proposal back at any time, no questions asked. */
  rollback(proposalId: ExperimentId): ImprovementProposal | null {
    const proposal = this.proposals.get(proposalId);
    if (!proposal) return null;
    const rolledBack: ImprovementProposal = {
      ...proposal,
      status: ProposalStatus.RolledBack,
    };
    this.proposals.set(proposalId, rolledBack);
    this.diag = {
      ...this.diag,
      proposalsRolledBack: this.diag.proposalsRolledBack + 1,
    };
    return rolledBack;
  }

  /** The current review queue. */
  queue(): readonly ImprovementProposal[] {
    return this.reviewQueue
      .map((id) => this.proposals.get(id))
      .filter((p): p is ImprovementProposal => p !== undefined);
  }

  /** A proposal's verification plan. */
  verificationFor(proposalId: ExperimentId): VerificationPlan | null {
    return this.verifications.get(proposalId) ?? null;
  }

  /** All proposals with a given status. */
  byStatus(status: ProposalStatusValue): readonly ImprovementProposal[] {
    return [...this.proposals.values()].filter((p) => p.status === status);
  }

  /** Decision log, newest first. */
  reviewHistory(): readonly ReviewDecision[] {
    return [...this.decisionLog].reverse();
  }

  /** Diagnostics snapshot. */
  diagnostics(): EvolveDiagnostics {
    return { ...this.diag, reviewQueueDepth: this.reviewQueue.length };
  }

  /** Recent outcomes, newest last. */
  recentOutcomes(limit = 100): readonly Outcome[] {
    return this.outcomes.slice(-limit);
  }

  /** Verified changes available to load at boot. */
  verifiedChanges(): readonly {
    readonly layer: BottleneckLayerValue;
    readonly change: Readonly<Record<string, unknown>>;
  }[] {
    return this.byStatus(ProposalStatus.Verified).map((p) => ({
      layer: p.layer,
      change: p.change,
    }));
  }

  private recentlyRejected(signature: string, now: EpochMs): boolean {
    const at = this.rejections.get(signature);
    if (at === undefined) return false;
    // Compare against the caller's clock, not the wall clock: the engine is
    // driven by an injected `now` everywhere else, and a fake clock must see
    // the same cooldown behavior as production.
    return now - at < REJECTION_COOLDOWN_MS;
  }
}

function clusterKey(value: {
  readonly subsystem: string;
  readonly kind: string;
  readonly signature: string;
}): string {
  return `${value.subsystem}::${value.kind}::${value.signature}`;
}

/** One small change for a layer, parameterized by the cluster. */
function changeForLayer(
  layer: BottleneckLayerValue,
  cluster: OutcomeCluster,
): Readonly<Record<string, unknown>> {
  switch (layer) {
    case BottleneckLayer.Plan:
      return {
        kind: "plan-template-patch",
        subsystem: cluster.subsystem,
        addition: `after planning, verify the "${topDetailNoun(cluster)}" precondition before step 1`,
      };
    case BottleneckLayer.Tool:
      return {
        kind: "tool-precondition-patch",
        subsystem: cluster.subsystem,
        addition: `validate inputs for ${cluster.signature} before invocation; fall back to the alternate tool`,
      };
    case BottleneckLayer.Rule:
      return {
        kind: "rule-calibration-patch",
        subsystem: cluster.subsystem,
        addition:
          "relax the triggering threshold by one notch for this user (documented, reversible)",
      };
    case BottleneckLayer.Memory:
      return {
        kind: "memory-extraction-patch",
        subsystem: cluster.subsystem,
        addition: "add an extraction pass for commitments mentioned in passing",
      };
    case BottleneckLayer.Model:
      return {
        kind: "prompt-patch",
        subsystem: cluster.subsystem,
        addition: "prepend a one-line style constraint discovered from corrections",
      };
    case BottleneckLayer.Context:
      return {
        kind: "context-window-patch",
        subsystem: cluster.subsystem,
        addition: "raise the relevance floor for this subsystem's segments by 0.05",
      };
    default:
      return { kind: "noop" };
  }
}

/** Hypothesis text per layer. */
function hypothesisFor(
  layer: BottleneckLayerValue,
  cluster: OutcomeCluster,
): string {
  return (
    `Because "${cluster.signature}" repeated ${cluster.count}x in ${cluster.subsystem}, ` +
    `one small change to the ${layer} layer should remove the pattern.`
  );
}

/** Verification plan per layer. */
function verificationPlanFor(
  layer: BottleneckLayerValue,
  cluster: OutcomeCluster,
): VerificationPlan {
  return {
    focus: `${layer}:${cluster.signature}`,
    sampleSize: DEFAULT_VERIFICATION_SAMPLE_SIZE,
    successCriteria: `the failure signature stops recurring in the next ${DEFAULT_VERIFICATION_SAMPLE_SIZE} ${cluster.subsystem} cycles`,
    rollbackTrigger: "2 or more recurrences, or any new failure kind introduced",
  };
}

/** Extract the most frequent long word from cluster details. */
function topDetailNoun(cluster: OutcomeCluster): string {
  const words = cluster.details
    .join(" ")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length > 4);
  const freq = new Map<string, number>();
  for (const word of words) {
    freq.set(word, (freq.get(word) ?? 0) + 1);
  }
  let best = "context";
  let bestCount = 0;
  for (const [word, count] of freq) {
    if (count > bestCount) {
      best = word;
      bestCount = count;
    }
  }
  return best;
}

/** Stable signature for a proposal, used for rejection cooldowns. */
function proposalSignature(proposal: ImprovementProposal): string {
  return `${proposal.layer}::${String(proposal.change.kind ?? "noop")}`;
}

/** Summarize a queue for review tooling. */
export function summarizeQueue(
  queue: readonly ImprovementProposal[],
): string {
  if (queue.length === 0) return "review queue is empty";
  const lines = queue.map((p, i) => `${i + 1}. [${p.layer}] ${p.hypothesis}`);
  return `weekly review — ${queue.length} proposal(s):\n${lines.join("\n")}`;
}

/** Confidence clamp for localization display. */
export function localizationConfidence(confidence: number): number {
  return round(clamp(confidence, 0, 1), 2);
}
