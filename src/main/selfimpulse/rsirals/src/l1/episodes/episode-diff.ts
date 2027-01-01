/**
 * Episode similarity and near-duplicate detection. Uses character n-gram
 * shingles with Jaccard hashing to cheaply compare episode task inputs and
 * transcripts; powers replay de-duplication, consolidation clustering and the
 * few-shot picker's diversity guard.
 */
import type { EpisodeRecord } from '../schemas/episode.js';
import { fnv1a, clamp } from '../utils.js';

export interface ShingleOptions {
  /** Character n-gram width. */
  shingleSize?: number;
  /** Number of min-hash bands (higher = more accurate, slower). */
  bands?: number;
}

const DEFAULT_SHINGLE: Required<ShingleOptions> = { shingleSize: 5, bands: 16 };

/** Compute a bounded min-hash signature for a text. */
export function minhashSignature(text: string, opts: ShingleOptions = {}): number[] {
  const o = { ...DEFAULT_SHINGLE, ...opts };
  const normalized = text.toLowerCase().replace(/\s+/g, ' ').trim();
  const shingles = new Set<string>();
  for (let i = 0; i + o.shingleSize <= normalized.length; i++) {
    shingles.add(normalized.slice(i, i + o.shingleSize));
  }
  if (shingles.size === 0 && normalized.length > 0) shingles.add(normalized);
  const signature: number[] = [];
  for (let b = 0; b < o.bands; b++) {
    let min = 0xffffffff;
    for (const s of shingles) {
      const h = fnv1a(`${b}:${s}`);
      if (h < min) min = h;
    }
    signature.push(min === 0xffffffff ? 0 : min);
  }
  return signature;
}

/** Estimated Jaccard similarity between two min-hash signatures in [0,1]. */
export function signatureSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let same = 0;
  for (let i = 0; i < a.length; i++) if (a[i] === b[i]) same++;
  return same / a.length;
}

/** Character-shingle Jaccard similarity between two raw texts. */
export function textSimilarity(a: string, b: string, opts: ShingleOptions = {}): number {
  const o = { ...DEFAULT_SHINGLE, ...opts };
  const shinglesOf = (t: string): Set<string> => {
    const n = t.toLowerCase().replace(/\s+/g, ' ').trim();
    const out = new Set<string>();
    for (let i = 0; i + o.shingleSize <= n.length; i++) out.add(n.slice(i, i + o.shingleSize));
    if (out.size === 0 && n.length > 0) out.add(n);
    return out;
  };
  const sa = shinglesOf(a);
  const sb = shinglesOf(b);
  if (sa.size === 0 && sb.size === 0) return 1;
  let inter = 0;
  for (const s of sa) if (sb.has(s)) inter++;
  return inter / (sa.size + sb.size - inter);
}

/** Structural similarity of two episode trajectories (tool-name sequence overlap). */
export function trajectorySimilarity(a: EpisodeRecord, b: EpisodeRecord): number {
  const toolsOf = (e: EpisodeRecord): string[] =>
    e.steps.filter((s) => s.kind === 'tool_call' && s.toolName).map((s) => s.toolName!);
  const ta = toolsOf(a);
  const tb = toolsOf(b);
  if (ta.length === 0 && tb.length === 0) return 0;
  if (ta.length === 0 || tb.length === 0) return 0;
  // Longest-common-subsequence ratio over tool names (order-sensitive).
  const dp: number[][] = Array.from({ length: ta.length + 1 }, () => new Array<number>(tb.length + 1).fill(0));
  for (let i = 1; i <= ta.length; i++) {
    for (let j = 1; j <= tb.length; j++) {
      dp[i][j] = ta[i - 1] === tb[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  const lcs = dp[ta.length][tb.length];
  return clamp(lcs / Math.max(ta.length, tb.length), 0, 1);
}

export interface EpisodePairSimilarity {
  aId: string;
  bId: string;
  /** Combined similarity: 0.6·task-input text + 0.4·trajectory structure. */
  combined: number;
  textSimilarity: number;
  trajectorySimilarity: number;
}

/** Compare two episodes end to end. */
export function compareEpisodes(a: EpisodeRecord, b: EpisodeRecord, opts: ShingleOptions = {}): EpisodePairSimilarity {
  const text = textSimilarity(a.taskInput, b.taskInput, opts);
  const traj = trajectorySimilarity(a, b);
  return {
    aId: a.id,
    bId: b.id,
    combined: clamp(0.6 * text + 0.4 * traj, 0, 1),
    textSimilarity: text,
    trajectorySimilarity: traj,
  };
}

/**
 * Near-duplicate clusterer over episode inputs. Greedy single-pass: each
 * episode joins the first cluster whose representative exceeds the threshold,
 * else forms a new cluster (representative = first member, kept for O(n·c)).
 */
export interface EpisodeCluster {
  representativeId: string;
  memberIds: string[];
  /** Mean internal similarity of members against the representative. */
  cohesion: number;
}

export function clusterEpisodes(
  episodes: EpisodeRecord[],
  threshold = 0.82,
  opts: ShingleOptions = {},
): EpisodeCluster[] {
  const sigs = episodes.map((e) => ({ e, sig: minhashSignature(e.taskInput, opts) }));
  const clusters: EpisodeCluster[] = [];
  for (const { e, sig } of sigs) {
    let placed = false;
    for (const c of clusters) {
      const rep = sigs.find((s) => s.e.id === c.representativeId)!;
      const sim = signatureSimilarity(sig, rep.sig);
      if (sim >= threshold) {
        c.memberIds.push(e.id);
        const n = c.memberIds.length;
        c.cohesion = (c.cohesion * (n - 1) + sim) / n;
        placed = true;
        break;
      }
    }
    if (!placed) {
      clusters.push({ representativeId: e.id, memberIds: [e.id], cohesion: 1 });
    }
  }
  return clusters.sort((a, b) => b.memberIds.length - a.memberIds.length);
}

/**
 * Diversity guard for few-shot pickers: greedily keep episodes whose task
 * input is < threshold similar to every already-picked episode.
 */
export function diverseSubset(episodes: EpisodeRecord[], k: number, threshold = 0.7): EpisodeRecord[] {
  const kept: EpisodeRecord[] = [];
  const keptSigs: number[][] = [];
  for (const e of episodes) {
    if (kept.length >= k) break;
    const sig = minhashSignature(e.taskInput);
    const tooSimilar = keptSigs.some((s) => signatureSimilarity(sig, s) >= threshold);
    if (!tooSimilar) {
      kept.push(e);
      keptSigs.push(sig);
    }
  }
  return kept;
}
