// Retention math and decay classification for memory nodes.
//
// Retention follows an exponential curve over a stability half-life. The pure
// helpers here need only the node, the clock and the module configuration.

import {
  clamp01,
  type CognitionConfig,
  type CognitionNode,
  type CognitionNodeStatus,
  type Millis,
} from './types';

/** Ebbinghaus retention: e^(-elapsed / stability), clamped to [0, 1]. */
export function retention(now: Millis, lastAt: Millis, stabilityMs: number): number {
  const elapsed = Math.max(0, now - lastAt);
  return clamp01(Math.exp(-elapsed / Math.max(1, stabilityMs)));
}

/** Inverse retention: elapsed time at which retention reaches a value. */
export function elapsedForRetention(retentionValue: number, stabilityMs: number): number {
  if (!Number.isFinite(retentionValue) || retentionValue <= 0) return Number.POSITIVE_INFINITY;
  if (retentionValue >= 1) return 0;
  return -Math.log(retentionValue) * Math.max(1, stabilityMs);
}

/**
 * Spaced-reinforcement stability update. Longer survived intervals and more
 * repetitions never decrease the result.
 */
export function stabilityAfterReinforcement(
  stabilityMs: number,
  intervalMs: number,
  repetitions: number,
  gain: number,
  maxRatio: number,
  repBonus: number,
): number {
  const stability = Math.max(1, stabilityMs);
  const ratio = Math.max(0, Math.min(maxRatio, intervalMs / stability));
  const reps = Math.max(0, repetitions);
  const factor = 1 + gain * ratio * (1 + repBonus * Math.min(reps, 20));
  return Math.max(stability, Math.round(stability * factor));
}

/** Delay until the next review at a target retention. */
export function reviewDelayMs(stabilityMs: number, targetRetention: number): Millis {
  const stability = Math.max(1, stabilityMs);
  const target = clamp01(targetRetention);
  if (target <= 0 || target >= 1) return stability;
  return Math.round(stability * Math.log(1 / target));
}

/** Verdict reached by a decay pass for one node. */
export type DecayVerdict = 'keep' | 'weaken' | 'archive' | 'forget';

/**
 * Classify one node. Pinned nodes never pass weaken. Archived nodes are
 * checked only against the archive age rule.
 */
export function classifyNode(node: CognitionNode, now: Millis, config: CognitionConfig): DecayVerdict {
  const pinned = node.meta['pinned'] === true;
  if (node.status === 'archived') {
    return now - node.updatedAt >= config.decay.forgetArchiveAgeMs ? 'forget' : 'keep';
  }
  if (node.status !== 'active' && node.status !== 'weakened') return 'keep';
  const r = retention(now, node.retentionAt, node.stabilityMs);
  if (r < config.decay.forgetRetention && !pinned) return 'forget';
  if (r < config.decay.archiveRetention && !pinned) return 'archive';
  if (r < config.decay.weakenRetention) return 'weaken';
  return 'keep';
}

/** Next status for a verdict; null means no transition. */
export function statusForVerdict(
  verdict: DecayVerdict,
  status: CognitionNodeStatus,
): CognitionNodeStatus | null {
  switch (verdict) {
    case 'forget':
      return 'forgotten';
    case 'archive':
      return 'archived';
    case 'weaken':
      return status === 'weakened' ? status : 'weakened';
    case 'keep':
      return null;
  }
}
