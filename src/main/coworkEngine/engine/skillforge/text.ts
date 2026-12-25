/**
 * @cowork/engine — skillforge: lexical primitives for search and linting.
 *
 * Tokenization with a stoplist and light suffix stripping, trigram shingles
 * for fuzzy name matches, a bounded Levenshtein for near-collision detection,
 * and snippet extraction. All functions are pure and bounded.
 */

/** Terms that appear in nearly every skill and carry little signal. */
export const STOPWORDS: ReadonlySet<string> = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "can", "do", "for",
  "from", "has", "have", "how", "if", "in", "into", "is", "it", "its", "may",
  "must", "no", "not", "of", "on", "or", "our", "own", "per", "should", "so",
  "some", "such", "than", "that", "the", "their", "then", "there", "these",
  "this", "to", "up", "use", "used", "using", "was", "we", "were", "what",
  "when", "which", "who", "will", "with", "within", "would", "you", "your",
  "skill", "skills", "step", "steps", "agent", "agents", "task", "tasks",
]);

const TOKEN_SPLIT = /[^a-z0-9]+/;

function stripSuffix(token: string): string {
  if (token.length >= 5 && token.endsWith("ies")) return `${token.slice(0, -3)}y`;
  if (token.length >= 5 && (token.endsWith("ing") || token.endsWith("ed"))) {
    const stem = token.slice(0, -3);
    if (stem.length >= 2 && stem[stem.length - 1] === stem[stem.length - 2]) return stem.slice(0, -1);
    return stem;
  }
  if (token.length >= 4 && token.endsWith("es")) return token.slice(0, -2);
  if (token.length >= 4 && token.endsWith("s") && !token.endsWith("ss")) return token.slice(0, -1);
  return token;
}

function normalizeToken(raw: string): string | null {
  if (raw.length < 2 || raw.length > 32) return null;
  if (/^\d+$/.test(raw)) return null;
  const stripped = stripSuffix(raw);
  return stripped.length >= 2 ? stripped : raw;
}

/** Tokenize text into the index vocabulary (duplicates preserved). */
export function tokenize(text: string): readonly string[] {
  const out: string[] = [];
  for (const raw of text.toLowerCase().split(TOKEN_SPLIT)) {
    if (raw.length === 0 || STOPWORDS.has(raw)) continue;
    const token = normalizeToken(raw);
    if (token !== null) out.push(token);
  }
  return out;
}

/** Tokenize a map of term → occurrence count. */
export function termFrequencies(text: string): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokenize(text)) counts.set(token, (counts.get(token) ?? 0) + 1);
  return counts;
}

/** Split camelCase / snake_case / kebab-case identifiers into tokens. */
export function tokenizeIdentifier(name: string): readonly string[] {
  return tokenize(name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-.]+/g, " ").toLowerCase());
}

/** Character trigram shingles of a normalized string. */
export function trigrams(text: string): ReadonlySet<string> {
  const normalized = text.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const grams = new Set<string>();
  if (normalized.length < 3) {
    if (normalized.length > 0) grams.add(normalized);
    return grams;
  }
  for (let i = 0; i <= normalized.length - 3; i++) grams.add(normalized.slice(i, i + 3));
  return grams;
}

/** Jaccard similarity over trigram shingles, in [0, 1]. */
export function trigramSimilarity(a: string, b: string): number {
  const gramsA = trigrams(a);
  const gramsB = trigrams(b);
  if (gramsA.size === 0 && gramsB.size === 0) return 1;
  if (gramsA.size === 0 || gramsB.size === 0) return 0;
  let intersection = 0;
  for (const gram of gramsA) if (gramsB.has(gram)) intersection++;
  const union = gramsA.size + gramsB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Bounded Levenshtein distance with an early bail-out. Returns `max + 1` as
 * soon as the best possible distance exceeds `max`.
 */
export function boundedLevenshtein(a: string, b: string, max: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const previous = new Array<number>(b.length + 1);
  const current = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) previous[j] = j;
  for (let i = 1; i <= a.length; i++) {
    current[0] = i;
    let rowMin = current[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      if (current[j] < rowMin) rowMin = current[j];
    }
    if (rowMin > max) return max + 1;
    for (let j = 0; j <= b.length; j++) previous[j] = current[j];
  }
  return previous[b.length] ?? max + 1;
}

/** Cosine similarity of two term-frequency maps. */
export function cosineSimilarity(
  a: ReadonlyMap<string, number>,
  b: ReadonlyMap<string, number>,
): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const value of a.values()) normA += value * value;
  for (const value of b.values()) normB += value * value;
  for (const [term, valueA] of a) {
    const valueB = b.get(term);
    if (valueB !== undefined) dot += valueA * valueB;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** Build a short search snippet around the first query term. */
export function buildSnippet(body: string, terms: readonly string[], maxChars: number): string {
  const clean = body.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  const lowered = clean.toLowerCase();
  let start = -1;
  for (const term of terms) {
    const index = lowered.indexOf(term);
    if (index >= 0 && (start < 0 || index < start)) start = index;
  }
  if (start < 0) start = 0;
  const from = Math.max(0, start - Math.floor(maxChars / 3));
  const slice = clean.slice(from, from + maxChars);
  return `${from > 0 ? "…" : ""}${slice}${from + maxChars < clean.length ? "…" : ""}`;
}
