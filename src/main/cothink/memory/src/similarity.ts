/**
 * Text comparison for memory: normalization, tokenization, Jaccard and
 * overlap similarity, content fingerprints, numeric extraction, and negation
 * detection. Pure string functions with no clock and no I/O.
 */

import { sha256HexUtf8 } from "@co-think/contracts";

/** Lowercased, whitespace-collapsed, punctuation-trimmed text. */
export function normalizeContent(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/^[\s.,;:!?"'`()[\]{}]+|[\s.,;:!?"'`()[\]{}]+$/g, "")
    .trim();
}

/** Comparison tokens: lowercase words of at least three characters. */
export function tokenize(text: string): readonly string[] {
  return normalizeContent(text)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 2);
}

/** Jaccard similarity of two token sets, 0..1. */
export function jaccard(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let intersection = 0;
  for (const token of setA) if (setB.has(token)) intersection++;
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/** Overlap coefficient: shared tokens over the smaller set, 0..1. */
export function overlapCoefficient(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let intersection = 0;
  for (const token of setA) if (setB.has(token)) intersection++;
  return intersection / Math.min(setA.size, setB.size);
}

/** Jaccard similarity of two texts by token set. */
export function similarity(a: string, b: string): number {
  return jaccard(tokenize(a), tokenize(b));
}

/** Overlap similarity of two texts by token set. */
export function overlapSimilarity(a: string, b: string): number {
  return overlapCoefficient(tokenize(a), tokenize(b));
}

/** Tokens two texts share, sorted for deterministic output. */
export function sharedTokens(a: string, b: string): readonly string[] {
  const setB = new Set(tokenize(b));
  return [...new Set(tokenize(a))]
    .filter((token) => setB.has(token))
    .sort();
}

/** Count of shared tokens, a cheap relatedness probe. */
export function sharedTokenCount(a: string, b: string): number {
  return sharedTokens(a, b).length;
}

/** Deterministic content fingerprint: a short digest of normalized text. */
export function contentFingerprint(content: string): string {
  return sha256HexUtf8(normalizeContent(content)).slice(0, 16);
}

/** Numbers mentioned in a text, in order (integers and decimals). */
export function numbersIn(text: string): readonly number[] {
  const out: number[] = [];
  for (const match of text.matchAll(/-?\d+(?:\.\d+)?/g)) {
    const value = Number(match[0]);
    if (Number.isFinite(value)) out.push(value);
  }
  return out;
}

/** Negation cues that flip a statement's polarity. */
const NEGATION_CUES: readonly RegExp[] = [
  /\b(?:not|no|never|none|nobody|nothing|nowhere)\b/i,
  /\b(?:isn't|aren't|wasn't|weren't|don't|doesn't|didn't|can't|couldn't|won't|wouldn't|shouldn't|hasn't|haven't)\b/i,
  /\bn't\b/i,
];

/** Whether a text carries a negation cue. */
export function isNegated(text: string): boolean {
  return NEGATION_CUES.some((cue) => cue.test(text));
}

/** Whether two texts disagree in polarity. */
export function polarityClash(a: string, b: string): boolean {
  return isNegated(a) !== isNegated(b);
}

/** Sentence split that keeps abbreviations intact enough for memory text. */
export function sentencesOf(text: string): readonly string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}
