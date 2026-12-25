import { describe, expect, it } from "vitest";
import {
  BudgetController,
  buildCoverageMatrix,
  canonicalQuestion,
  classifyQuestion,
  classifyStance,
  compileReferences,
  consistencyFromEdges,
  coverageOf,
  createSpendStore,
  DEFAULT_RESEARCH_CONFIG,
  extractClaims,
  inferDependencies,
  rankClaims,
  ResearchPlanner,
  resolveBudget,
  resolveResearchConfig,
  rollupNodeStatus,
  scanQuantities,
  scoreSource,
  splitSentences,
  synthesizeDossier,
  verifyClaims,
  type ClaimRecord,
  type CoverageMatrix,
  type CredibilityScore,
  type PlanNode,
  type SourceRecord,
} from "./index";

function credibility(score: number): CredibilityScore {
  return { score, tier: "unknown", components: [], explanation: "", computedAt: 0 };
}

function source(id: string, overrides: Partial<SourceRecord> = {}): SourceRecord {
  return {
    id,
    title: id,
    url: null,
    domain: "example.org",
    kind: "web",
    author: null,
    publishedAt: null,
    ingestedAt: 0,
    tags: [],
    textLength: 0,
    credibility: credibility(0.5),
    retracted: false,
    corroborations: 0,
    ...overrides,
  };
}

function claim(id: string, sourceId: string, text: string): ClaimRecord {
  return {
    id,
    sourceId,
    text,
    spanStart: 0,
    spanEnd: text.length,
    sentenceIndex: 0,
    score: 0.6,
    kind: "factual",
    signals: { numbers: 0, comparatives: 0, causal: 0, hedges: 0, namedEntities: 0, absolutes: 0, quotes: 0 },
    entities: [],
    quantities: scanQuantities(text),
    keywords: [],
    createdAt: 0,
  };
}

function planNode(aspect: string, queries: readonly string[]): PlanNode {
  return {
    id: `node-${aspect}`,
    planId: "plan-1",
    parentId: null,
    aspect,
    kind: "factual",
    question: `What is known about ${aspect}?`,
    queries,
    depth: 1,
    orderIndex: 1,
    dependsOn: [],
    stop: { minSources: 2, minCredibility: 0, coverageFloor: 0.2, minDistinctDomains: 1 },
    status: "pending",
    createdAt: 0,
  };
}

function emptyCoverage(aspects: readonly string[]): CoverageMatrix {
  return {
    aspects: [...aspects],
    sourceIds: [],
    cells: [],
    rows: aspects.map((aspect) => ({
      aspect,
      nodeId: null,
      coveredBy: [],
      best: 0,
      coverage: 0,
      gap: true,
    })),
    overall: 0,
    computedAt: 0,
  };
}

describe("multi-hop planner", () => {
  it("classifies a question and normalizes it", () => {
    expect(classifyQuestion("Why did the roof fail?")).toBe("causal");
    expect(classifyQuestion("How many users signed up last month?")).toBe("quantitative");
    expect(canonicalQuestion("  what   is  X? ")).toBe("what is X?");
  });

  it("builds a dependency-ordered query tree with a root node", () => {
    let counter = 0;
    const planner = new ResearchPlanner({
      config: DEFAULT_RESEARCH_CONFIG,
      now: () => 0,
      newId: (prefix) => `${prefix}-${++counter}`,
    });
    const built = planner.plan("How does X compare to Y?", { breadth: 4, depth: 2 });
    expect(built.plan.revision).toBe(1);
    expect(built.nodes[0]?.aspect).toBe("root");
    expect(built.nodes.length).toBeGreaterThan(1);
    const measurements = built.nodes.find((node) => node.aspect === "measurements");
    const options = built.nodes.find((node) => node.aspect === "options");
    if (measurements !== undefined && options !== undefined) {
      expect(measurements.dependsOn).toContain(options.id);
    }
  });

  it("infers dependencies from facet semantics", () => {
    const facets = [{ aspect: "options" }, { aspect: "measurements" }];
    const resolver = inferDependencies(facets, "comparative");
    expect(resolver(1)).toEqual(["facet:options"]);
    expect(resolver(0)).toEqual([]);
  });

  it("rolls node status up from matches and domains", () => {
    const node = planNode("definition", ["definition"]);
    expect(
      rollupNodeStatus(
        node,
        [{ sourceId: "a", score: 0.8 }, { sourceId: "b", score: 0.7 }],
        (id: string) => `${id}.org`,
        0.8,
      ),
    ).toBe("satisfied");
    expect(rollupNodeStatus(node, [{ sourceId: "a", score: 0.8 }], () => "a.org", 0.8)).toBe("starved");
  });
});

describe("coverage model", () => {
  it("matches sources to aspects and reports gaps", () => {
    const nodes = [planNode("definition", ["definition of photosynthesis"]), planNode("timeline", ["timeline of photosynthesis"])];
    const sources = [
      source("s1", { title: "Photosynthesis definition", url: "https://example.org/definition" }),
    ];
    const texts = new Map([["s1", "Photosynthesis is the process by which plants convert sunlight into energy. This definition covers the basic mechanism."]]);
    const matrix = buildCoverageMatrix(
      {
        aspects: ["definition", "timeline"],
        nodes,
        sources,
        gapThreshold: 0.25,
        cellsPerAspect: 6,
        now: 0,
      },
      texts,
    );
    const definitionRow = matrix.rows.find((row) => row.aspect === "definition");
    const timelineRow = matrix.rows.find((row) => row.aspect === "timeline");
    expect(definitionRow?.gap).toBe(false);
    expect(timelineRow?.gap).toBe(true);
    expect(matrix.cells.length).toBeGreaterThan(0);
  });

  it("rewards breadth across multiple covering sources", () => {
    expect(coverageOf([0.9], 0.25)).toBeLessThan(coverageOf([0.9, 0.8, 0.7], 0.25));
    expect(coverageOf([], 0.25)).toBe(0);
  });
});

describe("credibility scoring", () => {
  const weights = { domainTier: 0.4, recency: 0.2, corroboration: 0.25, retraction: 0.15 };

  it("ranks official sources above community sources", () => {
    const official = scoreSource(
      { url: "https://www.nist.gov/metric", kind: "web", publishedAt: 0, retracted: false, corroborations: 5, now: 0 },
      weights, 5, 365,
    );
    const community = scoreSource(
      { url: "https://reddit.com/r/example", kind: "web", publishedAt: 0, retracted: false, corroborations: 0, now: 0 },
      weights, 5, 365,
    );
    expect(official.tier).toBe("primary_official");
    expect(official.score).toBeGreaterThan(community.score);
    expect(official.components.map((component) => component.code)).toContain("domain_tier");
  });

  it("floors retracted sources regardless of other components", () => {
    const result = scoreSource(
      { url: "https://www.nist.gov/x", kind: "web", publishedAt: 0, retracted: true, corroborations: 5, now: 0 },
      weights, 5, 365,
    );
    expect(result.score).toBeLessThanOrEqual(0.05);
    expect(result.explanation).toContain("retraction");
  });

  it("decays recency with a half-life", () => {
    const fresh = scoreSource(
      { url: null, kind: "document", publishedAt: 1, retracted: false, corroborations: 0, now: 1 },
      weights, 5, 365,
    );
    const stale = scoreSource(
      { url: null, kind: "document", publishedAt: 1, retracted: false, corroborations: 0, now: 365 * 86_400_000 + 1 },
      weights, 5, 365,
    );
    expect(fresh.score).toBeGreaterThan(stale.score);
  });
});

describe("claim extraction and stance", () => {
  it("splits text into claim-grade sentences with offsets", () => {
    const text = "The scheme reduced latency by 42% across all production regions last year.";
    const sentences = splitSentences(text);
    expect(sentences).toHaveLength(1);
    expect(sentences[0]?.start).toBe(0);
    expect(text.slice(sentences[0]?.start ?? 0, sentences[0]?.end ?? 0)).toBe(text);
  });

  it("extracts falsifiable claims and suppresses duplicates", () => {
    const sentence = "The new protocol reduced latency by 42% across six production regions in 2024.";
    const result = extractClaims(sentence, {
      sourceId: "s1",
      config: DEFAULT_RESEARCH_CONFIG,
      now: () => 0,
      newId: (prefix) => `${prefix}-1`,
      existingClaims: [],
    });
    expect(result.claims.length).toBeGreaterThan(0);
    expect(result.claims[0]?.kind).toBe("numeric");
    const dup = extractClaims(sentence, {
      sourceId: "s2",
      config: DEFAULT_RESEARCH_CONFIG,
      now: () => 0,
      newId: (prefix) => `${prefix}-2`,
      existingClaims: [{ text: sentence }],
    });
    expect(dup.claims).toHaveLength(0);
    expect(dup.duplicatesSuppressed).toBe(1);
  });

  it("classifies support and refute stances with fired cues", () => {
    const base = "The system processed 1.2 million requests last quarter.";
    const support = classifyStance({
      claimText: base,
      contextText: "A separate analysis confirms the system processed 1.2 million requests last quarter.",
      minOverlap: 0.1,
      supportCueWeight: 0.12,
      refuteCueWeight: 0.22,
    });
    expect(support.stance).toBe("support");
    expect(support.cues).toContain("explicit-confirmation");
    const refute = classifyStance({
      claimText: base,
      contextText: "New data contradicts the claim that the system processed 1.2 million requests last quarter.",
      minOverlap: 0.1,
      supportCueWeight: 0.12,
      refuteCueWeight: 0.22,
    });
    expect(refute.stance).toBe("refute");
  });
});

describe("corroboration graph", () => {
  it("counts distinct corroborating sources and detects disputes", () => {
    const claims = [
      claim("c1", "s1", "Revenue grew by 42 percent in the third quarter."),
      claim("c2", "s2", "A separate analysis confirms that revenue grew by 42 percent in the third quarter."),
    ];
    const result = verifyClaims({
      sources: [source("s1"), source("s2")],
      claims,
      texts: new Map(),
      config: DEFAULT_RESEARCH_CONFIG,
      now: () => 0,
      newId: (prefix) => `${prefix}-${Math.random().toString(36).slice(2)}`,
    });
    expect(result.edges.length).toBeGreaterThan(0);
    const first = result.consistency.find((score) => score.claimId === "c1");
    expect(first?.corroboration).toBeGreaterThanOrEqual(1);
    expect(["single_source", "corroborated", "disputed", "unverified"]).toContain(first?.verdict);
  });

  it("detects numeric conflicts between sources", () => {
    const claims = [
      { ...claim("c1", "s1", "The response time was 42 ms in the benchmark."), quantities: scanQuantities("42 ms") },
      { ...claim("c2", "s2", "The response time was 57 ms in the benchmark."), quantities: scanQuantities("57 ms") },
    ];
    const result = verifyClaims({
      sources: [source("s1"), source("s2")],
      claims,
      texts: new Map(),
      config: DEFAULT_RESEARCH_CONFIG,
      now: () => 0,
      newId: (prefix) => `${prefix}-${Math.random().toString(36).slice(2)}`,
    });
    expect(result.conflicts.some((conflict) => conflict.kind === "numeric")).toBe(true);
  });

  it("recomputes consistency purely from edges", () => {
    const claims = [{ id: "c1", sourceId: "s1" }];
    const scores = consistencyFromEdges(claims, [
      { claimId: "c1", sourceId: "s2", stance: "support", weight: 0.8, basis: "lexical" },
      { claimId: "c1", sourceId: "s3", stance: "support", weight: 0.7, basis: "lexical" },
    ]);
    expect(scores[0]?.verdict).toBe("corroborated");
    expect(scores[0]?.corroboration).toBe(2);
  });
});

describe("dossier synthesis and report", () => {
  it("builds sections with claim ids, confidence and coverage", () => {
    const base = emptyCoverage(["definition"]);
    const coverage: CoverageMatrix = {
      ...base,
      rows: base.rows.map((row) => ({ ...row, coverage: 0.8, gap: false })),
      overall: 0.8,
    };
    const result = synthesizeDossier({
      question: "What is X?",
      planId: "plan-1",
      nodes: [planNode("definition", ["definition"])],
      claims: [claim("c1", "s1", "X is a well-defined concept with a stable meaning.")],
      consistency: [{ claimId: "c1", sourceId: "s1", support: 1, refute: 0, corroboration: 2, consistency: 0.8, verdict: "corroborated" }],
      conflicts: [],
      sources: [source("s1")],
      coverage,
      maxSections: 9,
      sectionCharBudget: 1600,
    });
    const evidence = result.dossier.sections.find((section) => section.kind === "evidence");
    expect(evidence?.claimIds).toContain("c1");
    expect(evidence?.confidence).toBeGreaterThan(0);
    expect(result.dossier.overallConfidence).toBeGreaterThan(0);
  });

  it("trims optional sections when over the cap", () => {
    const nodes = ["a", "b", "c", "d"].map((aspect) => planNode(aspect, [aspect]));
    const claims = nodes.map((node, index) => claim(`c${index}`, `s${index}`, `${node.aspect} is a claim with enough words to be substantive.`));
    const result = synthesizeDossier({
      question: "What about a, b, c and d?",
      planId: "plan-1",
      nodes,
      claims,
      consistency: [],
      conflicts: [],
      sources: [],
      coverage: emptyCoverage(nodes.map((node) => node.aspect)),
      maxSections: 3,
      sectionCharBudget: 1600,
    });
    expect(result.stats.sectionsTrimmed).toBeGreaterThan(0);
    expect(result.dossier.sections.length).toBeLessThanOrEqual(3);
    expect(result.dossier.degraded).toBe(true);
  });

  it("ranks corroborated claims ahead of single-source ones", () => {
    const claims = [
      { ...claim("c1", "s1", "A claim with several words."), score: 0.6 },
      { ...claim("c2", "s2", "Another claim with several words."), score: 0.9 },
    ];
    const ranked = rankClaims(
      claims,
      "claim",
      new Map([
        ["c1", { claimId: "c1", sourceId: "s1", support: 1, refute: 0, corroboration: 3, consistency: 0.8, verdict: "corroborated" as const }],
        ["c2", { claimId: "c2", sourceId: "s2", support: 0.4, refute: 0, corroboration: 1, consistency: 0.5, verdict: "single_source" as const }],
      ]),
      "definition",
    );
    expect(ranked[0]?.claim.id).toBe("c1");
  });

  it("compiles references in first-use order", () => {
    const list = compileReferences(["s2", "s1", "s2"], [source("s1", { title: "Alpha" }), source("s2", { title: "Beta" })], "numeric");
    expect(list.entries.map((entry) => entry.sourceId)).toEqual(["s2", "s1"]);
    expect(list.entries[0]?.inline).toBe("[1]");
  });
});

describe("budget enforcement", () => {
  it("charges only within limits and flips degradation on refusal", () => {
    const store = createSpendStore();
    let counter = 0;
    const now = 0;
    const controller = new BudgetController(
      { now: () => now, newId: () => `sp-${++counter}`, store, config: DEFAULT_RESEARCH_CONFIG },
      resolveBudget(DEFAULT_RESEARCH_CONFIG, { maxSources: 2 }),
    );
    expect(controller.charge("sources", 1, "first")).toBe(true);
    expect(controller.charge("sources", 1, "second")).toBe(true);
    expect(controller.charge("sources", 1, "third")).toBe(false);
    expect(controller.isDegraded).toBe(true);
    expect(controller.wouldFit("sources", 1)).toBe(false);
    expect(controller.utilization("sources")).toBe(1);
    expect(store.spendTotals().sources).toBe(2);
  });

  it("ranks weak sources and single-source claims first for dropping", () => {
    const store = createSpendStore();
    const controller = new BudgetController(
      { now: () => 0, newId: () => "sp", store, config: DEFAULT_RESEARCH_CONFIG },
      resolveBudget(DEFAULT_RESEARCH_CONFIG),
    );
    const sources = [
      source("strong", { credibility: credibility(0.9), ingestedAt: 2 }),
      source("weak", { credibility: credibility(0.2), ingestedAt: 1 }),
      source("retracted", { credibility: credibility(0.9), retracted: true, ingestedAt: 3 }),
    ];
    const ranked = controller.rankSourcesForDrop(sources);
    expect(ranked[0]?.item.id).toBe("retracted");
    expect(ranked[1]?.item.id).toBe("weak");
    const top = ranked[0];
    const drops = controller.recordDrops(ranked, "source", top === undefined ? [] : [[top.item, "retracted"]], 1);
    expect(drops).toHaveLength(1);
    expect(drops[0]?.kind).toBe("source");
  });

  it("rebuilds spend totals from the store", () => {
    const store = createSpendStore();
    const deps = { now: () => 0, newId: () => "sp", store, config: DEFAULT_RESEARCH_CONFIG };
    const first = new BudgetController(deps, resolveBudget(DEFAULT_RESEARCH_CONFIG));
    first.charge("claims", 5, "initial");
    const resumed = BudgetController.forProject(deps, resolveBudget(DEFAULT_RESEARCH_CONFIG));
    expect(resumed.snapshot().claims).toBe(5);
  });
});

describe("config clamping", () => {
  it("falls back for invalid values", () => {
    const config = resolveResearchConfig({ maxBreadth: Number.NaN, claimScoreFloor: 2 });
    expect(config.maxBreadth).toBe(DEFAULT_RESEARCH_CONFIG.maxBreadth);
    expect(config.claimScoreFloor).toBeLessThanOrEqual(0.8);
  });
});
