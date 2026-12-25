/**
 * Shared lexical statistics for research.
 *
 * Coverage matching, claim similarity, stance edges and section ranking all
 * reduce to a handful of text primitives: tokenization, term vectors, cosine
 * similarity, shingle Jaccard and keyphrase ranking. Every function is pure
 * and deterministic.
 */

const STOPWORDS: ReadonlySet<string> = new Set([
  "a", "an", "the", "and", "or", "but", "if", "then", "than", "so", "because",
  "as", "of", "at", "by", "for", "with", "about", "against", "between", "into",
  "through", "during", "before", "after", "above", "below", "to", "from", "up",
  "down", "in", "out", "on", "off", "over", "under", "again", "further", "once",
  "here", "there", "when", "where", "why", "how", "all", "any", "both", "each",
  "few", "more", "most", "other", "some", "such", "no", "nor", "not", "only",
  "own", "same", "very", "s", "t", "can", "will", "just", "don", "should",
  "now", "is", "are", "was", "were", "be", "been", "being", "have", "has",
  "had", "having", "do", "does", "did", "doing", "would", "could", "ought",
  "it", "its", "this", "that", "these", "those", "i", "you", "he", "she",
  "we", "they", "them", "his", "her", "their", "our", "your", "my", "me",
  "what", "which", "who", "whom", "whose", "am",
]);

/** True when a lowercase token is a stopword. */
export function isStopword(token: string): boolean {
  return STOPWORDS.has(token);
}

/** True when a token consists only of digits and decimal separators. */
export function isPureNumber(token: string): boolean {
  return /^\d+([.,]\d+)?$/.test(token);
}

/** Lowercase word tokens; numbers and intra-word hyphens survive. */
export function tokenize(text: string): readonly string[] {
  const normalized = text.toLowerCase().replace(/[\u2010-\u2015]/g, "-");
  const tokens: string[] = [];
  let current = "";
  for (const ch of normalized) {
    if (/[a-z0-9-]/.test(ch)) {
      current += ch;
    } else if (current.length > 0) {
      tokens.push(current);
      current = "";
    }
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

/** Tokens with stopwords, pure numbers and single characters removed. */
export function contentTokens(text: string): readonly string[] {
  return tokenize(text).filter((token) => token.length > 1 && !isStopword(token) && !isPureNumber(token));
}

/** Light suffix stripper for plurals and gerunds. */
export function lightStem(token: string): string {
  if (token.length <= 4) return token;
  if (token.endsWith("ies") && token.length > 5) return `${token.slice(0, -3)}y`;
  if (token.endsWith("sses")) return token.slice(0, -2);
  if (token.endsWith("ing") && token.length > 6) return token.slice(0, -3);
  if (token.endsWith("ed") && token.length > 5) return token.slice(0, -2);
  if (token.endsWith("es") && token.length > 5) return token.slice(0, -2);
  if (token.endsWith("s") && !token.endsWith("ss") && !token.endsWith("us")) return token.slice(0, -1);
  return token;
}

/** Stemmed content tokens, the unit of lexical matching. */
export function matchTokens(text: string): readonly string[] {
  return contentTokens(text).map(lightStem);
}

/** Term frequency map over match tokens. */
export function termVector(text: string): ReadonlyMap<string, number> {
  const vector = new Map<string, number>();
  for (const token of matchTokens(text)) {
    vector.set(token, (vector.get(token) ?? 0) + 1);
  }
  return vector;
}

function norm(vector: ReadonlyMap<string, number>): number {
  let sum = 0;
  for (const count of vector.values()) sum += count * count;
  return Math.sqrt(sum);
}

/** Cosine similarity of two term vectors, zero when either is empty. */
export function cosine(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [term, count] of small) {
    const other = large.get(term);
    if (other !== undefined) dot += count * other;
  }
  const denom = norm(a) * norm(b);
  return denom === 0 ? 0 : Math.min(1, dot / denom);
}

/** Cosine similarity of two raw texts. */
export function textCosine(a: string, b: string): number {
  return cosine(termVector(a), termVector(b));
}

/**
 * How much of the query vocabulary appears in the document, with an idf
 * map down-weighting terms common across the corpus. Asymmetric on purpose:
 * a source covering every term of a narrow question scores highly even when
 * the source itself is long.
 */
export function weightedOverlap(
  queryTerms: readonly string[],
  docVector: ReadonlyMap<string, number>,
  idf: ReadonlyMap<string, number>,
): number {
  if (queryTerms.length === 0 || docVector.size === 0) return 0;
  let totalWeight = 0;
  let matched = 0;
  const seen = new Set<string>();
  for (const raw of queryTerms) {
    const term = lightStem(raw);
    if (seen.has(term)) continue;
    seen.add(term);
    const idfWeight = idf.get(term) ?? 1.4;
    totalWeight += idfWeight;
    const tf = docVector.get(term);
    if (tf !== undefined && tf > 0) matched += idfWeight * (tf / (tf + 1.5));
  }
  return totalWeight === 0 ? 0 : Math.min(1, matched / totalWeight);
}

/** Distinct stemmed terms shared by two texts. */
export function sharedTerms(a: string, b: string, limit = 8): readonly string[] {
  const av = termVector(a);
  const bv = termVector(b);
  const shared: string[] = [];
  for (const term of av.keys()) {
    if (bv.has(term)) shared.push(term);
    if (shared.length >= limit) break;
  }
  return shared;
}

/** Word shingles of a text. */
export function shingles(text: string, words: number): ReadonlySet<string> {
  const tokens = tokenize(text);
  const set = new Set<string>();
  if (tokens.length < words) {
    if (tokens.length > 0) set.add(tokens.join(" "));
    return set;
  }
  for (let i = 0; i <= tokens.length - words; i++) {
    set.add(tokens.slice(i, i + words).join(" "));
  }
  return set;
}

/** Jaccard similarity of two sets. */
export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/** Shingle Jaccard over raw texts. */
export function textJaccard(a: string, b: string, words: number): number {
  return jaccard(shingles(a, words), shingles(b, words));
}

/** Content terms ranked by a light frequency and length heuristic. */
export function keyphrases(text: string, limit: number): readonly string[] {
  const counts = new Map<string, number>();
  const order: string[] = [];
  for (const token of contentTokens(text)) {
    const stemmed = lightStem(token);
    if (!counts.has(stemmed)) order.push(stemmed);
    counts.set(stemmed, (counts.get(stemmed) ?? 0) + 1);
  }
  const scored = order.map((term) => ({
    term,
    score: (counts.get(term) ?? 0) * (1 + Math.min(1, term.length / 12)),
  }));
  scored.sort((a, b) => b.score - a.score || order.indexOf(a.term) - order.indexOf(b.term));
  return scored.slice(0, Math.max(0, limit)).map((entry) => entry.term);
}

/** Smoothed inverse document frequency over a corpus of raw texts. */
export function buildIdf(documents: readonly string[]): ReadonlyMap<string, number> {
  const df = new Map<string, number>();
  for (const doc of documents) {
    const seen = new Set(matchTokens(doc));
    for (const term of seen) df.set(term, (df.get(term) ?? 0) + 1);
  }
  const n = Math.max(1, documents.length);
  const idf = new Map<string, number>();
  for (const [term, count] of df) idf.set(term, Math.log(1 + n / count));
  return idf;
}

/** Capitalized-word spans, a cheap named-entity detector. */
export function capitalizedSpans(text: string): readonly { start: number; end: number; text: string }[] {
  const spans: { start: number; end: number; text: string }[] = [];
  const re = /[A-Z][A-Za-z0-9&.'-]*/g;
  const matches: { start: number; end: number; word: string }[] = [];
  let m: RegExpExecArray | null = re.exec(text);
  while (m !== null) {
    matches.push({ start: m.index, end: m.index + m[0].length, word: m[0] });
    m = re.exec(text);
  }
  const particles = new Set(["of", "the", "and", "de", "van", "von", "da"]);
  let i = 0;
  while (i < matches.length) {
    const first = matches[i];
    if (first === undefined) break;
    const atStart = first.start === 0 || /(^|[.!?]\s+)$/.test(text.slice(0, first.start));
    if (atStart && (i + 1 >= matches.length || (matches[i + 1]?.start ?? 0) > first.end + 1)) {
      i += 1;
      continue;
    }
    let end = first.end;
    let j = i + 1;
    while (j < matches.length) {
      const next = matches[j];
      if (next === undefined) break;
      const between = text.slice(end, next.start);
      if (between === " " || (between.length > 0 && between.split(" ").every((part) => part === "" || particles.has(part.toLowerCase())))) {
        end = next.end;
        j += 1;
      } else {
        break;
      }
    }
    spans.push({ start: first.start, end, text: text.slice(first.start, end) });
    i = j;
  }
  return spans;
}

/** Clamp into [0, 1]. */
export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** Arithmetic mean; zero for an empty array. */
export function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

/** Mean of the top k values, descending. */
export function topKMean(values: readonly number[], k: number): number {
  if (k <= 0 || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => b - a);
  return mean(sorted.slice(0, k));
}

/** Truncate on a word boundary with an ellipsis. */
export function truncate(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  const cut = clean.slice(0, Math.max(0, maxChars - 1));
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}
