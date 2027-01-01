/**
 * Telemetry Collector: Suggestion Acceptance
 *
 * Collector "suggestion-acceptance" — accept rate by playbook for the proactive subsystem.
 *
 */

import { clamp, round } from '../../../shared-contracts/src/types.js';

/** Collector configuration. */
export const suggestionAcceptanceConfig = {
  key: 'suggestion-acceptance',
  title: "Suggestion Acceptance",
  metric: "accept rate by playbook",
  subsystem: 'proactive',
  /** How many samples the collector retains. */
  windowSize: 264,
  /** Whether higher values are better (affects delta reporting). */
  higherIsBetter: false,
} as const;

/** One collected sample. */
export interface SuggestionAcceptanceSample {
  readonly at: number;
  readonly value: number;
  readonly label?: string;
}

/** Aggregated statistics over the window. */
export interface SuggestionAcceptanceStats {
  readonly count: number;
  readonly mean: number;
  readonly min: number;
  readonly max: number;
  readonly p50: number;
  readonly p95: number;
  readonly trend: number;
}

/**
 * SuggestionAcceptanceCollector — accept rate by playbook
 *
 * Collectors are passive: subsystems push samples; dashboards pull stats.
 * Nothing here ever blocks the measured path.
 */
export class SuggestionAcceptanceCollector {
  readonly config = suggestionAcceptanceConfig;
  private readonly samples: SuggestionAcceptanceSample[] = [];

  /** Push one sample. */
  push(value: number, label?: string, at = Date.now()): void {
    this.samples.push({ at, value, label });
    if (this.samples.length > this.config.windowSize) {
      this.samples.shift();
    }
  }

  /** Current statistics over the window. */
  stats(): SuggestionAcceptanceStats {
    const values = this.samples.map((s) => s.value);
    if (values.length === 0) {
      return { count: 0, mean: 0, min: 0, max: 0, p50: 0, p95: 0, trend: 0 };
    }
    const sorted = [...values].sort((a, b) => a - b);
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const half = Math.floor(sorted.length / 2);
    const p50 = sorted.length % 2 === 0 ? (sorted[half - 1] + sorted[half]) / 2 : sorted[half];
    const p95Index = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
    const first = values.slice(0, Math.max(1, Math.floor(values.length / 2)));
    const second = values.slice(Math.floor(values.length / 2));
    const firstMean = first.reduce((a, b) => a + b, 0) / Math.max(1, first.length);
    const secondMean = second.reduce((a, b) => a + b, 0) / Math.max(1, second.length);
    return {
      count: values.length,
      mean: round(mean, 3),
      min: round(sorted[0], 3),
      max: round(sorted[sorted.length - 1], 3),
      p50: round(p50, 3),
      p95: round(sorted[p95Index], 3),
      trend: round(secondMean - firstMean, 3),
    };
  }

  /** Samples within a recent duration. */
  recent(durationMs: number): readonly SuggestionAcceptanceSample[] {
    const cutoff = Date.now() - durationMs;
    return this.samples.filter((s) => s.at >= cutoff);
  }

  /** Health verdict: is the metric in a good place? */
  health(): 'good' | 'watch' | 'bad' {
    const stats = this.stats();
    if (stats.count < 5) return 'watch';
    const direction = this.config.higherIsBetter ? 1 : -1;
    if (direction * stats.trend >= 0) return 'good';
    const magnitude = Math.abs(stats.trend) / Math.max(0.0001, Math.abs(stats.mean));
    return magnitude > 0.25 ? 'bad' : 'watch';
  }

  /** Reset the window. */
  reset(): void {
    this.samples.length = 0;
  }

  /** Sample count. */
  get size(): number {
    return this.samples.length;
  }

  /** Normalize a value against the window (0..1). */
  normalized(value: number): number {
    const stats = this.stats();
    if (stats.max === stats.min) return 0.5;
    return round(clamp((value - stats.min) / (stats.max - stats.min), 0, 1), 3);
  }
}
