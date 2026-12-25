/**
 * Shared pure helpers for the L1 layer: ids, time, text tokenization,
 * similarity math and deterministic hashing. No domain logic lives here.
 */
import { createHash } from 'node:crypto';

/** ISO-8601 UTC timestamp for records. */
export function nowIso(): string {
  return new Date().toISOString();
}

/** Monotonic-ish unique id with a readable prefix (crypto-random, not sequential). */
export function l1Id(prefix: string): string {
  const rand = createHash('sha256')
    .update(`${Date.now().toString(36)}:${Math.random()}:${prefix}:${process.hrtime.bigint()}`)
    .digest('hex')
    .slice(0, 16);
  return `${prefix}_${rand}`;
}

/** Clamp a number into [min, max]. */
export function clamp(n: number, min: number, max: number): number {
  if (Number.isNaN(n)) return min;
  return Math.min(max, Math.max(min, n));
}

/** Exponential decay factor for age `ageSteps` with half-life `halfLife` (must be > 0). */
export function decayFactor(ageSteps: number, halfLife: number): number {
  if (halfLife <= 0) return 1;
  return Math.pow(0.5, ageSteps / halfLife);
}

/** Cosine similarity between two vectors; returns 0 when either is empty or lengths mismatch. */
export function cosine(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** Deterministic 32-bit FNV-1a hash, used for clustering and stable shingle keys. */
export function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Stable short digest (first 12 hex chars of sha256) used for content addressing. */
export function contentDigest(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

/** Very small deterministic pseudo-random generator (mulberry32) for reproducible tests/sampling. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Lightweight tokenizer for lexical search (BM25).
 * Lowercases, splits on non-alphanumerics, strips tokens <= 1 char and stopwords.
 */
const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'for', 'if', 'in',
  'into', 'is', 'it', 'no', 'not', 'of', 'on', 'or', 's', 'such', 't', 'that',
  'the', 'their', 'then', 'there', 'these', 'they', 'this', 'to', 'was', 'will', 'with',
]);

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9_]+/g) ?? []).filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/** Jaccard similarity over token sets — cheap near-duplicate signal for consolidation. */
export function jaccard(a: string, b: string): number {
  const sa = new Set(tokenize(a));
  const sb = new Set(tokenize(b));
  if (sa.size === 0 && sb.size === 0) return 0;
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter++;
  return inter / (sa.size + sb.size - inter);
}

/** Levenshtein edit distance (bounded) — used by the failure analyzer for root-cause clustering. */
export function levenshtein(a: string, b: string, max = 64): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev = new Array<number>(b.length + 1);
  const cur = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > max) return max + 1;
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
  }
  return prev[b.length];
}

/** Normalize a similarity in [0,1] by clamping negative cosine values to 0. */
export function normalizeSimilarity(v: number): number {
  return clamp(v, 0, 1);
}

/**
 * Rolling mean of a numeric series (O(1) incremental via Welford-free count sum).
 * Used by SAGE Usage statistics for smoothed success rates.
 */
export class RollingMean {
  private sum = 0;
  private count = 0;
  constructor(private readonly windowSize: number) {}
  push(value: number): void {
    this.sum += value;
    this.count++;
    if (this.count > this.windowSize) {
      // Rebuild lazily: subtract the value that fell out is unknown, so rebuild from history.
      this.history.push(value);
      if (this.history.length > this.windowSize) this.history.shift();
      this.sum = this.history.reduce((s, v) => s + v, 0);
      this.count = this.history.length;
    } else {
      this.history.push(value);
    }
  }
  private history: number[] = [];
  get mean(): number {
    return this.count === 0 ? 0 : this.sum / this.count;
  }
  get size(): number {
    return this.count;
  }
  reset(): void {
    this.sum = 0;
    this.count = 0;
    this.history = [];
  }
}

/** Format bytes for human-readable logs. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

/** Truncate text to `max` chars with an ellipsis marker (word-boundary aware). */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut) + '…';
}

/** Parse a cron-ish interval descriptor accepted by the reflection scheduler. */
export function parseIntervalMs(spec: string): number {
  const m = /^(\d+)(ms|s|m|h|d)$/.exec(spec.trim());
  if (!m) throw new Error(`invalid interval spec '${spec}'`);
  const n = Number(m[1]);
  switch (m[2]) {
    case 'ms': return n;
    case 's': return n * 1000;
    case 'm': return n * 60_000;
    case 'h': return n * 3_600_000;
    case 'd': return n * 86_400_000;
    default: throw new Error(`invalid interval unit '${m[2]}'`);
  }
}

/** True only for a missing file. Stores must surface every other read error. */
export function isFileNotFound(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

let atomicWriteSeq = 0;

/**
 * Unique sibling temp path for an atomic write. A shared `${file}.tmp` lets
 * concurrent writers truncate each other's in-progress payload before rename.
 */
export function atomicTempPath(filePath: string): string {
  return `${filePath}.${process.pid}.${Date.now().toString(36)}.${atomicWriteSeq++}.tmp`;
}
