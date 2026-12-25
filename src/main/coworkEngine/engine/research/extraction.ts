/**
 * Claim extraction.
 *
 * Source text becomes scored, attributed claims in seven steps: sentence
 * segmentation, falsifiability signal capture, kind classification, score
 * composition, entity and quantity capture with offsets, near-duplicate
 * suppression and a per-source top-k cap.
 */

import type {
  ClaimKind,
  ClaimRecord,
  EntityMention,
  FalsifiabilitySignals,
  Millis,
  QuantityCapture,
} from "./types";
import type { ResearchConfig } from "./config";
import { splitSentences } from "./segment";
import { scanQuantities } from "./numbers";
import {
  capitalizedSpans,
  clamp01,
  contentTokens,
  isStopword,
  keyphrases,
  lightStem,
  matchTokens,
  textCosine,
  textJaccard,
} from "./textstats";

const COMPARATIVE_PATTERNS: readonly RegExp[] = [
  /\b(?:more|less|fewer|greater|larger|smaller|faster|slower|higher|lower|cheaper|stronger|weaker)\b(?:\s+than)?/i,
  /\b(?:best|worst|largest|smallest|fastest|biggest|most|least|first|last|leading|dominant)\b/i,
  /\b(?:compared to|relative to|versus|outperforms|exceeds|surpasses)\b/i,
];

const CAUSAL_PATTERNS: readonly RegExp[] = [
  /\b(?:because|due to|owing to|as a result of|caused by|leads? to|results? in|driven by|stems from|attributable to)\b/i,
  /\b(?:increase[sd]?|reduce[sd]?|improve[sd]?|prevent[sd]?|enable[sd]?)\b.{0,30}\b(?:by|through|via)\b/i,
  /\b(?:therefore|thus|consequently|accordingly|hence)\b/i,
];

const HEDGE_PATTERNS: readonly RegExp[] = [
  /\b(?:may|might|could|possibly|perhaps|likely|unlikely|presumably|apparently|reportedly|allegedly|seems?|appears?)\b/i,
  /\b(?:some|certain|several)\s+(?:analysts|researchers|experts|critics|sources|observers)\b/i,
  /\b(?:suggests?|indicates?|implies|hints?|speculat\w+)\b/i,
];

const ABSOLUTE_PATTERNS: readonly RegExp[] = [
  /\b(?:always|never|all|none|every|no one|everyone|nothing|impossible|certainly|definitely|undoubtedly|guaranteed)\b/i,
  /\b(?:only|unique|sole|first ever|unprecedented)\b/i,
];

const QUOTE_PATTERN = /["“”«»]([^"“”«»]{4,})["“”«»]/;

const TEMPORAL_PATTERNS: readonly RegExp[] = [
  /\b(?:in|since|by|until|during|before|after)\s+(?:19|20)\d{2}\b/i,
  /\b(?:last|next|this|past|coming)\s+(?:year|month|week|decade|quarter)\b/i,
];

const DEFINITIONAL_PATTERNS: readonly RegExp[] = [
  /\b(?:is defined as|refers to|is known as|means|is a term for|describes)\b/i,
  /\b(?:called|termed|named|coined)\b/i,
];

function countMatches(patterns: readonly RegExp[], text: string): number {
  let count = 0;
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    if (pattern.test(text)) count += 1;
  }
  return count;
}

/** Capture the falsifiability signals of one sentence. */
export function captureSignals(sentence: string): FalsifiabilitySignals {
  const quantities = scanQuantities(sentence);
  return {
    numbers: quantities.filter((quantity) => quantity.kind !== "year").length,
    comparatives: countMatches(COMPARATIVE_PATTERNS, sentence),
    causal: countMatches(CAUSAL_PATTERNS, sentence),
    hedges: countMatches(HEDGE_PATTERNS, sentence),
    namedEntities: capitalizedSpans(sentence).length,
    absolutes: countMatches(ABSOLUTE_PATTERNS, sentence),
    quotes: QUOTE_PATTERN.test(sentence) ? 1 : 0,
  };
}

function typeEntity(span: string, sentence: string): EntityMention["type"] {
  const before = sentence.slice(0, Math.max(0, sentence.indexOf(span))).toLowerCase();
  if (/\b(?:in|at|near|across|from)\s+$/.test(before) && /\b(?:city|capital|region|province|island|river)\b/i.test(span)) {
    return "place";
  }
  if (/\b(?:inc|corp|ltd|llc|gmbh|group|holdings|company|technologies|labs)\b/i.test(span)) return "org";
  if (/^(?:dr|mr|mrs|ms|prof|president|ceo|senator|minister)\.?\s/i.test(span)) return "person";
  if (/\b(?:inc|ios|android|windows|iphone|gpt|gpus?|cpu)\b/i.test(span)) return "product";
  if (/(?:19|20)\d{2}/.test(span)) return "date";
  if (span.split(/\s+/).length === 1) return "term";
  return "named";
}

/** Capture entity mentions with sentence-relative offsets. */
export function captureEntities(sentence: string): readonly EntityMention[] {
  const mentions: EntityMention[] = [];
  for (const span of capitalizedSpans(sentence)) {
    mentions.push({
      text: span.text,
      type: typeEntity(span.text, sentence),
      start: span.start,
      end: span.end,
    });
  }
  const dateRe = /\b(?:\d{1,2}\s+(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{4}|\d{4}-\d{2}-\d{2})\b/gi;
  let match: RegExpExecArray | null = dateRe.exec(sentence);
  while (match !== null) {
    mentions.push({ text: match[0], type: "date", start: match.index, end: match.index + match[0].length });
    match = dateRe.exec(sentence);
  }
  return mentions.sort((a, b) => a.start - b.start);
}

/** Classify one sentence into its claim kind. */
export function classifyClaimKind(
  sentence: string,
  signals: FalsifiabilitySignals,
  quantities: readonly QuantityCapture[],
): ClaimKind {
  const nonYear = quantities.filter((quantity) => quantity.kind !== "year");
  if (nonYear.length > 0 && signals.comparatives > 0) return "comparative";
  if (nonYear.length > 0 || quantities.some((quantity) => quantity.kind === "year")) return "numeric";
  if (DEFINITIONAL_PATTERNS.some((pattern) => pattern.test(sentence))) return "definitional";
  if (signals.causal > 0) return "causal";
  if (TEMPORAL_PATTERNS.some((pattern) => pattern.test(sentence))) return "temporal";
  if (signals.comparatives > 0) return "comparative";
  if (signals.namedEntities > 0 || signals.quotes > 0) return "attributive";
  return "factual";
}

/** Score one claim candidate in [0, 1]. */
export function scoreClaim(
  sentence: string,
  signals: FalsifiabilitySignals,
  entityCount: number,
  quantityCount: number,
): number {
  let score = 0.18;
  score += Math.min(0.3, quantityCount * 0.14);
  score += Math.min(0.16, signals.causal * 0.08);
  score += Math.min(0.16, signals.comparatives * 0.07);
  score += Math.min(0.12, entityCount * 0.04);
  score += Math.min(0.12, signals.namedEntities * 0.03);
  score += Math.min(0.08, signals.absolutes * 0.05);
  score += signals.quotes > 0 ? 0.06 : 0;
  score -= Math.min(0.22, signals.hedges * 0.06);

  const words = sentence.split(/\s+/).length;
  const lengthFactor = words <= 6 ? 0.75 : words <= 40 ? 1 : Math.max(0.7, 1 - (words - 40) * 0.008);
  return clamp01(score * lengthFactor);
}

/** Similarity of two claims with quantity overlap weighted in. */
export function claimSimilarity(a: string, b: string, shingleWords: number): number {
  const jaccard = textJaccard(a, b, shingleWords);
  const aKeys = quantityKeys(scanQuantities(a));
  const bKeys = quantityKeys(scanQuantities(b));
  let quantityOverlap = 0;
  if (aKeys.size > 0 && bKeys.size > 0) {
    let shared = 0;
    for (const key of aKeys) if (bKeys.has(key)) shared += 1;
    quantityOverlap = shared / Math.max(aKeys.size, bKeys.size);
  }
  return clamp01(Math.max(jaccard, 0.65 * quantityOverlap + 0.2 * jaccard));
}

/** Normalized quantity keys so rounded magnitudes collide. */
export function quantityKeys(quantities: readonly QuantityCapture[]): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const quantity of quantities) {
    if (quantity.value === null) continue;
    const abs = Math.abs(quantity.value);
    const magnitude = quantity.kind === "year"
      ? String(quantity.value)
      : abs === 0 ? "0" : `1e${Math.floor(Math.log10(abs))}`;
    keys.add(`${quantity.kind}:${magnitude}`);
  }
  return keys;
}

/** Content-term overlap of two claims. */
export function claimSharedTerms(a: string, b: string): readonly string[] {
  const aTokens = new Set(matchTokens(a));
  const shared: string[] = [];
  for (const token of matchTokens(b)) {
    if (aTokens.has(token) && !isStopword(token)) shared.push(token);
    if (shared.length >= 8) break;
  }
  return [...new Set(shared)];
}

/** Keywords of a claim, stemmed. */
export function claimKeywords(claim: ClaimRecord): readonly string[] {
  return claim.keywords.length > 0
    ? claim.keywords
    : contentTokens(claim.text).map(lightStem).slice(0, 6);
}

interface ClaimCandidate {
  readonly text: string;
  readonly spanStart: number;
  readonly spanEnd: number;
  readonly sentenceIndex: number;
  readonly score: number;
  readonly kind: ClaimKind;
  readonly signals: FalsifiabilitySignals;
  readonly entities: readonly EntityMention[];
  readonly quantities: readonly QuantityCapture[];
  readonly keywords: readonly string[];
}

/** Result of extracting claims from one source. */
export interface ExtractionResult {
  readonly claims: readonly ClaimRecord[];
  readonly sentencesScanned: number;
  readonly fragmentsDropped: number;
  readonly duplicatesSuppressed: number;
  readonly at: Millis;
}

/** Extract claims from one source. */
export function extractClaims(
  text: string,
  ctx: {
    readonly sourceId: string;
    readonly config: ResearchConfig;
    readonly now: () => Millis;
    readonly newId: (prefix: string) => string;
    readonly existingClaims?: readonly { readonly text: string }[];
  },
): ExtractionResult {
  const sentences = splitSentences(text);
  const candidates: ClaimCandidate[] = [];
  let fragmentsDropped = 0;
  let duplicatesSuppressed = 0;
  const acceptedTexts: string[] = [...(ctx.existingClaims ?? []).map((claim) => claim.text)];

  for (let i = 0; i < sentences.length; i++) {
    const sentence = sentences[i];
    if (sentence === undefined) continue;
    const clean = sentence.text.replace(/\s+/g, " ").trim();
    if (clean.length < ctx.config.minClaimChars || clean.length > ctx.config.maxClaimChars) {
      fragmentsDropped += 1;
      continue;
    }

    const signals = captureSignals(clean);
    const entities = captureEntities(clean);
    const quantities = scanQuantities(clean);
    const kind = classifyClaimKind(clean, signals, quantities);
    const score = scoreClaim(clean, signals, entities.length, quantities.length);
    if (score < ctx.config.claimScoreFloor) {
      fragmentsDropped += 1;
      continue;
    }

    const duplicate = acceptedTexts.some(
      (other) =>
        textJaccard(clean, other, ctx.config.dedupeShingleWords) >= ctx.config.claimSimilarityThreshold ||
        (clean.length < 160 && textCosine(clean, other) >= ctx.config.claimSimilarityThreshold + 0.06),
    );
    if (duplicate) {
      duplicatesSuppressed += 1;
      continue;
    }
    acceptedTexts.push(clean);

    candidates.push({
      text: clean,
      spanStart: sentence.start,
      spanEnd: sentence.end,
      sentenceIndex: i,
      score,
      kind,
      signals,
      entities,
      quantities,
      keywords: keyphrases(clean, 6),
    });
  }

  const capped = [...candidates]
    .sort((a, b) => b.score - a.score || a.sentenceIndex - b.sentenceIndex)
    .slice(0, ctx.config.maxClaimsPerSource);
  const at = ctx.now();
  const claims: ClaimRecord[] = capped.map((candidate) => ({
    id: ctx.newId("claim"),
    sourceId: ctx.sourceId,
    text: candidate.text,
    spanStart: candidate.spanStart,
    spanEnd: candidate.spanEnd,
    sentenceIndex: candidate.sentenceIndex,
    score: candidate.score,
    kind: candidate.kind,
    signals: candidate.signals,
    entities: candidate.entities,
    quantities: candidate.quantities,
    keywords: candidate.keywords,
    createdAt: at,
  }));

  return {
    claims,
    sentencesScanned: sentences.length,
    fragmentsDropped,
    duplicatesSuppressed,
    at,
  };
}
