/**
 * Research budgets, spend accounting and degradation ranking.
 *
 * Every project runs under hard ceilings: sources admitted, claims stored,
 * edges written, wall time, report characters and replan passes. The budget
 * controller is the only component that authorizes charges, records every
 * attempt in a spend ledger and ranks what to drop when a ceiling is hit.
 * Degradation order is deterministic and explicit.
 */

import type {
  ClaimRecord,
  DossierSection,
  DropRecord,
  DropKind,
  Millis,
  ResearchBudget,
  SourceRecord,
  SpendEntry,
  SpendKind,
  SupportEdge,
} from "./types";
import type { ResearchConfig } from "./config";

/** Port for the spend and drop ledger. */
export interface SpendStore {
  insertSpend(entry: SpendEntry): void;
  insertDrops(records: readonly DropRecord[]): void;
  spendTotals(): Partial<Record<SpendKind, number>>;
}

/** In-memory spend store. */
export function createSpendStore(): SpendStore {
  const entries: SpendEntry[] = [];
  const drops: DropRecord[] = [];
  return {
    insertSpend(entry) {
      entries.push(entry);
    },
    insertDrops(records) {
      drops.push(...records);
    },
    spendTotals() {
      const totals: Partial<Record<SpendKind, number>> = {};
      for (const entry of entries) {
        if (entry.within) totals[entry.kind] = (totals[entry.kind] ?? 0) + entry.amount;
      }
      return totals;
    },
  };
}

/** Resolve a budget from config defaults plus per-project overrides. */
export function resolveBudget(
  config: ResearchConfig,
  overrides?: Partial<ResearchBudget>,
): ResearchBudget {
  const defaults = config.budget;
  const pick = (value: number | undefined, fallback: number, min: number, max: number): number => {
    if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback;
    return Math.min(max, Math.max(min, Math.round(value)));
  };
  return {
    maxSources: pick(overrides?.maxSources, defaults.maxSources, 2, 500),
    maxClaims: pick(overrides?.maxClaims, defaults.maxClaims, 10, 20_000),
    maxEdges: pick(overrides?.maxEdges, defaults.maxEdges, 20, 100_000),
    maxWallMs: pick(overrides?.maxWallMs, defaults.maxWallMs, 1_000, 3_600_000),
    maxReportChars: pick(overrides?.maxReportChars, defaults.maxReportChars, 1_000, 2_000_000),
    maxReplans: overrides?.maxReplans !== undefined && Number.isFinite(overrides.maxReplans) && overrides.maxReplans >= 0
      ? Math.min(6, Math.round(overrides.maxReplans))
      : defaults.maxReplans,
  };
}

/** Ranked drop candidate. */
export interface DropCandidate<T> {
  readonly item: T;
  readonly rank: number;
  readonly reason: string;
}

/** Budget controller for one project. */
export class BudgetController {
  private readonly spend = new Map<SpendKind, number>([
    ["sources", 0],
    ["claims", 0],
    ["edges", 0],
    ["time", 0],
    ["report_chars", 0],
    ["replans", 0],
  ]);
  private degraded = false;

  constructor(
    private readonly deps: {
      readonly now: () => Millis;
      readonly newId: (prefix: string) => string;
      readonly store: SpendStore;
      readonly config: ResearchConfig;
    },
    private readonly budget: ResearchBudget,
  ) {}

  /** Rebuild a controller from persisted totals. */
  static forProject(
    deps: ConstructorParameters<typeof BudgetController>[0],
    budget: ResearchBudget,
  ): BudgetController {
    const controller = new BudgetController(deps, budget);
    const totals = deps.store.spendTotals();
    for (const [kind, total] of Object.entries(totals) as readonly [SpendKind, number][]) {
      controller.spend.set(kind, total);
    }
    return controller;
  }

  /** Attempt a charge. Every attempt is recorded; only accepted ones count. */
  charge(kind: SpendKind, amount: number, note: string): boolean {
    const current = this.spend.get(kind) ?? 0;
    const limit = this.limitFor(kind);
    const next = current + amount;
    const within = next <= limit;
    this.deps.store.insertSpend({
      id: this.deps.newId("spend"),
      kind,
      amount,
      limit,
      within,
      note,
      at: this.deps.now(),
    });
    if (within) this.spend.set(kind, next);
    else this.degraded = true;
    return within;
  }

  /** True when an amount would fit the remaining headroom. */
  wouldFit(kind: SpendKind, amount: number): boolean {
    return (this.spend.get(kind) ?? 0) + amount <= this.limitFor(kind);
  }

  /** Consumed-to-limit ratio for one kind. */
  utilization(kind: SpendKind): number {
    const limit = this.limitFor(kind);
    return limit <= 0 ? 0 : (this.spend.get(kind) ?? 0) / limit;
  }

  /** True once any ceiling has been refused. */
  get isDegraded(): boolean {
    return this.degraded;
  }

  /** Remaining wall-clock budget in ms. */
  remainingTime(): number {
    return this.limitFor("time") - (this.spend.get("time") ?? 0);
  }

  /** Limit for one spend kind. */
  limitFor(kind: SpendKind): number {
    switch (kind) {
      case "sources":
        return this.budget.maxSources;
      case "claims":
        return this.budget.maxClaims;
      case "edges":
        return this.budget.maxEdges;
      case "time":
        return this.budget.maxWallMs;
      case "report_chars":
        return this.budget.maxReportChars;
      case "replans":
        return this.budget.maxReplans;
      default:
        return 0;
    }
  }

  /** Rank sources by drop priority: retracted first, then below-floor, then score. */
  rankSourcesForDrop(sources: readonly SourceRecord[]): readonly DropCandidate<SourceRecord>[] {
    const floor = this.deps.config.credibilityFloor;
    const ranked = [...sources].sort((a, b) => {
      if (a.retracted !== b.retracted) return a.retracted ? -1 : 1;
      const aBelow = a.credibility.score < floor ? 0 : 1;
      const bBelow = b.credibility.score < floor ? 0 : 1;
      if (aBelow !== bBelow) return aBelow - bBelow;
      if (a.credibility.score !== b.credibility.score) {
        return a.credibility.score - b.credibility.score;
      }
      return a.ingestedAt - b.ingestedAt;
    });
    return ranked.map((source, index) => ({
      item: source,
      rank: index + 1,
      reason: source.retracted
        ? "retracted source — excluded from evidence pool"
        : source.credibility.score < floor
          ? `credibility ${source.credibility.score.toFixed(2)} below floor ${floor.toFixed(2)}`
          : `lowest-ranked source under budget pressure (score ${source.credibility.score.toFixed(2)})`,
    }));
  }

  /** Rank claims for drop: single-source low-score claims first. */
  rankClaimsForDrop(
    claims: readonly ClaimRecord[],
    corroboratedIds: ReadonlySet<string>,
  ): readonly DropCandidate<ClaimRecord>[] {
    const ranked = [...claims].sort((a, b) => {
      const aCorr = corroboratedIds.has(a.id) ? 1 : 0;
      const bCorr = corroboratedIds.has(b.id) ? 1 : 0;
      if (aCorr !== bCorr) return aCorr - bCorr;
      if (a.score !== b.score) return a.score - b.score;
      return a.createdAt - b.createdAt;
    });
    return ranked.map((claim, index) => ({
      item: claim,
      rank: index + 1,
      reason: `low-scoring ${corroboratedIds.has(claim.id) ? "corroborated" : "single-source"} claim (score ${claim.score.toFixed(2)})`,
    }));
  }

  /** Rank edges for drop: low-weight support noise before refutes. */
  rankEdgesForDrop(edges: readonly SupportEdge[]): readonly DropCandidate<SupportEdge>[] {
    const ranked = [...edges].sort((a, b) => {
      if (a.stance !== b.stance) return a.stance === "refute" ? 1 : -1;
      if (a.weight !== b.weight) return a.weight - b.weight;
      return a.createdAt - b.createdAt;
    });
    return ranked.map((edge, index) => ({
      item: edge,
      rank: index + 1,
      reason: `low-weight ${edge.stance} edge (${edge.weight.toFixed(2)}) under edge-budget pressure`,
    }));
  }

  /** Rank sections for drop: optional kinds first, core kinds never. */
  rankSectionsForDrop(sections: readonly DossierSection[]): readonly DropCandidate<DossierSection>[] {
    const core = new Set(["background", "evidence"]);
    const order = ["open_questions", "methodology", "contradictions"];
    const ranked = sections
      .filter((section) => !core.has(section.kind))
      .sort((a, b) => {
        const aIndex = order.indexOf(a.kind);
        const bIndex = order.indexOf(b.kind);
        if (aIndex !== bIndex) return bIndex - aIndex;
        return a.confidence - b.confidence;
      });
    return ranked.map((section, index) => ({
      item: section,
      rank: index + 1,
      reason: `${section.kind} section dropped under report-size pressure (confidence ${section.confidence.toFixed(2)})`,
    }));
  }

  /** Record a drop wave from pre-ranked candidates. */
  recordDrops<T extends { readonly id?: string }>(
    candidates: readonly { readonly rank: number; readonly reason: string }[],
    kind: DropKind,
    refs: readonly (readonly [T, string | null])[],
    count: number,
  ): readonly DropRecord[] {
    const at = this.deps.now();
    const records: DropRecord[] = [];
    const limit = Math.min(count, candidates.length, refs.length);
    for (let index = 0; index < limit; index++) {
      const candidate = candidates[index];
      const ref = refs[index];
      if (candidate === undefined || ref === undefined) continue;
      records.push({
        id: this.deps.newId("drop"),
        kind,
        refId: ref[1],
        reason: candidate.reason,
        rank: candidate.rank,
        at,
      });
    }
    this.deps.store.insertDrops(records);
    return records;
  }

  /** Current spend snapshot. */
  snapshot(): Readonly<Record<SpendKind, number>> {
    return {
      sources: this.spend.get("sources") ?? 0,
      claims: this.spend.get("claims") ?? 0,
      edges: this.spend.get("edges") ?? 0,
      time: this.spend.get("time") ?? 0,
      report_chars: this.spend.get("report_chars") ?? 0,
      replans: this.spend.get("replans") ?? 0,
    };
  }
}
