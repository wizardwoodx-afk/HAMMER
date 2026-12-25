/**
 * Dossier synthesis.
 *
 * Verified claims become a structured dossier: background, one evidence
 * section per covered aspect, contradictions, open questions and methodology.
 * Each section carries its claim ids, citations in order, a confidence
 * derived from verification outputs and an evidence-coverage score. Section
 * caps drop the lowest-coverage optional sections and report every trim.
 * Pure over its inputs; nothing is persisted here.
 */

import type {
  ClaimRecord,
  ConflictRecord,
  ConsistencyScore,
  CoverageMatrix,
  Dossier,
  DossierSection,
  PlanNode,
  SourceRecord,
} from "./types";
import { clamp01, mean, truncate } from "./textstats";
import { SECTION_RANK_EXPONENT } from "./config";

/** Input for synthesis. */
export interface SynthesisInput {
  readonly question: string;
  readonly planId: string | null;
  readonly nodes: readonly PlanNode[];
  readonly claims: readonly ClaimRecord[];
  readonly consistency: readonly ConsistencyScore[];
  readonly conflicts: readonly ConflictRecord[];
  readonly sources: readonly SourceRecord[];
  readonly coverage: CoverageMatrix;
  readonly maxSections: number;
  readonly sectionCharBudget: number;
}

/** Diagnostics from one synthesis pass. */
export interface SynthesisStats {
  readonly sectionsBuilt: number;
  readonly sectionsTrimmed: number;
  readonly claimsUsed: number;
  readonly claimsUnused: number;
}

/** Result of one synthesis pass. */
export interface SynthesisResult {
  readonly dossier: Dossier;
  readonly stats: SynthesisStats;
}

interface RankedClaim {
  readonly claim: ClaimRecord;
  readonly consistency: number;
  readonly verdict: ConsistencyScore["verdict"] | "none";
  readonly rank: number;
}

/** Rank claims by verification strength, anchored to a question and aspect. */
export function rankClaims(
  claims: readonly ClaimRecord[],
  anchorText: string,
  consistencyByClaim: ReadonlyMap<string, ConsistencyScore>,
  aspect: string,
): readonly RankedClaim[] {
  const anchorTerms = new Set(anchorText.toLowerCase().split(/\W+/).filter((term) => term.length > 2));
  const aspectTerms = new Set(aspect.toLowerCase().split(/\W+/).filter((term) => term.length > 2));
  return claims
    .map((claim): RankedClaim => {
      const consistency = consistencyByClaim.get(claim.id);
      const value = consistency?.consistency ?? 0.4;
      const verdict = consistency?.verdict ?? "none";
      const boost = verdict === "corroborated" ? 1.25 : verdict === "disputed" ? 0.5 : 1;
      const terms = claim.text.toLowerCase().split(/\W+/);
      const anchorOverlap = terms.filter((term) => anchorTerms.has(term)).length;
      const aspectOverlap = terms.filter((term) => aspectTerms.has(term)).length;
      const base = Math.pow(claim.score, SECTION_RANK_EXPONENT) * value * boost;
      const anchor = 1 + 0.08 * Math.min(4, anchorOverlap) + 0.05 * Math.min(4, aspectOverlap);
      return { claim, consistency: value, verdict, rank: base * anchor };
    })
    .sort((a, b) => b.rank - a.rank || a.claim.id.localeCompare(b.claim.id));
}

function citationsOf(ranked: readonly RankedClaim[]): readonly string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const entry of ranked) {
    if (!seen.has(entry.claim.sourceId)) {
      seen.add(entry.claim.sourceId);
      ids.push(entry.claim.sourceId);
    }
  }
  return ids;
}

function sentenceBudget(charBudget: number): number {
  return Math.max(2, Math.min(14, Math.round(charBudget / 140)));
}

function sectionConfidence(consistencies: readonly number[], conflictDensity: number): number {
  if (consistencies.length === 0) return 0.2;
  return clamp01(mean(consistencies) - Math.min(0.3, conflictDensity * 0.12));
}

function coverageForAspect(matrix: CoverageMatrix, aspect: string): number {
  return matrix.rows.find((row) => row.aspect === aspect)?.coverage ?? 0;
}

function capitalize(text: string): string {
  if (text.length === 0) return text;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function sourceTitle(source: SourceRecord): string {
  const domain = source.domain ?? source.kind;
  return `"${truncate(source.title, 60)}" (${domain})`;
}

/** Compile a dossier from verification outputs. */
export function synthesizeDossier(input: SynthesisInput): SynthesisResult {
  const at = input.coverage.computedAt;
  const consistencyByClaim = new Map(input.consistency.map((score) => [score.claimId, score]));
  const nonDisputed = input.claims.filter((claim) => {
    const verdict = consistencyByClaim.get(claim.id)?.verdict;
    return verdict !== "disputed";
  });
  const budget = sentenceBudget(input.sectionCharBudget);
  const sections: DossierSection[] = [];

  // Background: definitional, attributive and factual claims.
  const backgroundCandidates = nonDisputed.filter((claim) =>
    claim.kind === "definitional" || claim.kind === "attributive" || claim.kind === "factual",
  );
  const backgroundRanked = rankClaims(backgroundCandidates, input.question, consistencyByClaim, "root").slice(0, budget);
  sections.push({
    kind: "background",
    title: "Background",
    aspect: "root",
    body: backgroundRanked.map((entry) => entry.claim.text),
    citations: citationsOf(backgroundRanked),
    claimIds: backgroundRanked.map((entry) => entry.claim.id),
    confidence: sectionConfidence(backgroundRanked.map((entry) => consistencyByClaim.get(entry.claim.id)?.consistency ?? entry.consistency), 0),
    coverage: coverageForAspect(input.coverage, "root"),
    notes: backgroundRanked.length === 0 ? ["No background-grade claims were extracted."] : [],
  });

  // Evidence: one section per aspect node with at least one non-disputed claim.
  const evidence: DossierSection[] = [];
  for (const node of input.nodes) {
    if (node.aspect === "root") continue;
    const ranked = rankClaims(nonDisputed, node.question, consistencyByClaim, node.aspect);
    if (ranked.length === 0) continue;
    const chosen = ranked.slice(0, budget);
    const conflictDensity = input.conflicts.filter((conflict) =>
      chosen.some((entry) => entry.claim.id === conflict.claimAId || entry.claim.id === conflict.claimBId),
    ).length;
    evidence.push({
      kind: "evidence",
      title: truncate(capitalize(node.question.replace(/\?+$/, "").trim()), 90),
      aspect: node.aspect,
      body: chosen.map((entry) => entry.claim.text),
      citations: citationsOf(chosen),
      claimIds: chosen.map((entry) => entry.claim.id),
      confidence: sectionConfidence(
        chosen.map((entry) => consistencyByClaim.get(entry.claim.id)?.consistency ?? entry.consistency),
        conflictDensity,
      ),
      coverage: coverageForAspect(input.coverage, node.aspect),
      notes: ranked.length > budget
        ? [`${ranked.length - budget} lower-ranked sentences trimmed by the section character budget.`]
        : [],
    });
  }
  evidence.sort((a, b) => b.coverage - a.coverage);
  sections.push(...evidence);

  // Contradictions: confidence comes from source credibility, not claim consistency.
  if (input.conflicts.length > 0) {
    const claimById = new Map(input.claims.map((claim) => [claim.id, claim]));
    const sourceById = new Map(input.sources.map((source) => [source.id, source]));
    const body: string[] = [];
    const claimIds: string[] = [];
    const citations: string[] = [];
    const credibilityScores: number[] = [];
    for (const conflict of input.conflicts) {
      const claimA = claimById.get(conflict.claimAId);
      const claimB = claimById.get(conflict.claimBId);
      if (claimA === undefined || claimB === undefined) continue;
      const sourceA = sourceById.get(conflict.sourceAId);
      const sourceB = sourceById.get(conflict.sourceBId);
      const labelA = sourceA !== undefined ? sourceTitle(sourceA) : "an unknown source";
      const labelB = sourceB !== undefined ? sourceTitle(sourceB) : "an unknown source";
      body.push(
        `${capitalize(conflict.kind)} conflict (${conflict.severity} severity) on "${conflict.subject}": ` +
          `${labelA} states "${truncate(claimA.text, 220)}" while ${labelB} states ` +
          `"${truncate(claimB.text, 220)}". ${conflict.detail}. ${conflict.resolutionHint}.`,
      );
      body.push(conflict.explanation);
      claimIds.push(conflict.claimAId, conflict.claimBId);
      if (sourceA !== undefined) {
        citations.push(sourceA.id);
        credibilityScores.push(sourceA.credibility.score);
      }
      if (sourceB !== undefined) {
        citations.push(sourceB.id);
        credibilityScores.push(sourceB.credibility.score);
      }
    }
    sections.push({
      kind: "contradictions",
      title: "Contradictions",
      aspect: null,
      body,
      citations: [...new Set(citations)],
      claimIds: [...new Set(claimIds)],
      confidence: credibilityScores.length > 0 ? mean(credibilityScores) : 0.3,
      coverage: 1,
      notes: [`${input.conflicts.length} conflict(s) detected.`],
    });
  }

  // Open questions from starved nodes, gaps and disputed claims.
  const openQuestions: string[] = [];
  for (const node of input.nodes) {
    if (node.status === "starved") {
      openQuestions.push(`The aspect "${node.aspect}" was under-sourced: ${node.question}`);
    }
  }
  for (const row of input.coverage.rows) {
    if (row.gap) openQuestions.push(`No source adequately covered "${row.aspect}" (best cell ${row.best.toFixed(2)}).`);
  }
  const disputed = input.consistency.filter((score) => score.verdict === "disputed").length;
  if (disputed > 0) {
    openQuestions.push(`${disputed} claim(s) remain disputed between sources — resolve before citing them as findings.`);
  }
  if (openQuestions.length > 0) {
    sections.push({
      kind: "open_questions",
      title: "Open Questions",
      aspect: null,
      body: openQuestions.map((question) => truncate(question, 300)),
      citations: [],
      claimIds: [],
      confidence: 0.5,
      coverage: 0,
      notes: [],
    });
  }

  // Methodology: corpus inventory and scoring pipeline summary.
  sections.push({
    kind: "methodology",
    title: "Methodology",
    aspect: null,
    body: [
      `This dossier was compiled from ${input.sources.length} registered source(s) and ${input.claims.length} ` +
        `extracted claim(s), organized against ${input.nodes.length} planned aspect(s). Overall aspect ` +
        `coverage is ${(input.coverage.overall * 100).toFixed(0)}%.`,
      "Claims were scored for falsifiability and verified through a corroboration graph with support/refute " +
        "edges, fired lexical cues and numeric, predicate and temporal conflict detection.",
      "Source credibility blends domain tier, recency, corroboration count and retraction status.",
    ],
    citations: input.sources.slice(0, 6).map((source) => source.id),
    claimIds: [],
    confidence: 1,
    coverage: 1,
    notes: [],
  });

  let sectionsTrimmed = 0;
  while (sections.length > input.maxSections) {
    const droppable = sections
      .map((section, index) => ({ section, index }))
      .filter(({ section }) => section.kind === "evidence" || section.kind === "open_questions")
      .sort((a, b) => a.section.coverage - b.section.coverage || a.index - b.index)[0];
    if (droppable === undefined) break;
    sections.splice(droppable.index, 1);
    sectionsTrimmed += 1;
  }

  const claimsUsed = new Set<string>();
  for (const section of sections) {
    for (const id of section.claimIds) claimsUsed.add(id);
  }
  const evidenceConfidences = sections
    .filter((section) => section.kind === "evidence")
    .map((section) => section.confidence);

  const dossier: Dossier = {
    question: input.question,
    planId: input.planId,
    sections,
    coverage: input.coverage,
    overallConfidence: evidenceConfidences.length === 0 ? 0 : clamp01(mean(evidenceConfidences)),
    claimCount: input.claims.length,
    sourceCount: input.sources.length,
    conflictCount: input.conflicts.length,
    openQuestions,
    degraded: sectionsTrimmed > 0,
    generatedAt: at,
  };

  return {
    dossier,
    stats: {
      sectionsBuilt: sections.length + sectionsTrimmed,
      sectionsTrimmed,
      claimsUsed: claimsUsed.size,
      claimsUnused: Math.max(0, input.claims.length - claimsUsed.size),
    },
  };
}
