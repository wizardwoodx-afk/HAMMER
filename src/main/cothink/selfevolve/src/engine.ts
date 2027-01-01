/**
 * The bounded self-evolution loop. Proposals are checked against hard bounds,
 * the small reversible ones are enacted, evidence is gathered over an assay
 * window, and the weekly review queue decides what to keep or revert.
 */

import { DEFAULT_EVOLUTION_BOUNDS, stableHash } from "./types.js";
import type {
  ChangeProposal,
  EpochMs,
  EvolutionBounds,
  EvolutionDimension,
  EvolutionDiagnostics,
  ProposalCheck,
  ReviewItem,
} from "./types.js";

export interface EvolutionLoopOptions {
  dimensions?: readonly EvolutionDimension[];
  bounds?: EvolutionBounds;
  level?:
    | "L0-manual"
    | "L1-suggest"
    | "L2-suggest-with-rationale"
    | "L3-enact-after-review"
    | "L4-enact-small-auto"
    | "L5-bounded-self-revision";
}

/** One loop per process; owns dimensions, proposals, and the review queue. */
export class EvolutionLoop {
  private readonly dimensionMap = new Map<string, EvolutionDimension>();
  private readonly order: string[] = [];
  private readonly proposals: ChangeProposal[] = [];
  private readonly bounds: EvolutionBounds;
  private level: EvolutionLoopOptions["level"];

  constructor(options: EvolutionLoopOptions = {}) {
    for (const dim of options.dimensions ?? []) {
      this.dimensionMap.set(dim.id, dim);
      this.order.push(dim.id);
    }
    this.bounds = options.bounds ?? DEFAULT_EVOLUTION_BOUNDS;
    this.level = options.level ?? "L3-enact-after-review";
  }

  /** Current level; the host may raise it after weeks of clean reviews. */
  currentLevel(): EvolutionLoopOptions["level"] {
    return this.level;
  }

  setLevel(level: EvolutionLoopOptions["level"]): void {
    this.level = level;
  }

  /** Check one draft proposal against every bound. */
  check(dimensionId: string, to: number, reversible: boolean, enactedThisWeek: number): ProposalCheck {
    const refusals: string[] = [];
    const dim = this.dimensionMap.get(dimensionId);
    if (!dim) {
      return { ok: false, refusals: [`unknown dimension ${dimensionId}`] };
    }
    if (this.bounds.frozenDimensions.includes(dimensionId)) {
      refusals.push("dimension is frozen by the user");
    }
    if (to < dim.safeRange.lo || to > dim.safeRange.hi) {
      refusals.push(`${to} outside the safe range ${dim.safeRange.lo}-${dim.safeRange.hi}`);
    }
    if (this.bounds.reversibleOnly && !reversible) {
      refusals.push("irreversible changes are refused under these bounds");
    }
    if (enactedThisWeek >= this.bounds.maxChangesPerWeek) {
      refusals.push(`weekly budget of ${this.bounds.maxChangesPerWeek} changes already spent`);
    }
    if (this.level === "L0-manual") {
      refusals.push("the loop is at L0: nothing is proposed, everything is manual");
    }
    return { ok: refusals.length === 0, refusals };
  }

  /** Draft a proposal; returns it with a stable id, or null when refused. */
  propose(
    dimensionId: string,
    to: number,
    hypothesis: string,
    expectedEffect: string,
    assayWindowDays: number,
    at: EpochMs,
    reversible = true,
  ): ChangeProposal | null {
    const dim = this.dimensionMap.get(dimensionId);
    if (!dim) return null;
    const enactedThisWeek = this.proposals.filter((p) => p.status === "enacted").length;
    const check = this.check(dimensionId, to, reversible, enactedThisWeek);
    if (!check.ok) return null;
    const id = `chg_${stableHash(`${dimensionId}|${dim.current}|${to}|${at}`)}`;
    const proposal: ChangeProposal = {
      id,
      dimensionId,
      from: dim.current,
      to,
      hypothesis,
      expectedEffect,
      assayWindowDays,
      createdAt: at,
      status:
        this.level === "L4-enact-small-auto" || this.level === "L5-bounded-self-revision"
          ? "enacted"
          : "queued",
      reversible,
    };
    this.proposals.push(proposal);
    if (proposal.status === "enacted") {
      this.dimensionMap.set(dimensionId, { ...dim, current: to });
    }
    return proposal;
  }

  /** Enact a queued proposal after review. */
  enact(proposalId: string): boolean {
    const proposal = this.proposals.find((p) => p.id === proposalId);
    if (!proposal || proposal.status !== "queued") return false;
    const dim = this.dimensionMap.get(proposal.dimensionId);
    if (!dim) return false;
    this.proposals[this.proposals.indexOf(proposal)] = { ...proposal, status: "enacted" };
    this.dimensionMap.set(proposal.dimensionId, { ...dim, current: proposal.to });
    return true;
  }

  /** Revert an enacted proposal; restores the previous value. */
  revert(proposalId: string, at: EpochMs): boolean {
    const proposal = this.proposals.find((p) => p.id === proposalId);
    if (!proposal || proposal.status !== "enacted" || !proposal.reversible) return false;
    const dim = this.dimensionMap.get(proposal.dimensionId);
    if (!dim) return false;
    this.proposals[this.proposals.indexOf(proposal)] = { ...proposal, status: "reverted" };
    this.dimensionMap.set(proposal.dimensionId, { ...dim, current: proposal.from });
    void at;
    return true;
  }

  /** Build the weekly review queue with evidence and recommendations. */
  reviewQueue(evidenceFor: (proposal: ChangeProposal) => readonly string[]): readonly ReviewItem[] {
    return this.proposals
      .filter((p) => p.status === "enacted")
      .map((proposal) => {
        const evidence = evidenceFor(proposal) ?? [];
        const helped = evidence.some((line) => line.includes("improved"));
        const hurt = evidence.some((line) => line.includes("worse"));
        const recommendation: ReviewItem["recommendation"] = hurt
          ? "revert"
          : helped
            ? "keep"
            : "extend-window";
        const reason = hurt
          ? "evidence shows regression: revert, and the rollback note restores the prior value"
          : helped
            ? "evidence supports the change: keep it and let the next proposal build on it"
            : "window closed with no clear signal: extend once, then revert on a second quiet window";
        return { proposal, evidence, recommendation, reason };
      });
  }

  /** Diagnostics over the loop. */
  diagnostics(): EvolutionDiagnostics {
    const enacted = this.proposals.filter((p) => p.status === "enacted").length;
    const reverted = this.proposals.filter((p) => p.status === "reverted").length;
    const rejected = this.proposals.filter((p) => p.status === "rejected").length;
    const total = this.proposals.length;
    return {
      dimensions: this.dimensionMap.size,
      frozen: this.bounds.frozenDimensions.length,
      proposals: total,
      enacted,
      reverted,
      rejectionRate: total === 0 ? 0 : Math.round((rejected / total) * 100) / 100,
    };
  }

  /** Snapshot of dimensions and proposals. */
  snapshot(): {
    dimensions: readonly EvolutionDimension[];
    proposals: readonly ChangeProposal[];
    level: EvolutionLoopOptions["level"];
  } {
    return {
      dimensions: this.order
        .map((id) => this.dimensionMap.get(id))
        .filter((d): d is EvolutionDimension => d !== undefined),
      proposals: [...this.proposals],
      level: this.level,
    };
  }
}
