import type { BehaviorEvent, RhythmPattern } from '../types';

/** Two Peak Day: Two distinct activity peaks with a real trough between them. */
export const twoPeakDayPattern: RhythmPattern = {
  id: 'two-peak-day',
  name: "Two Peak Day",
  description: "Two distinct activity peaks with a real trough between them.",
  strength: 0,
  sampleSize: 0,
  summary: 'not yet mined',
  windows: [],
};

/** Mining threshold and window for this pattern. */
export const twoPeakDayThreshold = 0.5;
export const twoPeakDayWindowMs = 86400000;

/** Evidence kind this miner reads. Hour histogram scanned for two peaks separated by a trough below half the peak. */
export function twoPeakDayHourHistogram(events: readonly BehaviorEvent[]): readonly number[] {
  const histogram = new Array<number>(24).fill(0);
  for (const e of events) {
    if (e.at < Date.now() - twoPeakDayWindowMs * 4) continue;
    histogram[new Date(e.at).getHours()] = (histogram[new Date(e.at).getHours()] ?? 0) + 1;
  }
  return histogram;
}

/** Mine candidate windows: hours above threshold share. */
export function twoPeakDayMine(events: readonly BehaviorEvent[]): RhythmPattern {
  const histogram = twoPeakDayHourHistogram(events);
  const total = histogram.reduce((s, v) => s + v, 0);
  if (total === 0) {
    return { ...twoPeakDayPattern, summary: 'no evidence in window' };
  }
  const mean = total / 24;
  const hot = histogram.map((count, hour) => ({ hour, share: count / total })).filter((b) => b.share >= mean * 0.5);
  const windows = twoPeakDayMergeWindows(hot.map((b) => b.hour));
  const strength = twoPeakDayStrength(histogram);
  return {
    ...twoPeakDayPattern,
    strength,
    sampleSize: total,
    summary: twoPeakDaySummary(windows, strength),
    windows: windows.map((w) => ({ startHour: w[0], endHour: w[1] })),
  };
}

/** Merge adjacent hot hours into [start, end) windows. */
export function twoPeakDayMergeWindows(hours: readonly number[]): readonly (readonly [number, number])[] {
  if (hours.length === 0) return [];
  const sorted = [...hours].sort((a, b) => a - b);
  const windows: [number, number][] = [];
  let start = sorted[0]!;
  let prev = sorted[0]!;
  for (const hour of sorted.slice(1)) {
    if (hour === prev + 1) { prev = hour; continue; }
    windows.push([start, prev + 1]);
    start = hour; prev = hour;
  }
  windows.push([start, prev + 1]);
  return windows;
}

/** Pattern strength 0..1 from histogram concentration. */
export function twoPeakDayStrength(histogram: readonly number[]): number {
  const total = histogram.reduce((s, v) => s + v, 0);
  if (total === 0) return 0;
  const shares = histogram.map((v) => v / total);
  const uniform = 1 / histogram.length;
  const concentration = shares.reduce((s, v) => s + Math.max(0, v - uniform), 0);
  return Math.min(1, concentration * 2);
}

/** Human summary of mined windows. */
export function twoPeakDaySummary(windows: readonly (readonly [number, number])[], strength: number): string {
  if (windows.length === 0) return 'no recurring band found';
  const parts = windows.map(([s, e]) => `${String(s).padStart(2, '0')}:00-${String(e % 24).padStart(2, '0')}:00`);
  return parts.join(', ') + ` (strength ${(strength * 100).toFixed(0)}%)`;
}

/** Deviation score: how far today's histogram sits from the mined pattern. */
export function twoPeakDayDeviation(pattern: RhythmPattern, events: readonly BehaviorEvent[]): number {
  if (pattern.windows.length === 0) return 0;
  const histogram = twoPeakDayHourHistogram(events);
  const total = Math.max(1, histogram.reduce((s, v) => s + v, 0));
  let inside = 0;
  for (const window of pattern.windows) {
    for (let h = window.startHour; h < window.endHour; h++) inside += histogram[h % 24]!;
  }
  const expected = pattern.strength;
  const actual = inside / total;
  return Math.max(0, Math.min(1, Math.abs(expected - actual)));
}

/** Does a given instant fall inside the mined windows? */
export function twoPeakDayCovers(at: number, pattern: RhythmPattern): boolean {
  const hour = new Date(at).getHours();
  return pattern.windows.some((w) => hour >= w.startHour && hour < w.endHour);
}

/** Weekday histogram (0=Sunday) over the trailing window. */
export function twoPeakDayWeekdayHistogram(events: readonly BehaviorEvent[]): readonly number[] {
  const histogram = new Array<number>(7).fill(0);
  for (const e of events) {
    if (e.at < Date.now() - twoPeakDayWindowMs * 4) continue;
    histogram[new Date(e.at).getDay()] = (histogram[new Date(e.at).getDay()] ?? 0) + 1;
  }
  return histogram;
}

/** Mine the weekday axis with the same threshold pipeline. */
export function twoPeakDayMineWeekday(events: readonly BehaviorEvent[]): { hotDays: readonly number[]; strength: number; summary: string } {
  const histogram = twoPeakDayWeekdayHistogram(events);
  const total = histogram.reduce((s, v) => s + v, 0);
  if (total === 0) return { hotDays: [], strength: 0, summary: 'no evidence in window' };
  const mean = total / 7;
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const hot = histogram.map((count, day) => ({ day, share: count / total })).filter((b) => b.share >= mean * twoPeakDayThreshold);
  const strength = Math.max(0, Math.min(1, hot.reduce((s, b) => s + (b.share - mean / total), 0) * 3));
  const summary = hot.length === 0 ? 'no recurring day band' : hot.map((b) => names[b.day]).join('/') + ` (strength ${(strength * 100).toFixed(0)}%)`;
  return { hotDays: hot.map((b) => b.day), strength, summary };
}

/** Text sparkline of a histogram for dashboards. */
export function twoPeakDaySparkline(histogram: readonly number[]): string {
  const blocks = '▁▂▃▄▅▆▇█';
  const max = Math.max(1, ...histogram);
  return histogram.map((v) => blocks[Math.min(7, Math.floor((v / max) * 7.999))]).join('');
}

/** Coverage: share of events inside the mined windows. */
export function twoPeakDayCoverage(pattern: RhythmPattern, events: readonly BehaviorEvent[]): number {
  if (pattern.windows.length === 0) return 0;
  const inside = events.filter((e) => twoPeakDayCovers(e.at, pattern)).length;
  return events.length === 0 ? 0 : inside / events.length;
}

/** Contrast two mined patterns of the same miner: overlap and verdict. */
export function twoPeakDayContrast(a: RhythmPattern, b: RhythmPattern): { overlap: number; verdict: string } {
  const overlapHours = a.windows.filter((wa) => b.windows.some((wb) => wa.startHour < wb.endHour && wb.startHour < wa.endHour)).length;
  const overlap = a.windows.length === 0 ? 0 : overlapHours / a.windows.length;
  const verdict = overlap > 0.6 ? 'patterns largely coincide' : overlap > 0.2 ? 'partial overlap' : 'distinct bands';
  return { overlap, verdict };
}

/** Trendline over successive deviation measurements. */
export function twoPeakDayTrendline(deviations: readonly number[]): { slope: number; verdict: string } {
  if (deviations.length < 2) return { slope: 0, verdict: 'not enough history' };
  const slope = deviations[deviations.length - 1]! - deviations[deviations.length - 2]!;
  const verdict = slope > 0.05 ? 'pattern holding less than before' : slope < -0.05 ? 'pattern strengthening' : 'stable';
  return { slope, verdict };
}

/** One-line profile of the mined pattern for dashboards. */
export function twoPeakDayProfileLine(pattern: RhythmPattern): string {
  if (pattern.windows.length === 0) return `${twoPeakDayPattern.name}: unmined.`;
  return `${twoPeakDayPattern.name}: ${pattern.summary} — ${pattern.windows.length} window(s), ${(pattern.strength * 100).toFixed(0)}% strength.`;
}

/** Stability: agreement between the hour and weekday axes of the same miner. */
export function twoPeakDayStability(events: readonly BehaviorEvent[]): { hourlyStrength: number; weekdayStrength: number; agreement: string } {
  const mined = twoPeakDayMine(events);
  const weekday = twoPeakDayMineWeekday(events);
  const delta = Math.abs(mined.strength - weekday.strength);
  const agreement = delta < 0.1 ? 'axes agree' : delta < 0.25 ? 'axes partially agree' : 'axes disagree';
  return { hourlyStrength: mined.strength, weekdayStrength: weekday.strength, agreement };
}

/** Worked example table row for docs. */
export const twoPeakDayExample = {
  threshold: 0.5,
  windowHours: 24,
  evidence: "Hour histogram scanned for two peaks separated by a trough below half the peak.",
};

/** Peak hour of a histogram with tie-breaking toward earlier hours. */
export function twoPeakDayPeakHour(histogram: readonly number[]): { hour: number; share: number } {
  const total = histogram.reduce((s, v) => s + v, 0);
  let hour = -1;
  let best = -1;
  for (let h = 0; h < histogram.length; h++) {
    if (histogram[h]! > best) { best = histogram[h]!; hour = h; }
  }
  return { hour, share: total === 0 ? 0 : best / total };
}

/** Miner health check: sample volume against the window the pattern promises. */
export function twoPeakDayHealthCheck(events: readonly BehaviorEvent[]): { verdict: 'thin' | 'workable' | 'solid'; samples: number; issues: readonly string[] } {
  const issues: string[] = [];
  const recent = events.filter((e) => e.at >= Date.now() - twoPeakDayWindowMs * 4).length;
  if (recent === 0) issues.push('no events inside four pattern windows: mining would be guesswork');
  if (recent > 0 && recent < 20) issues.push(`only ${recent} recent events: the threshold shares are fragile`);
  const verdict = recent >= 60 ? 'solid' : recent >= 20 ? 'workable' : 'thin';
  return { verdict, samples: recent, issues };
}

/** Next instant at or after 'from' that falls inside the mined windows. */
export function twoPeakDayNextOpen(from: number, pattern: RhythmPattern): number | null {
  if (pattern.windows.length === 0) return null;
  const probe = new Date(from);
  for (let step = 0; step < 24; step++) {
    const candidate = new Date(probe);
    candidate.setHours(probe.getHours() + step, 0, 0, 0);
    const hour = candidate.getHours() % 24;
    const hit = pattern.windows.some((w) => hour >= w.startHour && hour < w.endHour);
    if (hit) return candidate.getTime();
  }
  return null;
}

/** Coverage confidence: observed coverage discounted by the pattern's sample volume. */
export function twoPeakDayConfidence(pattern: RhythmPattern, events: readonly BehaviorEvent[]): number {
  if (pattern.windows.length === 0 || pattern.sampleSize === 0) return 0;
  const coverage = twoPeakDayCoverage(pattern, events);
  const volumeTrust = Math.min(1, pattern.sampleSize / 200);
  return Math.max(0, Math.min(1, coverage * volumeTrust));
}
