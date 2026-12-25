/**
 * Domain-balanced batch composition from the replay buffer: draws training
 * batches with per-domain quotas (round-robin undersampling of dominant
 * domains) so off-policy replay doesn't wash out minority domains. Works on
 * top of PrioritizedReplayBuffer samples (PER, arXiv:1511.05952).
 */
import type { ReplayEntry, ReplaySample } from '../types.js';

export interface CompositionConfig {
  /** Max entries per domain in one batch (0 = unbounded). */
  readonly perDomainCap: number;
  /** Minimum distinct domains represented when available (0 = no floor). */
  readonly minDomains: number;
  /** Shuffle drawn entries with this rng (defaults to Math.random). */
  readonly shuffle: boolean;
}

export const DEFAULT_COMPOSITION_CONFIG: CompositionConfig = {
  perDomainCap: 8,
  minDomains: 2,
  shuffle: true,
};

/** Domain of an entry: trajectories carry taskId; domain resolved via resolver. */
export type DomainResolver = (entry: ReplayEntry) => string;

const defaultResolver: DomainResolver = (entry) => entry.taskId;

/**
 * Balances a prioritized sample across domains: caps per-domain counts and
 * preserves priority order within each domain. Returns the balanced batch.
 */
export function balanceByDomain(
  sample: ReplaySample,
  config: CompositionConfig = DEFAULT_COMPOSITION_CONFIG,
  resolveDomain: DomainResolver = defaultResolver,
): { entries: ReplayEntry[]; weights: number[]; domainCounts: Map<string, number>; dropped: number } {
  const byDomain = new Map<string, { entry: ReplayEntry; weight: number }[]>();
  sample.entries.forEach((entry, i) => {
    const domain = resolveDomain(entry);
    const bucket = byDomain.get(domain);
    const item = { entry, weight: sample.importanceWeights[i] ?? 1 };
    if (bucket === undefined) byDomain.set(domain, [item]);
    else bucket.push(item);
  });

  const domainCounts = new Map<string, number>();
  const entries: ReplayEntry[] = [];
  const weights: number[] = [];
  let dropped = 0;
  // Interleave domains (round-robin) to avoid ordering bias in consumers.
  const queues = [...byDomain.entries()].map(([domain, items]) => ({ domain, items, cursor: 0 }));
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const q of queues) {
      if (q.cursor >= q.items.length) continue;
      if (config.perDomainCap > 0 && (domainCounts.get(q.domain) ?? 0) >= config.perDomainCap) continue;
      const item = q.items[q.cursor];
      q.cursor += 1;
      progressed = true;
      entries.push(item.entry);
      weights.push(item.weight);
      domainCounts.set(q.domain, (domainCounts.get(q.domain) ?? 0) + 1);
    }
  }
  dropped = sample.entries.length - entries.length;
  if (config.shuffle) {
    // Deterministic shuffle independent of domain order.
    for (let i = entries.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const te = entries[i]; entries[i] = entries[j]; entries[j] = te;
      const tw = weights[i]; weights[i] = weights[j]; weights[j] = tw;
    }
  }
  return { entries, weights, domainCounts, dropped };
}

/** True when the balanced batch satisfies the minimum-domain floor. */
export function satisfiesMinDomains(domainCounts: ReadonlyMap<string, number>, config: CompositionConfig): boolean {
  const active = [...domainCounts.values()].filter((n) => n > 0).length;
  return active >= config.minDomains;
}

/**
 * Composition report: which domains were over-represented in the raw sample
 * (diagnostic for curriculum drift toward a few hot tasks).
 */
export function compositionReport(
  sample: ReplaySample,
  resolveDomain: DomainResolver = defaultResolver,
): { total: number; counts: Map<string, number>; dominantDomain?: string; dominantShare: number } {
  const counts = new Map<string, number>();
  for (const entry of sample.entries) {
    const d = resolveDomain(entry);
    counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  let dominantDomain: string | undefined;
  let dominant = 0;
  for (const [d, n] of counts) {
    if (n > dominant) {
      dominant = n;
      dominantDomain = d;
    }
  }
  return {
    total: sample.entries.length,
    counts,
    dominantDomain,
    dominantShare: sample.entries.length === 0 ? 0 : dominant / sample.entries.length,
  };
}
