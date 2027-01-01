import type { SignalSpec } from '../types';

/** Sentence Starter Signal: Message-initial words — how the user enters a thread. */
export const sentenceStartersSpec: SignalSpec = {
  id: 'sentence-starters',
  name: "Sentence Starter Signal",
  description: "Message-initial words — how the user enters a thread.",
  featureKey: 'greeting.open',
  minSamples: 12,
};

/** Marker set for this signal. */
export const SENTENCESTARTERS_MARKERS: readonly string[] = [
  "so",
  "quick",
  "update:",
  "ok",
  "welp",
  "alright",
  "heads up",
  "question:",
  "thoughts?",
  "following up",
];

/** Raw feature value from texts (rate mode). */
export function sentenceStartersRaw(texts: readonly string[]): number {
  let hits = 0;
  for (const text of texts) {
    const lower = text.toLowerCase();
    for (const marker of SENTENCESTARTERS_MARKERS) {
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
export function sentenceStartersNormalize(raw: number): number {
  return Math.max(0, Math.min(1, raw));
}

/** Confidence from sample count: 0 before minSamples, saturating after 3x. */
export function sentenceStartersConfidence(samples: number): number {
  if (samples <= 0) return 0;
  if (samples < 12) return (samples / 12) * 0.4;
  return Math.min(1, 0.4 + 0.6 * (samples / (3 * 12)));
}

/** Detailed extraction: raw, normalized, samples, confidence in one call. */
export interface SentenceStartersDetail {
  raw: number;
  value: number;
  samples: number;
  confidence: number;
}
export function sentenceStartersExtract(texts: readonly string[]): SentenceStartersDetail {
  const raw = sentenceStartersRaw(texts);
  const value = sentenceStartersNormalize(raw);
  const samples = texts.length;
  return { raw, value, samples, confidence: sentenceStartersConfidence(samples) };
}

/** Baseline band this signal considers normal, for drift alarms. */
export function sentenceStartersBand(value: number): { lo: number; hi: number } {
  const width = 0.18;
  return { lo: Math.max(0, value - width), hi: Math.min(1, value + width) };
}

/** Drift check: is the latest value outside the historical band? */
export function sentenceStartersDrifted(historical: number, latest: number): boolean {
  const band = sentenceStartersBand(historical);
  return latest < band.lo || latest > band.hi;
}

/** Per-channel extraction over tagged samples. */
export function sentenceStartersPerChannel(samples: readonly { channel: string; text: string }[]): Readonly<Record<string, { value: number; samples: number; confidence: number }>> {
  const byChannel = new Map<string, string[]>();
  for (const sample of samples) {
    const list = byChannel.get(sample.channel) ?? [];
    list.push(sample.text);
    byChannel.set(sample.channel, list);
  }
  const out: Record<string, { value: number; samples: number; confidence: number }> = {};
  for (const [channel, texts] of byChannel) {
    const detail = sentenceStartersExtract(texts);
    out[channel] = { value: detail.value, samples: detail.samples, confidence: detail.confidence };
  }
  return out;
}

/** Distribution of raw values across individual messages (quartiles). */
export function sentenceStartersDistribution(texts: readonly string[]): { q1: number; median: number; q3: number; spread: number } {
  const values = texts.map((t) => sentenceStartersRaw([t])).sort((a, b) => a - b);
  if (values.length === 0) return { q1: 0, median: 0, q3: 0, spread: 0 };
  const at = (p: number) => values[Math.min(values.length - 1, Math.floor(values.length * p))]!;
  const q1 = at(0.25); const median = at(0.5); const q3 = at(0.75);
  return { q1, median, q3, spread: q3 - q1 };
}

/** Blend two estimates with a bounded weight. */
export function sentenceStartersBlend(a: number, b: number, weight: number): number {
  const bounded = Math.max(0, Math.min(1, weight));
  return a * (1 - bounded) + b * bounded;
}

/** Prose explanation of one extraction, for transparency surfaces. */
export function sentenceStartersExplain(detail: { raw: number; value: number; samples: number; confidence: number }): string {
  return `${sentenceStartersSpec.name}: raw ${detail.raw.toFixed(3)} -> ${detail.value.toFixed(3)} from ${detail.samples} samples (confidence ${(detail.confidence * 100).toFixed(0)}%).`;
}

/** Trend slope across successive extractions. */
export function sentenceStartersTrajectory(values: readonly number[]): { slope: number; direction: 'rising' | 'falling' | 'steady' } {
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
export function sentenceStartersWindowStats(texts: readonly string[], windowSize: number): readonly { index: number; value: number }[] {
  const out: { index: number; value: number }[] = [];
  for (let i = 0; i + windowSize <= texts.length; i += windowSize) {
    out.push({ index: i, value: sentenceStartersNormalize(sentenceStartersRaw(texts.slice(i, i + windowSize))) });
  }
  return out;
}

/** Per-sample audit: flags outlier samples against the aggregate. */
export function sentenceStartersSampleAudit(texts: readonly string[]): readonly { index: number; raw: number; outlier: boolean }[] {
  const aggregate = sentenceStartersRaw(texts);
  return texts.map((t, index) => {
    const raw = sentenceStartersRaw([t]);
    return { index, raw, outlier: Math.abs(raw - aggregate) > 0.5 };
  });
}

/** One-line summary of this signal over a text sample. */
export function sentenceStartersSummaryLine(texts: readonly string[]): string {
  const detail = sentenceStartersExtract(texts);
  const dist = sentenceStartersDistribution(texts);
  return `${sentenceStartersSpec.name}: value ${detail.value.toFixed(2)} (median raw ${dist.median.toFixed(3)}, spread ${dist.spread.toFixed(3)}), confidence ${(detail.confidence * 100).toFixed(0)}%.`;
}

/** Outlier samples whose raw value sits far from the aggregate. */
export function sentenceStartersFlagOutliers(texts: readonly string[], threshold: number): readonly { index: number; raw: number }[] {
  const aggregate = sentenceStartersRaw(texts);
  const floor = Math.max(0.05, threshold);
  return texts
    .map((t, index) => ({ index, raw: sentenceStartersRaw([t]) }))
    .filter((s) => Math.abs(s.raw - aggregate) >= floor);
}

/** The channel with the highest extracted value, for cross-channel drift checks. */
export function sentenceStartersDominantChannel(samples: readonly { channel: string; text: string }[]): { channel: string | null; value: number; spread: number } {
  const per = sentenceStartersPerChannel(samples);
  const entries = Object.entries(per);
  if (entries.length === 0) return { channel: null, value: 0, spread: 0 };
  const values = entries.map(([, d]) => d.value);
  const best = entries.reduce((a, b) => (b[1].value > a[1].value ? b : a));
  return { channel: best[0], value: best[1].value, spread: Math.max(...values) - Math.min(...values) };
}

/** Calibrate a raw observation against this signal's band: low, inside, or high. */
export function sentenceStartersCalibrate(observed: number, baseline: number): 'low' | 'inside' | 'high' {
  const band = sentenceStartersBand(baseline);
  if (observed < band.lo) return 'low';
  if (observed > band.hi) return 'high';
  return 'inside';
}

/** The samples with the highest raw values, capped for review surfaces. */
export function sentenceStartersTopSamples(texts: readonly string[], limit: number): readonly { index: number; raw: number }[] {
  return texts
    .map((t, index) => ({ index, raw: sentenceStartersRaw([t]) }))
    .sort((a, b) => b.raw - a.raw)
    .slice(0, Math.max(0, limit));
}

/** Preview card for one text sample: value, confidence, and band position. */
export function sentenceStartersPreview(texts: readonly string[]): { value: number; raw: number; confidence: number; band: { lo: number; hi: number } } {
  const detail = sentenceStartersExtract(texts);
  return { value: detail.value, raw: detail.raw, confidence: detail.confidence, band: sentenceStartersBand(detail.value) };
}

/** Contrast this signal's value against another estimate, named in prose. */
export function sentenceStartersContrast(value: number, otherLabel: string, otherValue: number): { delta: number; verdict: string } {
  const delta = value - otherValue;
  const verdict = Math.abs(delta) < 0.05
    ? `${sentenceStartersSpec.name} and ${otherLabel} read the same (${value.toFixed(2)})`
    : `${sentenceStartersSpec.name} reads ${delta > 0 ? 'higher' : 'lower'} than ${otherLabel} by ${Math.abs(delta).toFixed(2)}`;
  return { delta, verdict };
}

/** Health check: sample volume and marker evidence for this extractor. */
export function sentenceStartersHealthCheck(texts: readonly string[]): { verdict: 'thin' | 'usable' | 'solid'; issues: readonly string[] } {
  const issues: string[] = [];
  if (texts.length < 12) issues.push(`only ${texts.length} samples; the floor is 12`);
  const raw = sentenceStartersRaw(texts);
  if (raw === 0) issues.push('no marker hits at all: extraction would read as a flat zero');
  const verdict = issues.length >= 2 ? 'thin' : issues.length === 1 ? 'usable' : 'solid';
  return { verdict, issues };
}

/** Rolling comparison: latest batch of texts against the average of prior batches. */
export function sentenceStartersWindowCompare(batches: readonly (readonly string[])[]): { latest: number; baseline: number; moved: 'up' | 'down' | 'flat' } {
  if (batches.length === 0) return { latest: 0, baseline: 0, moved: 'flat' };
  const latest = sentenceStartersNormalize(sentenceStartersRaw(batches[batches.length - 1]!));
  const prior = batches.slice(0, -1);
  const baseline = prior.length === 0 ? latest : prior.reduce((s, b) => s + sentenceStartersNormalize(sentenceStartersRaw(b)), 0) / prior.length;
  const delta = latest - baseline;
  const moved = Math.abs(delta) < 0.05 ? 'flat' : delta > 0 ? 'up' : 'down';
  return { latest, baseline, moved };
}

/** Usage note. */
export const sentenceStartersNote: string = "Openers are the cheapest voice fingerprint; drafts inherit them before any tone model fires.";

/** Feature key this extractor feeds, re-exported for registry typing. */
export const sentenceStartersFeatureKey = 'greeting.open';
