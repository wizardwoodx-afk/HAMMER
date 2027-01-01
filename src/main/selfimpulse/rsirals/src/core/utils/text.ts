/**
 * Text similarity + token estimation used by L3 trajectory dedup and L1
 * skill retrieval. Pure string algorithms, no embeddings required.
 */

/** Word tokenizer: lowercase alphanumeric words (CJK-safe split). */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[\s\p{P}\p{S}]+/u)
    .filter((w) => w.length > 0);
}

/** Multi-set (bag) Jaccard-ish overlap of two token lists. */
export function tokenOverlap(a: string, b: string): number {
  const ta = tokenize(a);
  const tb = tokenize(b);
  if (ta.length === 0 && tb.length === 0) return 1;
  const countsA = new Map<string, number>();
  for (const t of ta) countsA.set(t, (countsA.get(t) ?? 0) + 1);
  let inter = 0;
  for (const t of tb) {
    const c = countsA.get(t) ?? 0;
    if (c > 0) {
      inter++;
      countsA.set(t, c - 1);
    }
  }
  return (2 * inter) / (ta.length + tb.length);
}

/** Set Jaccard similarity of two token sets. */
export function jaccard(a: string, b: string): number {
  const sa = new Set(tokenize(a));
  const sb = new Set(tokenize(b));
  if (sa.size === 0 && sb.size === 0) return 1;
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter++;
  return inter / (sa.size + sb.size - inter);
}

/** Levenshtein edit distance (banded DP, O(n*m) memory-minimized). */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[b.length]!;
}

/** Normalized edit similarity in [0,1] (1 = identical). */
export function editSimilarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshtein(a, b) / maxLen;
}

/** Longest common subsequence length (for skill-body alignment). */
export function lcsLength(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    let diag = 0;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j]!;
      dp[j] = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? diag + 1 : Math.max(dp[j]!, dp[j - 1]!);
      diag = tmp;
    }
  }
  return dp[n]!;
}

/** Estimate token count (~chars/4 heuristic, close for English + code). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Truncate text to a token budget on word boundaries, appending a marker. */
export function truncateToTokenBudget(text: string, maxTokens: number, marker = '…[truncated]'): string {
  if (estimateTokens(text) <= maxTokens) return text;
  const maxChars = Math.max(0, maxTokens * 4 - marker.length);
  let cut = text.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(' ');
  if (lastSpace > maxChars * 0.6) cut = cut.slice(0, lastSpace);
  return cut + marker;
}

/** Escape a string for literal inclusion in a RegExp. */
export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** URL-slugify a skill/tool name. */
export function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

/** Indent every non-empty line by `pad`. */
export function indent(text: string, pad = '  '): string {
  return text.split('\n').map((l) => (l.length > 0 ? pad + l : l)).join('\n');
}

/** Strip common leading indentation (dedent). */
export function dedent(text: string): string {
  const lines = text.split('\n');
  let common: number | null = null;
  for (const l of lines) {
    if (l.trim() === '') continue;
    const m = /^[\t ]*/.exec(l)!;
    const len = m[0].length;
    common = common === null ? len : Math.min(common, len);
  }
  if (common === null || common === 0) return text;
  return lines.map((l) => l.slice(common!)).join('\n');
}
