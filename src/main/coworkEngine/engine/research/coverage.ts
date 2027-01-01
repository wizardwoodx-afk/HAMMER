/**
 * Coverage matrix and gap analysis.
 *
 * Coverage is the honesty instrument of research: an aspect x source matrix
 * where each cell scores how well one source speaks to one aspect. Row
 * rollups expose gaps (aspects no source addresses) that drive replanning.
 * Matching is asymmetric tf-idf-weighted overlap so cells are comparable
 * across aspects of different specificity.
 */

import type {
  CoverageCell,
  CoverageInput,
  CoverageSource,
  CoverageMatrix,
  CoverageRow,
  GapReport,
  PlanNode,
  ReplanSuggestion,
} from "./types";
import {
  buildIdf,
  clamp01,
  contentTokens,
  lightStem,
  matchTokens,
  topKMean,
  weightedOverlap,
} from "./textstats";

/** Build a coverage matrix. Texts map source ids to full body text. */
export function buildCoverageMatrix(
  input: CoverageInput,
  texts: ReadonlyMap<string, string> = new Map(),
): CoverageMatrix {
  const docTexts = input.sources.map((source) => {
    const body = texts.get(source.id);
    return body !== undefined ? `${source.title}\n${body}` : `${source.title} ${source.url ?? ""}`;
  });
  const idf = buildIdf(docTexts);
  const docVectors = input.sources.map((source, index) => ({
    source,
    vector: matchTokens(docTexts[index] ?? "").reduce(
      (map, token) => map.set(token, (map.get(token) ?? 0) + 1),
      new Map<string, number>(),
    ),
  }));

  const cells: CoverageCell[] = [];
  const rows: CoverageRow[] = [];
  const aspects = input.nodes.length > 0 ? input.nodes.map((node) => node.aspect) : input.aspects;

  for (const node of input.nodes) {
    const queryTerms = matchTokens(node.queries.join(" "));
    const aspectCells: CoverageCell[] = [];
    for (const entry of docVectors) {
      const score = weightedOverlap(queryTerms, entry.vector, idf);
      if (score <= 0.02) continue;
      aspectCells.push({
        aspect: node.aspect,
        sourceId: entry.source.id,
        score: clamp01(score),
        matchedTerms: sharedQueryTerms(queryTerms, entry.vector),
      });
    }
    aspectCells.sort((a, b) => b.score - a.score || a.sourceId.localeCompare(b.sourceId));
    const kept = aspectCells.slice(0, input.cellsPerAspect);
    cells.push(...kept);
    const scores = kept.map((cell) => cell.score);
    rows.push({
      aspect: node.aspect,
      nodeId: node.id,
      coveredBy: kept.filter((cell) => cell.score >= input.gapThreshold).map((cell) => cell.sourceId),
      best: scores.length > 0 ? Math.max(...scores) : 0,
      coverage: coverageOf(scores, input.gapThreshold),
      gap: coverageOf(scores, input.gapThreshold) < input.gapThreshold,
    });
  }

  const nodeAspects = new Set(input.nodes.map((node) => node.aspect));
  for (const aspect of input.aspects) {
    if (nodeAspects.has(aspect)) continue;
    rows.push({ aspect, nodeId: null, coveredBy: [], best: 0, coverage: 0, gap: true });
  }

  const overall = rows.length === 0 ? 0 : rows.reduce((sum, row) => sum + row.coverage, 0) / rows.length;
  return {
    aspects,
    sourceIds: input.sources.map((source) => source.id),
    cells,
    rows,
    overall: clamp01(overall),
    computedAt: input.now,
  };
}

function sharedQueryTerms(queryTerms: readonly string[], doc: ReadonlyMap<string, number>): readonly string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const term of queryTerms) {
    const stem = lightStem(term);
    if (seen.has(stem)) continue;
    seen.add(stem);
    if (doc.has(stem)) found.push(stem);
    if (found.length >= 6) break;
  }
  return found;
}

/**
 * Coverage for one aspect's cell scores: mean of the top three passing cells
 * with a small breadth bonus so several mediocre sources beat one perfect
 * one. Corroboration is the point.
 */
export function coverageOf(scores: readonly number[], threshold: number): number {
  const passing = scores.filter((score) => score >= threshold);
  if (passing.length === 0) return 0;
  const base = topKMean(passing, 3);
  const breadth = Math.min(1, passing.length / 3);
  return clamp01(0.7 * base + 0.3 * breadth * base);
}

/** Analyze a matrix for replanning inputs. */
export function analyzeGaps(
  matrix: CoverageMatrix,
  domainOf: (sourceId: string) => string | null,
  satisfiedThreshold: number,
): GapReport {
  const gaps = matrix.rows.filter((row) => row.gap);
  const thin = matrix.rows.filter((row) => !row.gap && row.coverage < satisfiedThreshold);
  const useful = new Set<string>();
  for (const cell of matrix.cells) {
    if (cell.score >= 0.1) useful.add(cell.sourceId);
  }

  const singleDomain: CoverageRow[] = [];
  for (const row of matrix.rows) {
    if (row.coveredBy.length < 2) continue;
    const domains = new Set<string>();
    for (const sourceId of row.coveredBy) {
      const domain = domainOf(sourceId);
      if (domain !== null) domains.add(domain);
    }
    if (domains.size <= 1) singleDomain.push(row);
  }

  return {
    gaps: [...gaps].sort((a, b) => a.coverage - b.coverage),
    thin: [...thin].sort((a, b) => a.coverage - b.coverage),
    usefulSourceIds: [...useful].sort(),
    singleDomain,
    overall: matrix.overall,
  };
}

/** Suggest aspects that need new nodes or broader domains. */
export function suggestReplans(
  report: GapReport,
  nodeByAspect: ReadonlyMap<string, PlanNode>,
  maxSuggestions: number,
): readonly ReplanSuggestion[] {
  const suggestions: ReplanSuggestion[] = [];
  for (const gap of report.gaps.slice(0, maxSuggestions)) {
    const node = gap.nodeId !== null ? nodeByAspect.get(gap.aspect) : undefined;
    const seedTerms = node !== undefined ? contentTokens(node.question).slice(0, 5) : [];
    suggestions.push({
      aspect: gap.aspect,
      action: "add_node",
      reason: `aspect "${gap.aspect}" has no source above ${gap.coverage.toFixed(2)} coverage`,
      seedTerms,
    });
  }
  for (const row of report.singleDomain.slice(0, Math.max(0, maxSuggestions - suggestions.length))) {
    suggestions.push({
      aspect: row.aspect,
      action: "broaden_domains",
      reason: `aspect "${row.aspect}" is covered by a single domain`,
      seedTerms: [],
    });
  }
  return suggestions.slice(0, maxSuggestions);
}

/** Convenience: build a matrix from an explicit corpus of source records. */
export function coverageForCorpus(
  aspects: readonly string[],
  nodes: readonly PlanNode[],
  sources: readonly CoverageSource[],
  texts: ReadonlyMap<string, string>,
  gapThreshold: number,
  now: number,
): CoverageMatrix {
  return buildCoverageMatrix(
    { aspects, nodes, sources, gapThreshold, cellsPerAspect: 6, now },
    texts,
  );
}
