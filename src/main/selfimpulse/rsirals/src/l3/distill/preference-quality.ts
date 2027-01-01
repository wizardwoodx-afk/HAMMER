// Preference-quality filter for DPO exports (EDGE §5): reject pairs whose
// preference signal is weak, length-biased, or duplicated; keeps the highest
// information pairs within a token budget.

import type { DpoPair } from '../types.js';
import { estimateTokens } from '../base.js';

export interface PreferenceQualityOptions {
  readonly minMargin?: number; // hard floor on quality gap
  readonly marginPercentile?: number; // also drop bottom P% margins (default 10)
  readonly lengthBiasRatio?: number; // chosen/rejected length ratio cap (default 4)
  readonly maxPairs?: number;
  readonly tokenBudget?: number;
}

export interface PreferenceFilterResult {
  readonly kept: readonly DpoPair[];
  readonly dropped: readonly { pair: DpoPair; reason: string }[];
  readonly stats: {
    readonly input: number;
    readonly kept: number;
    readonly meanMargin: number;
    readonly medianMargin: number;
  };
}

export function filterPreferenceQuality(
  pairs: readonly DpoPair[],
  options: PreferenceQualityOptions = {},
): PreferenceFilterResult {
  const minMargin = options.minMargin ?? 0.1;
  const pct = options.marginPercentile ?? 10;
  const lengthBias = options.lengthBiasRatio ?? 4;

  const dropped: Array<{ pair: DpoPair; reason: string }> = [];
  const candidates: DpoPair[] = [];

  for (const p of pairs) {
    if (p.chosen.trim() === p.rejected.trim()) {
      dropped.push({ pair: p, reason: 'identical-completions' });
      continue;
    }
    if (p.margin < minMargin) {
      dropped.push({ pair: p, reason: `margin-below-floor:${p.margin.toFixed(3)}` });
      continue;
    }
    const cLen = Math.max(1, p.chosen.length);
    const rLen = Math.max(1, p.rejected.length);
    if (cLen / rLen > lengthBias) {
      dropped.push({ pair: p, reason: 'length-bias' });
      continue;
    }
    candidates.push(p);
  }

  // percentile floor on margin
  if (candidates.length > 1 && pct > 0) {
    const sorted = [...candidates].map((p) => p.margin).sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.floor((pct / 100) * sorted.length));
    const floor = sorted[idx]!;
    for (const p of [...candidates]) {
      if (p.margin <= floor && p.margin < sorted.at(-1)!) {
        candidates.splice(candidates.indexOf(p), 1);
        dropped.push({ pair: p, reason: `bottom-${pct}pct-margin` });
      }
    }
  }

  // rank by margin, then cap count / token budget
  const ranked = [...candidates].sort((a, b) => b.margin - a.margin);
  const kept: DpoPair[] = [];
  let tokens = 0;
  for (const p of ranked) {
    if (options.maxPairs !== undefined && kept.length >= options.maxPairs) {
      dropped.push({ pair: p, reason: 'over-count-cap' });
      continue;
    }
    const cost = estimateTokens(p.prompt) + estimateTokens(p.chosen) + estimateTokens(p.rejected);
    if (options.tokenBudget !== undefined && tokens + cost > options.tokenBudget) {
      dropped.push({ pair: p, reason: 'over-token-budget' });
      continue;
    }
    kept.push(p);
    tokens += cost;
  }

  const margins = kept.map((p) => p.margin).sort((a, b) => a - b);
  return {
    kept,
    dropped,
    stats: {
      input: pairs.length,
      kept: kept.length,
      meanMargin: margins.length === 0 ? 0 : margins.reduce((s, m) => s + m, 0) / margins.length,
      medianMargin: margins.length === 0 ? 0 : margins[Math.floor(margins.length / 2)]!,
    },
  };
}

/** Prompt-level dedupe keeping the highest-margin pair per prompt. */
export function dedupeByPrompt(pairs: readonly DpoPair[]): DpoPair[] {
  const byPrompt = new Map<string, DpoPair>();
  for (const p of pairs) {
    const existing = byPrompt.get(p.prompt);
    if (!existing || p.margin > existing.margin) byPrompt.set(p.prompt, p);
  }
  return [...byPrompt.values()];
}
