/**
 * String similarity metrics: Jaro, Jaro-Winkler, character-bigram cosine.
 * Word-level Jaccard and Levenshtein live in `text.ts`; this module adds the
 * finer-grained metrics used by skill dedup (L1), trajectory signature
 * matching, and config "did you mean" diagnostics.
 */
import { tokenize } from './text.js';

/** Jaro similarity in [0,1]. */
export function jaro(a: string, b: string): number {
  if (a.length === 0 && b.length === 0) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  const matchWindow = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const aMatched = new Array<boolean>(a.length).fill(false);
  const bMatched = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    const lo = Math.max(0, i - matchWindow);
    const hi = Math.min(b.length - 1, i + matchWindow);
    for (let j = lo; j <= hi; j++) {
      if (bMatched[j] || a[i] !== b[j]) continue;
      aMatched[i] = true;
      bMatched[j] = true;
      matches++;
      break;
    }
  }
  if (matches === 0) return 0;
  let transpositions = 0;
  let k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!aMatched[i]) continue;
    while (!bMatched[k]) k++;
    if (a[i] !== b[k]) transpositions++;
    k++;
  }
  const m = matches;
  return (m / a.length + m / b.length + (m - transpositions / 2) / m) / 3;
}

/** Jaro-Winkler similarity: Jaro boosted for common prefixes. */
export function jaroWinkler(a: string, b: string, prefixScale = 0.1): number {
  const j = jaro(a, b);
  let prefix = 0;
  const maxPrefix = 4;
  for (let i = 0; i < Math.min(maxPrefix, a.length, b.length); i++) {
    if (a[i] === b[i]) prefix++;
    else break;
  }
  return j + prefix * prefixScale * (1 - j);
}

/** Character n-gram set of a string. */
export function charNGrams(s: string, n: number): Map<string, number> {
  const out = new Map<string, number>();
  const padded = ` ${s.toLowerCase()} `;
  for (let i = 0; i + n <= padded.length; i++) {
    const g = padded.slice(i, i + n);
    out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

/** Cosine similarity over character-bigram bags in [0,1]. */
export function cosineBigram(a: string, b: string): number {
  const A = charNGrams(a, 2);
  const B = charNGrams(b, 2);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const v of A.values()) normA += v * v;
  for (const [g, v] of B) {
    normB += v * v;
    const av = A.get(g);
    if (av) dot += av * v;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** Word-set Jaccard in [0,1] (delegates tokenization to text.ts). */
export function jaccardWords(a: string, b: string): number {
  const A = new Set(tokenize(a));
  const B = new Set(tokenize(b));
  if (A.size === 0 && B.size === 0) return 1;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  const union = A.size + B.size - inter;
  return union === 0 ? 0 : inter / union;
}

/** Composite similarity: max of Jaro-Winkler and word Jaccard (fast, robust). */
export function bestSimilarity(a: string, b: string): number {
  return Math.max(jaroWinkler(a, b), jaccardWords(a, b));
}

/**
 * Suggest the closest entry to a misspelled key: returns entries whose
 * similarity >= threshold, best first (max 5).
 */
export function suggestClosest<T>(candidates: Iterable<T>, keyOf: (c: T) => string, query: string, threshold = 0.5): T[] {
  return [...candidates]
    .map((c) => ({ c, score: bestSimilarity(keyOf(c), query) }))
    .filter((x) => x.score >= threshold)
    .sort((x, y) => y.score - x.score)
    .slice(0, 5)
    .map((x) => x.c);
}
