/**
 * Claim verification and the corroboration graph.
 *
 * For every claim, claims from other sources are paired using a lexical
 * prefilter. Each pair gets a stance classification; support and refute edges
 * carry their strength and the cues that fired. Numeric, predicate and
 * temporal conflicts are detected between meaningful pairs. A final rollup
 * produces a consistency verdict per claim. Only injected clock and id
 * factory are used; no network or persistence is involved.
 */

import type {
  ClaimRecord,
  ConflictRecord,
  ConsistencyScore,
  Millis,
  SupportEdge,
} from "./types";
import type { ResearchConfig } from "./config";
import { CONSISTENCY_DAMPING, EDGE_LENGTH_NORM } from "./config";
import { classifyStance, conflictSubject, directionWords, mixedDirections } from "./stance";
import { claimSimilarity } from "./extraction";
import { compareQuantities, formatQuantity, scanQuantities } from "./numbers";
import { clamp01, textCosine } from "./textstats";

const CONTEXT_WINDOW = 420;
const MAX_WINDOWS_PER_SOURCE = 400;

/** Minimal source shape needed for retraction checks. */
export interface VerificationSource {
  readonly id: string;
  readonly retracted: boolean;
}

/** Input for verifying a project's claims. */
export interface VerificationInput {
  readonly sources: readonly VerificationSource[];
  readonly claims: readonly ClaimRecord[];
  readonly texts: ReadonlyMap<string, string>;
  readonly config: ResearchConfig;
  readonly now: () => Millis;
  readonly newId: (prefix: string) => string;
}

/** Result of one verification pass. */
export interface VerificationResult {
  readonly edges: readonly SupportEdge[];
  readonly conflicts: readonly ConflictRecord[];
  readonly consistency: readonly ConsistencyScore[];
  readonly pairsExamined: number;
  readonly pairsSkipped: number;
  readonly at: Millis;
}

/** Structural edge shape consumed by the consistency rollup. */
export interface EdgeLike {
  readonly claimId: string;
  readonly sourceId: string;
  readonly stance: SupportEdge["stance"];
  readonly weight: number;
  readonly basis: SupportEdge["basis"];
}

/**
 * Recompute per-claim consistency from an edge set. Corroboration counts
 * distinct other sources supporting the claim, excluding self and duplicates;
 * consistency is a damped tanh of support minus refute.
 */
export function consistencyFromEdges(
  claims: readonly { readonly id: string; readonly sourceId: string }[],
  edges: readonly EdgeLike[],
): readonly ConsistencyScore[] {
  interface Bucket {
    support: number;
    refute: number;
    sources: Set<string>;
    dupSources: Set<string>;
  }
  const byClaim = new Map<string, Bucket>();
  for (const claim of claims) {
    byClaim.set(claim.id, { support: 0, refute: 0, sources: new Set(), dupSources: new Set() });
  }
  const sourceOf = new Map(claims.map((claim) => [claim.id, claim.sourceId] as const));
  for (const edge of edges) {
    const bucket = byClaim.get(edge.claimId);
    if (bucket === undefined) continue;
    const origin = sourceOf.get(edge.claimId);
    if (edge.stance === "support") {
      bucket.support += edge.weight;
      if (edge.basis === "duplicate") bucket.dupSources.add(edge.sourceId);
      else if (edge.sourceId !== origin) bucket.sources.add(edge.sourceId);
    } else if (edge.stance === "refute") {
      bucket.refute += edge.weight;
      bucket.sources.delete(edge.sourceId);
    }
  }

  const verdicts: ConsistencyScore[] = [];
  for (const claim of claims) {
    const bucket = byClaim.get(claim.id);
    const support = bucket?.support ?? 0;
    const refute = bucket?.refute ?? 0;
    const corroboration = (bucket?.sources.size ?? 0) + (bucket?.dupSources.size ?? 0);
    const net = support - refute;
    const consistency = clamp01(0.5 + 0.5 * Math.tanh(CONSISTENCY_DAMPING * 2.2 * net));
    const verdict: ConsistencyScore["verdict"] =
      refute > support * 0.8 && refute > 0.15
        ? "disputed"
        : corroboration >= 2 && consistency >= 0.6
          ? "corroborated"
          : corroboration <= 1
            ? "single_source"
            : "unverified";
    verdicts.push({
      claimId: claim.id,
      sourceId: claim.sourceId,
      support,
      refute,
      corroboration,
      consistency,
      verdict,
    });
  }
  return verdicts;
}

/** Split a source body into rough context windows. */
function splitWindowSentences(text: string): readonly string[] {
  const chunks: string[] = [];
  const rough = text.split(/(?<=[.!?])\s+/);
  let buffer = "";
  for (const sentence of rough) {
    if ((`${buffer} ${sentence}`).length > CONTEXT_WINDOW && buffer.length > 0) {
      chunks.push(buffer.trim());
      buffer = sentence;
    } else {
      buffer = buffer.length === 0 ? sentence : `${buffer} ${sentence}`;
    }
    if (chunks.length >= MAX_WINDOWS_PER_SOURCE) break;
  }
  if (buffer.length > 0 && chunks.length < MAX_WINDOWS_PER_SOURCE) chunks.push(buffer.trim());
  return chunks;
}

/** Pick the window most similar to the claim. */
function contextFor(claimText: string, windows: readonly string[]): string {
  let best = windows[0] ?? claimText;
  let bestScore = -1;
  for (const window of windows) {
    const score = textCosine(claimText, window);
    if (score > bestScore) {
      bestScore = score;
      best = window;
    }
  }
  return best;
}

/** Edge weight from overlap, stance confidence and a refute bias. */
function edgeWeight(overlap: number, confidence: number, stance: SupportEdge["stance"]): number {
  const base = Math.pow(clamp01(overlap), EDGE_LENGTH_NORM) * clamp01(confidence);
  return clamp01(stance === "refute" ? base * 1.1 : base);
}

function isRiseWord(word: string): boolean {
  return /^(?:increase|increas|rise|ris|grew|grow|gain|climb|surge|soar|expand|improv|acceler|strengthen|doubl|tripl|high)/.test(word);
}

interface ConflictShape {
  readonly detail: string;
  readonly explanation: string;
  readonly severity: ConflictRecord["severity"];
}

/** Numeric conflict: same quantity kind and unit, values beyond tolerance. */
function numericConflict(
  a: ClaimRecord,
  b: ClaimRecord,
  subject: string,
  tolerance: number,
): ConflictShape | null {
  const qa = a.quantities.filter((quantity) => quantity.value !== null);
  const qb = b.quantities.filter((quantity) => quantity.value !== null);
  if (qa.length === 0 || qb.length === 0) return null;
  for (const x of qa) {
    for (const y of qb) {
      const comparison = compareQuantities(x, y, tolerance);
      if (comparison.comparable && !comparison.equal) {
        const severity: ConflictRecord["severity"] =
          comparison.relativeDiff > 0.5 ? "high" : comparison.relativeDiff > 0.12 ? "medium" : "low";
        return {
          severity,
          detail: `${formatQuantity(x)} vs ${formatQuantity(y)} (${(comparison.relativeDiff * 100).toFixed(1)}% apart)`,
          explanation:
            `Numeric conflict on "${subject}": one source states ${formatQuantity(x)} while another ` +
            `states ${formatQuantity(y)} — a ${(comparison.relativeDiff * 100).toFixed(1)}% relative ` +
            `difference beyond the ${(tolerance * 100).toFixed(1)}% tolerance. Both quantities share ` +
            `kind '${x.kind}' and compatible units, so this is a disagreement about the same measurement.`,
        };
      }
    }
  }
  return null;
}

function extractYears(text: string): readonly string[] {
  const matches = text.match(/\b(19|20)\d{2}\b/g);
  return matches === null ? [] : [...new Set(matches)];
}

/** Temporal conflict: the same subject pinned to disjoint years. */
function temporalConflict(a: ClaimRecord, b: ClaimRecord, subject: string): ConflictShape | null {
  const yearsA = extractYears(a.text);
  const yearsB = extractYears(b.text);
  if (yearsA.length === 0 || yearsB.length === 0) return null;
  if (!yearsA.every((year) => !yearsB.includes(year))) return null;
  return {
    detail: `time frames ${yearsA.join(", ")} vs ${yearsB.join(", ")}`,
    explanation:
      `Temporal mismatch on "${subject}": the claims anchor the subject to disjoint time frames ` +
      `(${yearsA.join(", ")} vs ${yearsB.join(", ")}). This may be legitimate change over time; ` +
      `prefer the claim whose frame is closest to the reference period and keep the older as context.`,
    severity: "low",
  };
}

function resolutionHintFor(kind: ConflictRecord["kind"]): string {
  switch (kind) {
    case "numeric":
      return "check measurement period and source-of-record precedence";
    case "predicate":
      return "align time frames and verify direction against primary data";
    case "temporal":
      return "prefer the time frame closest to the research question";
    case "attribution":
      return "trace both attributions to the original document";
    default:
      return "compare sources directly";
  }
}

/** Verify a whole claim set across sources. */
export function verifyClaims(input: VerificationInput): VerificationResult {
  const { claims, sources, texts, config } = input;
  const at = input.now();
  const edges: SupportEdge[] = [];
  const conflicts: ConflictRecord[] = [];
  let pairsExamined = 0;
  let pairsSkipped = 0;

  const sourceSentences = new Map<string, readonly string[]>();
  for (const source of sources) {
    sourceSentences.set(source.id, splitWindowSentences(texts.get(source.id) ?? ""));
  }
  const retractedIds = new Set(sources.filter((source) => source.retracted).map((source) => source.id));

  for (const claim of claims) {
    if (retractedIds.has(claim.sourceId)) {
      edges.push({
        id: input.newId("edge"),
        claimId: claim.id,
        sourceId: claim.sourceId,
        otherClaimId: null,
        stance: "refute",
        weight: 0.9,
        cues: ["source-retracted"],
        basis: "retraction",
        createdAt: at,
      });
    }
  }

  for (let i = 0; i < claims.length; i++) {
    const claim = claims[i];
    if (claim === undefined) continue;
    for (let j = 0; j < claims.length; j++) {
      if (i === j) continue;
      const other = claims[j];
      if (other === undefined) continue;
      if (other.sourceId === claim.sourceId) {
        pairsSkipped += 1;
        continue;
      }
      pairsExamined += 1;
      const similarity = claimSimilarity(claim.text, other.text, config.dedupeShingleWords);
      if (similarity < config.minEdgeOverlap) {
        pairsSkipped += 1;
        continue;
      }

      if (similarity >= 0.92) {
        edges.push({
          id: input.newId("edge"),
          claimId: claim.id,
          sourceId: other.sourceId,
          otherClaimId: other.id,
          stance: "support",
          weight: clamp01(0.55 * similarity),
          cues: ["near-identical-statement"],
          basis: "duplicate",
          createdAt: at,
        });
        continue;
      }

      const context = contextFor(other.text, sourceSentences.get(other.sourceId) ?? []);
      const verdict = classifyStance({
        claimText: claim.text,
        contextText: context,
        minOverlap: config.minEdgeOverlap,
        supportCueWeight: config.supportCueWeight,
        refuteCueWeight: config.refuteCueWeight,
      });
      const weight = edgeWeight(verdict.overlap, verdict.confidence, verdict.stance);
      if (verdict.stance !== "neutral" && weight > 0) {
        edges.push({
          id: input.newId("edge"),
          claimId: claim.id,
          sourceId: other.sourceId,
          otherClaimId: other.id,
          stance: verdict.stance,
          weight,
          cues: verdict.cues,
          basis: "lexical",
          createdAt: at,
        });
      }

      if (similarity >= 0.24) {
        const subject = conflictSubject(claim.text, other.text);
        if (subject.length > 0) {
          const numeric = numericConflict(claim, other, subject, config.numericTolerance);
          if (numeric !== null) {
            conflicts.push({
              id: input.newId("conflict"),
              kind: "numeric",
              claimAId: claim.id,
              claimBId: other.id,
              sourceAId: claim.sourceId,
              sourceBId: other.sourceId,
              subject,
              detail: numeric.detail,
              explanation: numeric.explanation,
              severity: numeric.severity,
              resolutionHint: resolutionHintFor("numeric"),
              detectedAt: at,
            });
            continue;
          }
          const dirsA = directionWords(claim.text);
          const dirsB = directionWords(other.text);
          if (
            dirsA.length > 0 &&
            dirsB.length > 0 &&
            !mixedDirections(claim.text) &&
            !mixedDirections(other.text) &&
            dirsA.some(isRiseWord) !== dirsB.some(isRiseWord)
          ) {
            conflicts.push({
              id: input.newId("conflict"),
              kind: "predicate",
              claimAId: claim.id,
              claimBId: other.id,
              sourceAId: claim.sourceId,
              sourceBId: other.sourceId,
              subject,
              detail: `"${dirsA.slice(0, 2).join("/")}" vs "${dirsB.slice(0, 2).join("/")}"`,
              explanation:
                `Predicate opposition on "${subject}": one source describes movement ${dirsA.join(", ")}, ` +
                `the other ${dirsB.join(", ")}. Align the time frames before preferring either claim.`,
              severity: "medium",
              resolutionHint: resolutionHintFor("predicate"),
              detectedAt: at,
            });
            continue;
          }
          const temporal = temporalConflict(claim, other, subject);
          if (temporal !== null) {
            conflicts.push({
              id: input.newId("conflict"),
              kind: "temporal",
              claimAId: claim.id,
              claimBId: other.id,
              sourceAId: claim.sourceId,
              sourceBId: other.sourceId,
              subject,
              detail: temporal.detail,
              explanation: temporal.explanation,
              severity: temporal.severity,
              resolutionHint: resolutionHintFor("temporal"),
              detectedAt: at,
            });
          }
        }
      }
    }
  }

  // Self-support edges give every claim an originating source.
  for (const claim of claims) {
    edges.push({
      id: input.newId("edge"),
      claimId: claim.id,
      sourceId: claim.sourceId,
      otherClaimId: null,
      stance: "support",
      weight: 0.4,
      cues: ["originating-source"],
      basis: "lexical",
      createdAt: at,
    });
  }

  return {
    edges,
    conflicts,
    consistency: consistencyFromEdges(claims, edges),
    pairsExamined,
    pairsSkipped,
    at,
  };
}

/** Count events helper reused by coverage-driven source matching. */
export function claimVectorOf(text: string): ReadonlyMap<string, number> {
  return scanQuantities(text).length > 0
    ? new Map([["has_quantity", scanQuantities(text).length]])
    : new Map<string, number>();
}
