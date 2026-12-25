// Novelty search over workflow genomes (MASS diversity preservation): instead
// of pure fitness selection, maintain an archive of behavior signatures and
// reward genomes that explore unexplored structural regions.

import type { WorkflowGenome } from '../types.js';
import { genomeSignature } from './genome.js';

export interface NoveltyRecord {
  readonly signature: string;
  readonly genomeId: string;
  readonly generation: number;
}

export interface NoveltyScore {
  readonly genomeId: string;
  readonly novelty: number; // mean distance to k nearest neighbors 0..1
  readonly k: number;
}

/**
 * Hamming distance between structural signatures (topology + role set + edge
 * set + template set + generation). Signatures are canonical strings; distance
 * is the Jaccard distance over their tagged tokens.
 */
export function signatureDistance(a: string, b: string): number {
  if (a === b) return 0;
  const sa = signatureTokens(a);
  const sb = signatureTokens(b);
  if (sa.size === 0 && sb.size === 0) return 0;
  let shared = 0;
  for (const t of sa) if (sb.has(t)) shared++;
  const union = sa.size + sb.size - shared;
  return union === 0 ? 0 : (sa.size + sb.size - 2 * shared) / union;
}

/**
 * Tagged tokens of one signature. `genomeSignature` is
 * `topology|roles|edges|templates|generation`, so every field participates:
 * parsing only the first two segments would make edge/template-only changes
 * look identical.
 */
function signatureTokens(s: string): Set<string> {
  const [topology = '', roles = '', edges = '', templates = '', generation = ''] = s.split('|');
  const out = new Set<string>();
  if (topology) out.add(`t:${topology}`);
  for (const r of roles.split(',')) if (r) out.add(`r:${r}`);
  for (const e of edges.split(',')) if (e) out.add(`e:${e}`);
  for (const m of templates.split(',')) if (m) out.add(`m:${m}`);
  if (generation) out.add(`g:${generation}`);
  return out;
}

export class NoveltyArchive {
  private readonly records: NoveltyRecord[] = [];
  private readonly capacity: number;
  private readonly seen = new Set<string>();

  constructor(capacity = 512) {
    this.capacity = capacity;
  }

  /** Record a genome; returns true if it was structurally novel (first sighting). */
  add(genome: WorkflowGenome, generation: number): boolean {
    const sig = genomeSignature(genome);
    if (this.seen.has(sig)) return false;
    this.seen.add(sig);
    this.records.push({ signature: sig, genomeId: genome.id, generation });
    if (this.records.length > this.capacity) this.records.shift();
    return true;
  }

  has(genome: WorkflowGenome): boolean {
    return this.seen.has(genomeSignature(genome));
  }

  size(): number {
    return this.records.length;
  }

  /** Mean distance of a genome's signature to its k nearest archived neighbors. */
  novelty(genome: WorkflowGenome, k = 5): NoveltyScore {
    const sig = genomeSignature(genome);
    const distances = this.records
      .filter((r) => r.signature !== sig)
      .map((r) => signatureDistance(sig, r.signature))
      .sort((a, b) => a - b)
      .slice(0, k);
    if (distances.length === 0) return { genomeId: genome.id, novelty: 1, k };
    return { genomeId: genome.id, novelty: distances.reduce((s, d) => s + d, 0) / distances.length, k: distances.length };
  }

  /**
   * Fitness blend: `alpha * fitness + (1 - alpha) * novelty * noveltyScale`.
   * alpha = 1 reduces to pure fitness; 0.7 is the MASS-recommended default.
   */
  blendFitness(fitness: number, novelty: number, alpha = 0.7, noveltyScale = 1.0): number {
    return alpha * fitness + (1 - alpha) * novelty * noveltyScale;
  }

  /** Distinct structural regions explored so far (for diagnostics). */
  distinctSignatures(): number {
    return this.seen.size;
  }
}
