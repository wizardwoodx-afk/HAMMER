import type { SignalSpec } from '../types';

/** Abbreviation Signal: Abbreviations per message — compression style. */
export const abbreviationUseSpec: SignalSpec = {
  id: 'abbreviation-use',
  name: "Abbreviation Signal",
  description: "Abbreviations per message — compression style.",
  featureKey: 'style.brevity',
  minSamples: 10,
};

/** Marker set for this signal. */
export const ABBREVIATIONUSE_MARKERS: readonly string[] = [
  "etc.",
  "e.g.",
  "i.e.",
  "approx.",
  "w/",
  "b/c",
  "tbh",
  "fyi",
  "imo",
];

/** Raw feature value from texts (rate mode). */
export function abbreviationUseRaw(texts: readonly string[]): number {
  let hits = 0;
  for (const text of texts) {
    const lower = text.toLowerCase();
    for (const marker of ABBREVIATIONUSE_MARKERS) {
      let from = 0;
      for (;;) {
        const at = lower.indexOf(marker, from);
        if (at < 0) break;
        hits++;
        from = at + marker.length;
      }
    }
  }
  return texts.length === 0 ? 0 : hits / texts.length;
}

/** Normalized 0..1 feature value, rate semantics. */
export function abbreviationUseNormalize(raw: number): number {
  // avg words per sentence 30+ maps to brevity 0; 6 or fewer maps to 1.
  const clamped = Math.max(6, Math.min(30, raw));
  const brevity = 1 - (clamped - 6) / 24;
  return Math.max(0, Math.min(1, brevity));
}

/** Confidence from sample count: 0 before minSamples, saturating after 3x. */
export function abbreviationUseConfidence(samples: number): number {
  if (samples <= 0) return 0;
  if (samples < 10) return (samples / 10) * 0.4;
  return Math.min(1, 0.4 + 0.6 * (samples / (3 * 10)));
}

/** Detailed extraction: raw, normalized, samples, confidence in one call. */
export interface AbbreviationUseDetail {
  raw: number;
  value: number;
  samples: number;
  confidence: number;
}
export function abbreviationUseExtract(texts: readonly string[]): AbbreviationUseDetail {
  const raw = abbreviationUseRaw(texts);
  const value = abbreviationUseNormalize(raw);
  const samples = texts.length;
  return { raw, value, samples, confidence: abbreviationUseConfidence(samples) };
}

/** Baseline band this signal considers normal, for drift alarms. */
export function abbreviationUseBand(value: number): { lo: number; hi: number } {
  const width = 0.18;
  return { lo: Math.max(0, value - width), hi: Math.min(1, value + width) };
}

/** Drift check: is the latest value outside the historical band? */
export function abbreviationUseDrifted(historical: number, latest: number): boolean {
  const band = abbreviationUseBand(historical);
  return latest < band.lo || latest > band.hi;
}

/** Per-channel extraction over tagged samples. */
export function abbreviationUsePerChannel(samples: readonly { channel: string; text: string }[]): Readonly<Record<string, { value: number; samples: number; confidence: number }>> {
  const byChannel = new Map<string, string[]>();
  for (const sample of samples) {
    const list = byChannel.get(sample.channel) ?? [];
    list.push(sample.text);
    byChannel.set(sample.channel, list);
  }
  const out: Record<string, { value: number; samples: number; confidence: number }> = {};
  for (const [channel, texts] of byChannel) {
    const detail = abbreviationUseExtract(texts);
    out[channel] = { value: detail.value, samples: detail.samples, confidence: detail.confidence };
  }
  return out;
}

/** Distribution of raw values across individual messages (quartiles). */
export function abbreviationUseDistribution(texts: readonly string[]): { q1: number; median: number; q3: number; spread: number } {
  const values = texts.map((t) => abbreviationUseRaw([t])).sort((a, b) => a - b);
  if (values.length === 0) return { q1: 0, median: 0, q3: 0, spread: 0 };
  const at = (p: number) => values[Math.min(values.length - 1, Math.floor(values.length * p))]!;
  const q1 = at(0.25); const median = at(0.5); const q3 = at(0.75);
  return { q1, median, q3, spread: q3 - q1 };
}

/** Blend two estimates with a bounded weight. */
export function abbreviationUseBlend(a: number, b: number, weight: number): number {
  const bounded = Math.max(0, Math.min(1, weight));
  return a * (1 - bounded) + b * bounded;
}

/** Prose explanation of one extraction, for transparency surfaces. */
export function abbreviationUseExplain(detail: { raw: number; value: number; samples: number; confidence: number }): string {
  return `${abbreviationUseSpec.name}: raw ${detail.raw.toFixed(3)} -> ${detail.value.toFixed(3)} from ${detail.samples} samples (confidence ${(detail.confidence * 100).toFixed(0)}%).`;
}

/** Trend slope across successive extractions. */
export function abbreviationUseTrajectory(values: readonly number[]): { slope: number; direction: 'rising' | 'falling' | 'steady' } {
  if (values.length < 2) return { slope: 0, direction: 'steady' };
  const n = values.length;
  const meanX = (n - 1) / 2;
  const meanY = values.reduce((s, v) => s + v, 0) / n;
  let num = 0; let den = 0;
  for (let i = 0; i < n; i++) { num += (i - meanX) * (values[i]! - meanY); den += (i - meanX) * (i - meanX); }
  const slope = den === 0 ? 0 : num / den;
  return { slope, direction: Math.abs(slope) < 0.01 ? 'steady' : slope > 0 ? 'rising' : 'falling' };
}

/** Sliding-window stats across a long text stream. */
export function abbreviationUseWindowStats(texts: readonly string[], windowSize: number): readonly { index: number; value: number }[] {
  const out: { index: number; value: number }[] = [];
  for (let i = 0; i + windowSize <= texts.length; i += windowSize) {
    out.push({ index: i, value: abbreviationUseNormalize(abbreviationUseRaw(texts.slice(i, i + windowSize))) });
  }
  return out;
}

/** Per-sample audit: flags outlier samples against the aggregate. */
export function abbreviationUseSampleAudit(texts: readonly string[]): readonly { index: number; raw: number; outlier: boolean }[] {
  const aggregate = abbreviationUseRaw(texts);
  return texts.map((t, index) => {
    const raw = abbreviationUseRaw([t]);
    return { index, raw, outlier: Math.abs(raw - aggregate) > 0.5 };
  });
}

/** One-line summary of this signal over a text sample. */
export function abbreviationUseSummaryLine(texts: readonly string[]): string {
  const detail = abbreviationUseExtract(texts);
  const dist = abbreviationUseDistribution(texts);
  return `${abbreviationUseSpec.name}: value ${detail.value.toFixed(2)} (median raw ${dist.median.toFixed(3)}, spread ${dist.spread.toFixed(3)}), confidence ${(detail.confidence * 100).toFixed(0)}%.`;
}

/** Outlier samples whose raw value sits far from the aggregate. */
export function abbreviationUseFlagOutliers(texts: readonly string[], threshold: number): readonly { index: number; raw: number }[] {
  const aggregate = abbreviationUseRaw(texts);
  const floor = Math.max(0.05, threshold);
  return texts
    .map((t, index) => ({ index, raw: abbreviationUseRaw([t]) }))
    .filter((s) => Math.abs(s.raw - aggregate) >= floor);
}

/** The channel with the highest extracted value, for cross-channel drift checks. */
export function abbreviationUseDominantChannel(samples: readonly { channel: string; text: string }[]): { channel: string | null; value: number; spread: number } {
  const per = abbreviationUsePerChannel(samples);
  const entries = Object.entries(per);
  if (entries.length === 0) return { channel: null, value: 0, spread: 0 };
  const values = entries.map(([, d]) => d.value);
  const best = entries.reduce((a, b) => (b[1].value > a[1].value ? b : a));
  return { channel: best[0], value: best[1].value, spread: Math.max(...values) - Math.min(...values) };
}

/** Calibrate a raw observation against this signal's band: low, inside, or high. */
export function abbreviationUseCalibrate(observed: number, baseline: number): 'low' | 'inside' | 'high' {
  const band = abbreviationUseBand(baseline);
  if (observed < band.lo) return 'low';
  if (observed > band.hi) return 'high';
  return 'inside';
}

/** The samples with the highest raw values, capped for review surfaces. */
export function abbreviationUseTopSamples(texts: readonly string[], limit: number): readonly { index: number; raw: number }[] {
  return texts
    .map((t, index) => ({ index, raw: abbreviationUseRaw([t]) }))
    .sort((a, b) => b.raw - a.raw)
    .slice(0, Math.max(0, limit));
}

/** Preview card for one text sample: value, confidence, and band position. */
export function abbreviationUsePreview(texts: readonly string[]): { value: number; raw: number; confidence: number; band: { lo: number; hi: number } } {
  const detail = abbreviationUseExtract(texts);
  return { value: detail.value, raw: detail.raw, confidence: detail.confidence, band: abbreviationUseBand(detail.value) };
}

/** Contrast this signal's value against another estimate, named in prose. */
export function abbreviationUseContrast(value: number, otherLabel: string, otherValue: number): { delta: number; verdict: string } {
  const delta = value - otherValue;
  const verdict = Math.abs(delta) < 0.05
    ? `${abbreviationUseSpec.name} and ${otherLabel} read the same (${value.toFixed(2)})`
    : `${abbreviationUseSpec.name} reads ${delta > 0 ? 'higher' : 'lower'} than ${otherLabel} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}

/** Health check: sample volume and marker evidence for this extractor. */
export function abbreviationUseHealthCheck(texts: readonly string[]): { verdict: 'thin' | 'usable' | 'solid'; issues: readonly string[] } {
  const issues: string[] = [];
  if (texts.length < 10) issues.push(`only ${texts.length} samples; the floor is 10`);
  const raw = abbreviationUseRaw(texts);
  if (raw === 0) issues.push('no marker hits at all: extraction would read as a flat zero');
  const verdict = issues.length >= 2 ? 'thin' : issues.length === 1 ? 'usable' : 'solid';
  return { verdict, issues };
}

/** Rolling comparison: latest batch of texts against the average of prior batches. */
export function abbreviationUseWindowCompare(batches: readonly (readonly string[])[]): { latest: number; baseline: number; moved: 'up' | 'down' | 'flat' } {
  if (batches.length === 0) return { latest: 0, baseline: 0, moved: 'flat' };
  const latest = abbreviationUseNormalize(abbreviationUseRaw(batches[batches.length - 1]!));
  const prior = batches.slice(0, -1);
  const baseline = prior.length === 0 ? latest : prior.reduce((s, b) => s + abbreviationUseNormalize(abbreviationUseRaw(b)), 0) / prior.length;
  const delta = latest - baseline;
  const moved = Math.abs(delta) < 0.05 ? 'flat' : delta > 0 ? 'up' : 'down';
  return { latest, baseline, moved };
}

/** Usage note. */
export const abbreviationUseNote: string = "Abbreviation users get compressed drafts; expansion users get spelled-out ones.";

/** Feature key this extractor feeds, re-exported for registry typing. */
export const abbreviationUseFeatureKey = 'style.brevity';
