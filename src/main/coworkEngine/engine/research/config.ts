/**
 * Research configuration.
 *
 * Defaults are frozen and a caller partial is merged over them with clamping
 * so a bad value cannot wedge the pipeline. Pure functions and constants only.
 */

import type { ReferenceStyle, ResearchBudget } from "./types";

/** The full effective configuration. */
export interface ResearchConfig {
  readonly maxBreadth: number;
  readonly maxDepth: number;
  readonly targetSourcesPerNode: number;
  readonly minSourcesPerNode: number;
  readonly minDistinctDomains: number;
  readonly coverageGapThreshold: number;
  readonly coverageSatisfiedThreshold: number;
  readonly maxReplans: number;
  readonly claimScoreFloor: number;
  readonly minClaimChars: number;
  readonly maxClaimChars: number;
  readonly maxClaimsPerSource: number;
  readonly claimSimilarityThreshold: number;
  readonly dedupeShingleWords: number;
  readonly minEdgeOverlap: number;
  readonly refuteCueWeight: number;
  readonly supportCueWeight: number;
  readonly numericTolerance: number;
  readonly corroborationSaturation: number;
  readonly recencyHalfLifeDays: number;
  readonly credibilityFloor: number;
  readonly weightDomainTier: number;
  readonly weightRecency: number;
  readonly weightCorroboration: number;
  readonly weightRetraction: number;
  readonly maxSections: number;
  readonly sectionCharBudget: number;
  readonly sectionMinClaims: number;
  readonly defaultReferenceStyle: ReferenceStyle;
  readonly summaryMaxSentences: number;
  readonly budget: ResearchBudget;
}

/** Production defaults. */
export const DEFAULT_RESEARCH_CONFIG: Readonly<ResearchConfig> = Object.freeze({
  maxBreadth: 6,
  maxDepth: 3,
  targetSourcesPerNode: 4,
  minSourcesPerNode: 2,
  minDistinctDomains: 2,
  coverageGapThreshold: 0.25,
  coverageSatisfiedThreshold: 0.55,
  maxReplans: 2,
  claimScoreFloor: 0.18,
  minClaimChars: 40,
  maxClaimChars: 480,
  maxClaimsPerSource: 24,
  claimSimilarityThreshold: 0.82,
  dedupeShingleWords: 6,
  minEdgeOverlap: 0.18,
  refuteCueWeight: 0.22,
  supportCueWeight: 0.12,
  numericTolerance: 0.02,
  corroborationSaturation: 5,
  recencyHalfLifeDays: 365,
  credibilityFloor: 0.25,
  weightDomainTier: 0.4,
  weightRecency: 0.2,
  weightCorroboration: 0.25,
  weightRetraction: 0.15,
  maxSections: 9,
  sectionCharBudget: 1600,
  sectionMinClaims: 2,
  defaultReferenceStyle: "numeric",
  summaryMaxSentences: 5,
  budget: Object.freeze({
    maxSources: 48,
    maxClaims: 600,
    maxEdges: 1800,
    maxWallMs: 120_000,
    maxReportChars: 120_000,
    maxReplans: 2,
  }),
});

function clamp(value: number | undefined, min: number, max: number, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  return Math.round(clamp(value, min, max, fallback));
}

/** Merge a partial over the defaults, clamping every field. */
export function resolveResearchConfig(partial?: Partial<ResearchConfig>): ResearchConfig {
  const d = DEFAULT_RESEARCH_CONFIG;
  if (partial === undefined) return { ...d, budget: { ...d.budget } };
  const b: Partial<ResearchBudget> = partial.budget ?? {};
  const styles: readonly string[] = ["numeric", "apa-lite", "inline-link"];
  return {
    maxBreadth: clampInt(partial.maxBreadth, 2, 12, d.maxBreadth),
    maxDepth: clampInt(partial.maxDepth, 1, 5, d.maxDepth),
    targetSourcesPerNode: clampInt(partial.targetSourcesPerNode, 1, 16, d.targetSourcesPerNode),
    minSourcesPerNode: clampInt(partial.minSourcesPerNode, 1, 8, d.minSourcesPerNode),
    minDistinctDomains: clampInt(partial.minDistinctDomains, 1, 6, d.minDistinctDomains),
    coverageGapThreshold: clamp(partial.coverageGapThreshold, 0.02, 0.9, d.coverageGapThreshold),
    coverageSatisfiedThreshold: clamp(partial.coverageSatisfiedThreshold, 0.3, 0.99, d.coverageSatisfiedThreshold),
    maxReplans: clampInt(partial.maxReplans, 0, 6, d.maxReplans),
    claimScoreFloor: clamp(partial.claimScoreFloor, 0, 0.8, d.claimScoreFloor),
    minClaimChars: clampInt(partial.minClaimChars, 20, 400, d.minClaimChars),
    maxClaimChars: clampInt(partial.maxClaimChars, 120, 2000, d.maxClaimChars),
    maxClaimsPerSource: clampInt(partial.maxClaimsPerSource, 4, 200, d.maxClaimsPerSource),
    claimSimilarityThreshold: clamp(partial.claimSimilarityThreshold, 0.6, 0.99, d.claimSimilarityThreshold),
    dedupeShingleWords: clampInt(partial.dedupeShingleWords, 3, 12, d.dedupeShingleWords),
    minEdgeOverlap: clamp(partial.minEdgeOverlap, 0.05, 0.6, d.minEdgeOverlap),
    refuteCueWeight: clamp(partial.refuteCueWeight, 0.05, 0.6, d.refuteCueWeight),
    supportCueWeight: clamp(partial.supportCueWeight, 0.02, 0.5, d.supportCueWeight),
    numericTolerance: clamp(partial.numericTolerance, 0.001, 0.2, d.numericTolerance),
    corroborationSaturation: clampInt(partial.corroborationSaturation, 2, 20, d.corroborationSaturation),
    recencyHalfLifeDays: clampInt(partial.recencyHalfLifeDays, 30, 3650, d.recencyHalfLifeDays),
    credibilityFloor: clamp(partial.credibilityFloor, 0, 0.7, d.credibilityFloor),
    weightDomainTier: clamp(partial.weightDomainTier, 0.1, 0.8, d.weightDomainTier),
    weightRecency: clamp(partial.weightRecency, 0.05, 0.5, d.weightRecency),
    weightCorroboration: clamp(partial.weightCorroboration, 0.05, 0.5, d.weightCorroboration),
    weightRetraction: clamp(partial.weightRetraction, 0.05, 0.4, d.weightRetraction),
    maxSections: clampInt(partial.maxSections, 3, 16, d.maxSections),
    sectionCharBudget: clampInt(partial.sectionCharBudget, 400, 8000, d.sectionCharBudget),
    sectionMinClaims: clampInt(partial.sectionMinClaims, 1, 8, d.sectionMinClaims),
    defaultReferenceStyle: styles.includes(partial.defaultReferenceStyle ?? "")
      ? partial.defaultReferenceStyle ?? d.defaultReferenceStyle
      : d.defaultReferenceStyle,
    summaryMaxSentences: clampInt(partial.summaryMaxSentences, 2, 10, d.summaryMaxSentences),
    budget: {
      maxSources: clampInt(b.maxSources, 4, 500, d.budget.maxSources),
      maxClaims: clampInt(b.maxClaims, 20, 20_000, d.budget.maxClaims),
      maxEdges: clampInt(b.maxEdges, 40, 100_000, d.budget.maxEdges),
      maxWallMs: clampInt(b.maxWallMs, 5_000, 3_600_000, d.budget.maxWallMs),
      maxReportChars: clampInt(b.maxReportChars, 2_000, 2_000_000, d.budget.maxReportChars),
      maxReplans: clampInt(b.maxReplans, 0, 6, d.budget.maxReplans),
    },
  };
}

/** Overlap exponent used when ranking claims into sections. */
export const SECTION_RANK_EXPONENT = 1.4;

/** Damping applied to consistency: 0.5 + 0.5 * tanh(support - refute). */
export const CONSISTENCY_DAMPING = 0.5;

/** Length normalization applied to corroboration edge weights. */
export const EDGE_LENGTH_NORM = 0.85;
