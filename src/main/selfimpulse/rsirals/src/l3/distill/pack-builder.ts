// Pack builder: group SFT examples into token-budgeted training packs
// (sequences) so trainers receive near-uniform batches; greedy first-fit
// with overflow splitting and per-pack checksums.

import type { SftExample } from '../types.js';
import { estimateTokens } from '../base.js';
import { sha256Hex } from '../util.js';

export interface Pack {
  readonly id: string;
  readonly examples: readonly SftExample[];
  readonly tokens: number;
  readonly fillRatio: number; // tokens / capacity
  readonly sha256: string;
}

export interface PackOptions {
  readonly packTokenCapacity: number; // max tokens per pack
  readonly systemPrefix?: string; // token overhead charged once per pack
  readonly separatorTokens?: number; // overhead per example boundary
}

/**
 * Estimate the training token cost of one example (prompt + completion +
 * chat scaffolding overhead).
 */
export function exampleCost(example: SftExample, systemPrefix?: string): number {
  const scaffold = 12; // role markers etc.
  return (
    estimateTokens(example.prompt) +
    estimateTokens(example.completion) +
    (example.system ? estimateTokens(example.system) : 0) +
    (systemPrefix ? estimateTokens(systemPrefix) : 0) +
    scaffold
  );
}

/**
 * Greedy first-fit-decreasing packing: sort by cost descending, place each
 * example in the first pack with room, open new packs as needed. Examples
 * larger than capacity go into dedicated oversized packs.
 */
export function buildPacks(examples: readonly SftExample[], options: PackOptions): readonly Pack[] {
  const capacity = options.packTokenCapacity;
  if (capacity <= 0) throw new Error('packTokenCapacity must be positive');

  const items = examples
    .map((e) => ({ example: e, cost: exampleCost(e, options.systemPrefix) }))
    .sort((a, b) => b.cost - a.cost);

  const packs: Pack[] = [];
  const open: Array<{ examples: SftExample[]; tokens: number }> = [];

  for (const item of items) {
    const boundary = options.separatorTokens ?? 2;
    const target =
      open.find((p) => p.tokens + item.cost + boundary <= capacity && p.examples.length < 256) ??
      (() => {
        const p = { examples: [], tokens: 0 };
        open.push(p);
        return p;
      })();
    target.examples.push(item.example);
    target.tokens += item.cost + (target.examples.length > 1 ? boundary : 0);
  }

  open.forEach((p, i) => {
    const serialized = JSON.stringify(p.examples);
    packs.push({
      id: `pack_${i.toString().padStart(4, '0')}`,
      examples: p.examples,
      tokens: p.tokens,
      fillRatio: p.tokens / capacity,
      sha256: sha256Hex(serialized),
    });
  });
  return packs;
}

/** Packing report: utilization diagnostics for the job runner. */
export function packReport(packs: readonly Pack[], capacity: number): {
  readonly packs: number;
  readonly meanFill: number;
  readonly minFill: number;
  readonly oversized: number;
} {
  const fills = packs.map((p) => p.fillRatio);
  return {
    packs: packs.length,
    meanFill: fills.length === 0 ? 0 : fills.reduce((s, f) => s + f, 0) / fills.length,
    minFill: fills.length === 0 ? 0 : Math.min(...fills),
    oversized: packs.filter((p) => p.tokens > capacity).length,
  };
}

/** Split an oversized pack into capacity-bounded chunks (rare fallback). */
export function splitOversized(pack: Pack, capacity: number): readonly Pack[] {
  if (pack.tokens <= capacity) return [pack];
  const chunks: SftExample[][] = [];
  const chunkTokens: number[] = [];
  let current: SftExample[] = [];
  let tokens = 0;
  for (const e of pack.examples) {
    const cost = exampleCost(e);
    if (tokens + cost > capacity && current.length > 0) {
      chunks.push(current);
      chunkTokens.push(tokens);
      current = [];
      tokens = 0;
    }
    current.push(e);
    tokens += cost;
  }
  if (current.length > 0) {
    chunks.push(current);
    chunkTokens.push(tokens);
  }
  return chunks.map((examples, i) => {
    // Per-chunk token count: a single loop variable read after the loop would
    // stamp every chunk with the LAST chunk's size.
    const chunkTokenCount = chunkTokens[i]!;
    return {
      id: `${pack.id}_c${i}`,
      examples,
      tokens: chunkTokenCount,
      fillRatio: Math.min(1, chunkTokenCount / capacity),
      sha256: sha256Hex(JSON.stringify(examples)),
    };
  });
}
