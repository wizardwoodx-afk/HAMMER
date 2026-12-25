/**
 * Multi-hop research planner.
 *
 * A root question becomes a query tree of aspects. Each node carries a
 * sub-question, search queries, dependency edges on other nodes and a stop
 * condition. Dependencies encode multi-hop ordering, for example a
 * measurements node must be answered after the options it measures.
 * Replanning produces a new immutable plan revision seeded from coverage
 * gaps instead of editing the prior tree in place.
 *
 * The clock and id factory are injected; everything else is pure.
 */

import type {
  Millis,
  GapReport,
  PlanNode,
  QuestionKind,
  ReplanSuggestion,
  ResearchPlan,
  StopCondition,
} from "./types";
import { contentTokens, keyphrases, lightStem, tokenize } from "./textstats";
import { analyzeGaps, buildCoverageMatrix, suggestReplans } from "./coverage";
import type { ResearchConfig } from "./config";

/** Signals per question kind, ordered by taxonomy priority. */
const KIND_SIGNALS: Readonly<Record<QuestionKind, readonly (readonly [RegExp, number])[]>> = Object.freeze({
  definitional: [
    [/\b(?:what is|what are|what does .* mean|define|definition of|meaning of)\b/i, 0.5],
    [/\b(?:what is the difference between .* and)\b/i, 0.2],
  ],
  causal: [
    [/\b(?:why|how does .* affect|what causes|what caused|what led to|consequences of|impact of|effect of|effects of)\b/i, 0.55],
    [/\b(?:because of|due to|driven by)\b/i, 0.25],
  ],
  comparative: [
    [/\b(?:compare|comparison|versus|vs\.?|better|worse|which is more|which .* best|difference between)\b/i, 0.5],
    [/\b(?:pros and cons|trade-?offs)\b/i, 0.3],
  ],
  temporal: [
    [/\b(?:when did|when will|timeline|history of|evolution of|since when|how long|what year)\b/i, 0.5],
    [/\b(?:latest|recent|current state|over time)\b/i, 0.2],
  ],
  quantitative: [
    [/\b(?:how many|how much|what percentage|what fraction|how fast|how big|what share|what number)\b/i, 0.55],
    [/\b(?:statistics|figures|data on|number of)\b/i, 0.3],
  ],
  procedural: [
    [/\b(?:how to|how do (?:i|you|we)|steps to|process for|procedure for|guide to|workflow for)\b/i, 0.55],
  ],
  evaluative: [
    [/\b(?:should|is it worth|is .* good|is .* safe|risks of|benefits of|worth it|recommend)\b/i, 0.5],
    [/\b(?:assess|evaluate|rating|outlook|forecast for)\b/i, 0.28],
  ],
  factual: [
    [/\b(?:who is|who was|where is|which company|which country|name of)\b/i, 0.45],
    [/\b(?:did|does|is|are|will)\b/i, 0.12],
  ],
});

/** Classify a question into one of the eight kinds. */
export function classifyQuestion(question: string): QuestionKind {
  let best: QuestionKind = "factual";
  let bestScore = 0;
  for (const [kind, signals] of Object.entries(KIND_SIGNALS) as readonly [
    QuestionKind,
    readonly (readonly [RegExp, number])[],
  ][]) {
    let score = 0;
    for (const [pattern, strength] of signals) {
      if (pattern.test(question)) score += strength;
    }
    if (score > bestScore) {
      best = kind;
      bestScore = score;
    }
  }
  return best;
}

/** One child-node template used during expansion. */
export interface FacetTemplate {
  readonly aspect: string;
  readonly label: string;
  readonly template: (subject: string) => string;
  readonly essential: boolean;
  readonly kind: QuestionKind;
}

/** Extract the subject of a question as content keywords. */
export function questionSubject(question: string): string {
  const tokens = contentTokens(question);
  if (tokens.length === 0) return question.replace(/\?+$/, "").trim();
  return tokens.slice(0, 6).join(" ");
}

/** Facets per question kind, essential ones first. */
export function facetsFor(kind: QuestionKind): readonly FacetTemplate[] {
  switch (kind) {
    case "definitional":
      return [
        { aspect: "definition", label: "Canonical definition", essential: true, kind: "definitional", template: (x) => `What is the canonical definition of ${x}?` },
        { aspect: "boundary", label: "Scope and boundaries", essential: true, kind: "definitional", template: (x) => `What is included in and excluded from ${x}?` },
        { aspect: "usage", label: "Practice", essential: false, kind: "factual", template: (x) => `How is ${x} used in practice, and by whom?` },
        { aspect: "misconceptions", label: "Misconceptions", essential: false, kind: "evaluative", template: (x) => `What are common misconceptions about ${x}?` },
      ];
    case "causal":
      return [
        { aspect: "mechanism", label: "Primary mechanism", essential: true, kind: "causal", template: (x) => `What is the primary mechanism through which ${x}?` },
        { aspect: "evidence", label: "Evidence for causation", essential: true, kind: "quantitative", template: (x) => `What quantitative evidence supports the causal claim that ${x}?` },
        { aspect: "counterevidence", label: "Rival causes", essential: true, kind: "causal", template: (x) => `What rival explanations or counter-evidence exist for ${x}?` },
        { aspect: "magnitude", label: "Effect magnitude", essential: false, kind: "quantitative", template: (x) => `How large is the estimated effect of ${x}?` },
        { aspect: "stakeholders", label: "Affected groups", essential: false, kind: "factual", template: (x) => `Which groups are most affected by ${x}?` },
      ];
    case "comparative":
      return [
        { aspect: "options", label: "Options", essential: true, kind: "factual", template: (x) => `Which specific options does the question about ${x} refer to?` },
        { aspect: "criteria", label: "Comparison criteria", essential: true, kind: "definitional", template: (x) => `What criteria are used to evaluate ${x}?` },
        { aspect: "measurements", label: "Per-option measurements", essential: true, kind: "quantitative", template: (x) => `What measured performance data exists for ${x}?` },
        { aspect: "tradeoffs", label: "Trade-offs", essential: false, kind: "evaluative", template: (x) => `What trade-offs accompany each side of ${x}?` },
        { aspect: "consensus", label: "Expert consensus", essential: false, kind: "evaluative", template: (x) => `What is the current expert consensus on ${x}?` },
      ];
    case "temporal":
      return [
        { aspect: "timeline", label: "Key dates", essential: true, kind: "temporal", template: (x) => `What are the key dated events for ${x}?` },
        { aspect: "origin", label: "Origin", essential: true, kind: "temporal", template: (x) => `When did ${x} begin, and what is the earliest record?` },
        { aspect: "trajectory", label: "Trajectory", essential: true, kind: "temporal", template: (x) => `How has ${x} changed over time, and at what turning points?` },
        { aspect: "forecast", label: "Outlook", essential: false, kind: "evaluative", template: (x) => `What is the forward-looking outlook for ${x}?` },
      ];
    case "quantitative":
      return [
        { aspect: "current_value", label: "Current value", essential: true, kind: "quantitative", template: (x) => `What is the most recent measured value for ${x}?` },
        { aspect: "source_of_record", label: "Source of record", essential: true, kind: "definitional", template: (x) => `Which authority publishes the canonical figures for ${x}?` },
        { aspect: "trend", label: "Trend", essential: true, kind: "quantitative", template: (x) => `How has the value of ${x} trended over time?` },
        { aspect: "disagreement", label: "Disagreeing estimates", essential: false, kind: "quantitative", template: (x) => `Which published estimates of ${x} disagree, and by how much?` },
      ];
    case "procedural":
      return [
        { aspect: "steps", label: "Canonical steps", essential: true, kind: "procedural", template: (x) => `What are the canonical steps for ${x}?` },
        { aspect: "prerequisites", label: "Prerequisites", essential: true, kind: "factual", template: (x) => `What prerequisites are needed before ${x}?` },
        { aspect: "pitfalls", label: "Failure modes", essential: false, kind: "evaluative", template: (x) => `What are the common failure modes when doing ${x}?` },
        { aspect: "validation", label: "Success criteria", essential: false, kind: "procedural", template: (x) => `How is success verified after ${x}?` },
      ];
    case "evaluative":
      return [
        { aspect: "arguments_for", label: "Case for", essential: true, kind: "evaluative", template: (x) => `What is the strongest evidence in favor regarding ${x}?` },
        { aspect: "arguments_against", label: "Case against", essential: true, kind: "evaluative", template: (x) => `What is the strongest evidence against regarding ${x}?` },
        { aspect: "risks", label: "Risks", essential: true, kind: "evaluative", template: (x) => `What risks are associated with ${x}?` },
        { aspect: "benefits", label: "Benefits", essential: false, kind: "evaluative", template: (x) => `What benefits are documented for ${x}?` },
        { aspect: "decision_criteria", label: "Decision criteria", essential: false, kind: "procedural", template: (x) => `What criteria should drive a decision about ${x}?` },
      ];
    case "factual":
    default:
      return [
        { aspect: "answer", label: "Direct answer", essential: true, kind: "factual", template: (x) => `What is the direct, sourced answer about ${x}?` },
        { aspect: "context", label: "Context", essential: true, kind: "factual", template: (x) => `What context is needed to interpret ${x}?` },
        { aspect: "actors", label: "Key actors", essential: false, kind: "factual", template: (x) => `Which people and organizations are central to ${x}?` },
        { aspect: "related_debate", label: "Debate", essential: false, kind: "evaluative", template: (x) => `What debate surrounds ${x}?` },
      ];
  }
}

/** Derive up to three short search queries from a question. */
export function deriveQueries(question: string): readonly string[] {
  const queries: string[] = [];
  const cleaned = question.replace(/\?+$/, "").trim();
  if (cleaned.length > 0) queries.push(cleaned);
  const subject = questionSubject(question);
  if (subject.length > 0 && subject !== cleaned.toLowerCase()) queries.push(subject);
  const keywords = keyphrases(question, 4);
  if (keywords.length >= 2) queries.push(keywords.slice(0, 4).join(" "));
  return queries.slice(0, 3);
}

const STOP_ADJUST: Readonly<Record<QuestionKind, number>> = Object.freeze({
  quantitative: 1.5,
  causal: 1.25,
  factual: 1,
  definitional: 1,
  comparative: 1.25,
  temporal: 1,
  procedural: 0.75,
  evaluative: 0.75,
});

/** Derive a stop condition from defaults and question kind. */
export function deriveStopCondition(
  kind: QuestionKind,
  defaults: StopCondition,
  overrides: Partial<StopCondition> = {},
): StopCondition {
  const factor = STOP_ADJUST[kind];
  const base: StopCondition = {
    minSources: Math.max(1, Math.round(defaults.minSources * factor)),
    minCredibility: defaults.minCredibility,
    coverageFloor: defaults.coverageFloor,
    minDistinctDomains: Math.max(1, Math.round(defaults.minDistinctDomains * (factor >= 1 ? 1 : 0.75))),
  };
  return {
    minSources: overrides.minSources ?? base.minSources,
    minCredibility: overrides.minCredibility ?? base.minCredibility,
    coverageFloor: overrides.coverageFloor ?? base.coverageFloor,
    minDistinctDomains: overrides.minDistinctDomains ?? base.minDistinctDomains,
  };
}

/** Distinct entity-like tokens of a question. */
export function questionEntities(question: string): readonly string[] {
  const entities = new Set<string>();
  for (const token of tokenize(question)) {
    if (/^\d+([.,]\d+)?$/.test(token)) entities.add(token);
  }
  const camel = question.match(/\b[A-Z][a-z]+(?:[A-Z][a-z]+)+\b/g);
  if (camel !== null) for (const word of camel) entities.add(word);
  return [...entities];
}

/**
 * Multi-hop dependency inference. Returns facet-aspect markers that the
 * planner resolves to node ids after all ids are allocated.
 */
export function inferDependencies(
  facets: readonly { readonly aspect: string }[],
  kind: QuestionKind,
): (index: number) => readonly string[] {
  const optionIndex = facets.findIndex((facet) => facet.aspect === "options");
  const measurementIndex = facets.findIndex((facet) => facet.aspect === "measurements");
  const evidenceIndex = facets.findIndex((facet) => facet.aspect === "evidence");
  const sourceIndex = facets.findIndex((facet) => facet.aspect === "source_of_record");
  return (index: number): readonly string[] => {
    const deps: string[] = [];
    const aspect = facets[index]?.aspect ?? "";
    if (kind === "comparative") {
      if (index === measurementIndex && optionIndex >= 0) deps.push(`facet:${facets[optionIndex]?.aspect ?? ""}`);
      if (aspect === "consensus" && measurementIndex >= 0) deps.push(`facet:${facets[measurementIndex]?.aspect ?? ""}`);
    }
    if (kind === "causal" && aspect === "magnitude" && evidenceIndex >= 0) {
      deps.push(`facet:${facets[evidenceIndex]?.aspect ?? ""}`);
    }
    if (kind === "quantitative" && aspect === "disagreement" && sourceIndex >= 0) {
      deps.push(`facet:${facets[sourceIndex]?.aspect ?? ""}`);
    }
    if (aspect === "counterevidence" && evidenceIndex >= 0 && evidenceIndex !== index) {
      deps.push(`facet:${facets[evidenceIndex]?.aspect ?? ""}`);
    }
    return deps;
  };
}

/** Normalize a question into canonical planning form. */
export function canonicalQuestion(question: string): string {
  const cleaned = question.replace(/\s+/g, " ").trim();
  const withMark = cleaned.endsWith("?") ? cleaned : `${cleaned}?`;
  const deduped: string[] = [];
  for (const token of withMark.split(" ")) {
    const stem = lightStem(token.toLowerCase().replace(/[^a-z]/g, ""));
    const prior = deduped[deduped.length - 1] ?? "";
    if (deduped.length > 0 && stem.length > 2 && lightStem(prior.toLowerCase().replace(/[^a-z]/g, "")) === stem) {
      continue;
    }
    deduped.push(token);
  }
  return deduped.join(" ");
}

/** True when a node meets its stop condition. */
export function nodeMetStop(
  node: PlanNode,
  matchedSources: number,
  distinctDomains: number,
  coverage: number,
  meanCredibility: number,
): boolean {
  return (
    matchedSources >= node.stop.minSources &&
    distinctDomains >= node.stop.minDistinctDomains &&
    coverage >= node.stop.coverageFloor &&
    meanCredibility >= node.stop.minCredibility
  );
}

/** Roll node status up from matches, domain diversity and credibility. */
export function rollupNodeStatus(
  node: PlanNode,
  matches: readonly { readonly sourceId: string; readonly score: number }[],
  domainOf: (sourceId: string) => string | null,
  meanCredibility: number,
): PlanNode["status"] {
  const distinctDomains = new Set<string>();
  for (const match of matches) {
    const domain = domainOf(match.sourceId);
    if (domain !== null) distinctDomains.add(domain);
  }
  const coverage = matches.length === 0 ? 0 : Math.min(1, matches.length / Math.max(1, node.stop.minSources));
  if (
    matches.length >= node.stop.minSources &&
    distinctDomains.size >= node.stop.minDistinctDomains &&
    coverage >= node.stop.coverageFloor &&
    meanCredibility >= node.stop.minCredibility
  ) {
    return "satisfied";
  }
  if (matches.length < node.stop.minSources) return "starved";
  return "pending";
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function extractSubject(question: string, aspect: string): string {
  const entities = questionEntities(question);
  if (entities.length > 0) return entities.slice(0, 2).join(" and ");
  return question
    .replace(/^(?:what|which|who|when|where|why|how|is|are|does|do|did|can|should)\s+/i, "")
    .replace(/\?+$/, "")
    .trim() || aspect;
}

/** Dependencies for a research plan, with immutable revision history. */
export class ResearchPlanner {
  constructor(
    private readonly deps: {
      readonly config: ResearchConfig;
      readonly now: () => Millis;
      readonly newId: (prefix: string) => string;
    },
  ) {}

  /** Build the initial plan. Facets expand essential-first. */
  plan(
    questionText: string,
    options: { readonly breadth?: number; readonly depth?: number } = {},
    previousRevisions = 0,
  ): { plan: ResearchPlan; nodes: readonly PlanNode[]; kind: QuestionKind; facetsSkipped: number } {
    const question = canonicalQuestion(questionText);
    const kind = classifyQuestion(question);
    const breadth = clampInt(options.breadth ?? this.deps.config.maxBreadth, 2, this.deps.config.maxBreadth);
    const depth = clampInt(options.depth ?? Math.min(2, this.deps.config.maxDepth), 1, this.deps.config.maxDepth);
    const plan: ResearchPlan = {
      id: this.deps.newId("plan"),
      revision: previousRevisions + 1,
      question,
      kind,
      breadth,
      depth,
      nodeCount: 0,
      isReplan: false,
      reason: null,
      createdAt: this.deps.now(),
    };
    const nodes = this.expandNodes(plan, question, kind, breadth);
    return {
      plan: { ...plan, nodeCount: nodes.length },
      nodes,
      kind,
      facetsSkipped: Math.max(0, facetsFor(kind).length + 1 - breadth),
    };
  }

  /** Build a new revision seeded from coverage gaps. */
  replan(
    current: { plan: ResearchPlan; nodes: readonly PlanNode[] },
    sources: readonly { readonly id: string; readonly title: string; readonly url: string | null }[],
    texts: ReadonlyMap<string, string>,
    domainOf: (sourceId: string) => string,
    reason?: string,
  ): { report: GapReport; suggestions: readonly ReplanSuggestion[]; plan: ResearchPlan | null; nodes: readonly PlanNode[] } {
    const matrix = buildCoverageMatrix({
      aspects: current.nodes.map((node) => node.aspect),
      nodes: current.nodes,
      sources,
      gapThreshold: this.deps.config.coverageGapThreshold,
      cellsPerAspect: 6,
      now: this.deps.now(),
    }, texts);
    const report = analyzeGaps(matrix, (id) => domainOf(id) ?? null, this.deps.config.coverageSatisfiedThreshold);
    const nodeByAspect = new Map(current.nodes.map((node) => [node.aspect, node]));
    const suggestions = suggestReplans(report, nodeByAspect, this.deps.config.maxBreadth);
    if (suggestions.length === 0) return { report, suggestions, plan: null, nodes: [] };

    const plan: ResearchPlan = {
      ...current.plan,
      id: this.deps.newId("plan"),
      revision: current.plan.revision + 1,
      nodeCount: 0,
      isReplan: true,
      reason: reason ?? suggestions.slice(0, 3).map((s) => `${s.action}: ${s.reason}`).join("; "),
      createdAt: this.deps.now(),
    };
    const carried = current.nodes.map((node, index) => ({
      ...node,
      id: this.deps.newId("node"),
      planId: plan.id,
      orderIndex: index,
      status: "pending" as const,
      createdAt: this.deps.now(),
    }));
    const entities = questionEntities(current.plan.question);
    const additions = suggestions
      .filter((suggestion) => suggestion.action !== "broaden_domains")
      .map((suggestion, index) => {
        const seed = suggestion.seedTerms.length > 0 ? suggestion.seedTerms.join(" ") : entities.join(" ");
        const question = `What do sources say about ${suggestion.aspect} — ${seed}?`;
        return {
          id: this.deps.newId("node"),
          planId: plan.id,
          parentId: null,
          aspect: suggestion.aspect,
          kind: classifyQuestion(question),
          question,
          queries: deriveQueries(question),
          depth: 1,
          orderIndex: carried.length + index + 1,
          dependsOn: [] as readonly string[],
          stop: deriveStopCondition("factual", {
            minSources: this.deps.config.minSourcesPerNode,
            minCredibility: 0,
            coverageFloor: this.deps.config.coverageGapThreshold,
            minDistinctDomains: 1,
          }),
          status: "pending" as const,
          createdAt: this.deps.now(),
        };
      });
    const all = [...carried, ...additions];
    return { report, suggestions, plan: { ...plan, nodeCount: all.length }, nodes: all };
  }

  /** Expand one question into the query tree. */
  private expandNodes(
    plan: ResearchPlan,
    question: string,
    kind: QuestionKind,
    breadth: number,
  ): readonly PlanNode[] {
    const at = this.deps.now();
    const nodes: PlanNode[] = [];
    const rootId = this.deps.newId("node");
    nodes.push({
      id: rootId,
      planId: plan.id,
      parentId: null,
      aspect: "root",
      kind,
      question,
      queries: deriveQueries(question),
      depth: 0,
      orderIndex: 0,
      dependsOn: [],
      stop: deriveStopCondition(kind, {
        minSources: this.deps.config.targetSourcesPerNode,
        minCredibility: 0,
        coverageFloor: this.deps.config.coverageSatisfiedThreshold,
        minDistinctDomains: this.deps.config.minDistinctDomains,
      }),
      status: "pending",
      createdAt: at,
    });

    const facets = facetsFor(kind)
      .slice()
      .sort((a, b) => Number(b.essential) - Number(a.essential));
    const expanded = facets.slice(0, Math.max(1, breadth - 1));
    const resolver = inferDependencies(facets, kind);
    const facetIndex = new Map<string, number>();
    expanded.forEach((facet, index) => facetIndex.set(facet.aspect, index));
    const facetNodeIds = new Map<string, string>();
    expanded.forEach((facet) => facetNodeIds.set(facet.aspect, this.deps.newId("node")));

    expanded.forEach((facet, index) => {
      const id = facetNodeIds.get(facet.aspect) ?? this.deps.newId("node");
      const deps = resolver(facetIndex.get(facet.aspect) ?? index)
        .map((marker) => marker.replace(/^facet:/, ""))
        .map((aspect) => facetNodeIds.get(aspect))
        .filter((depId): depId is string => depId !== undefined && depId !== id);
      const subQuestion = facet.template(extractSubject(question, facet.aspect));
      nodes.push({
        id,
        planId: plan.id,
        parentId: rootId,
        aspect: facet.aspect,
        kind: facet.kind,
        question: subQuestion,
        queries: deriveQueries(subQuestion),
        depth: 1,
        orderIndex: index + 1,
        dependsOn: deps,
        stop: deriveStopCondition(facet.kind, {
          minSources: this.deps.config.minSourcesPerNode,
          minCredibility: 0,
          coverageFloor: this.deps.config.coverageGapThreshold,
          minDistinctDomains: this.deps.config.minDistinctDomains,
        }),
        status: "pending",
        createdAt: at,
      });
    });

    return nodes.sort((a, b) => a.orderIndex - b.orderIndex);
  }
}
