import type { BehaviorEvent, RhythmPattern } from '../types';

/** Procrastination Signature: Switch-storms that precede deadlines — the avoidance tell. */
export const procrastinationSignaturePattern: RhythmPattern = {
  id: 'procrastination-signature',
  name: "Procrastination Signature",
  description: "Switch-storms that precede deadlines — the avoidance tell.",
  strength: 0,
  sampleSize: 0,
  summary: 'not yet mined',
  windows: [],
};

/** Mining threshold and window for this pattern. */
export const procrastinationSignatureThreshold = 0.5;
export const procrastinationSignatureWindowMs = 259200000;

/** Evidence kind this miner reads. Task-switch spikes within 48h before personal deadlines. */
export function procrastinationSignatureHourHistogram(events: readonly BehaviorEvent[]): readonly number[] {
  const histogram = new Array<number>(24).fill(0);
  for (const e of events) {
    if (e.at < Date.now() - procrastinationSignatureWindowMs * 4) continue;
    histogram[new Date(e.at).getHours()] = (histogram[new Date(e.at).getHours()] ?? 0) + 1;
  }
  return histogram;
}

/** Mine candidate windows: hours above threshold share. */
export function procrastinationSignatureMine(events: readonly BehaviorEvent[]): RhythmPattern {
  const histogram = procrastinationSignatureHourHistogram(events);
  const total = histogram.reduce((s, v) => s + v, 0);
  if (total === 0) {
    return { ...procrastinationSignaturePattern, summary: 'no evidence in window' };
  }
  const mean = total / 24;
  const hot = histogram.map((count, hour) => ({ hour, share: count / total })).filter((b) => b.share >= mean * 0.5);
  const windows = procrastinationSignatureMergeWindows(hot.map((b) => b.hour));
  const strength = procrastinationSignatureStrength(histogram);
  return {
    ...procrastinationSignaturePattern,
    strength,
    sampleSize: total,
    summary: procrastinationSignatureSummary(windows, strength),
    windows: windows.map((w) => ({ startHour: w[0], endHour: w[1] })),
  };
}

/** Merge adjacent hot hours into [start, end) windows. */
export function procrastinationSignatureMergeWindows(hours: readonly number[]): readonly (readonly [number, number])[] {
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
export function procrastinationSignatureStrength(histogram: readonly number[]): number {
  const total = histogram.reduce((s, v) => s + v, 0);
  if (total === 0) return 0;
  const shares = histogram.map((v) => v / total);
  const uniform = 1 / histogram.length;
  const concentration = shares.reduce((s, v) => s + Math.max(0, v - uniform), 0);
  return Math.min(1, concentration * 2);
}

/** Human summary of mined windows. */
export function procrastinationSignatureSummary(windows: readonly (readonly [number, number])[], strength: number): string {
  if (windows.length === 0) return 'no recurring band found';
  const parts = windows.map(([s, e]) => `${String(s).padStart(2, '0')}:00-${String(e % 24).padStart(2, '0')}:00`);
  return parts.join(', ') + ` (strength ${(strength * 100).toFixed(0)}%)`;
}

/** Deviation score: how far today's histogram sits from the mined pattern. */
export function procrastinationSignatureDeviation(pattern: RhythmPattern, events: readonly BehaviorEvent[]): number {
  if (pattern.windows.length === 0) return 0;
  const histogram = procrastinationSignatureHourHistogram(events);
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
export function procrastinationSignatureCovers(at: number, pattern: RhythmPattern): boolean {
  const hour = new Date(at).getHours();
  return pattern.windows.some((w) => hour >= w.startHour && hour < w.endHour);
}

/** Weekday histogram (0=Sunday) over the trailing window. */
export function procrastinationSignatureWeekdayHistogram(events: readonly BehaviorEvent[]): readonly number[] {
  const histogram = new Array<number>(7).fill(0);
  for (const e of events) {
    if (e.at < Date.now() - procrastinationSignatureWindowMs * 4) continue;
    histogram[new Date(e.at).getDay()] = (histogram[new Date(e.at).getDay()] ?? 0) + 1;
  }
  return histogram;
}

/** Mine the weekday axis with the same threshold pipeline. */
export function procrastinationSignatureMineWeekday(events: readonly BehaviorEvent[]): { hotDays: readonly number[]; strength: number; summary: string } {
  const histogram = procrastinationSignatureWeekdayHistogram(events);
  const total = histogram.reduce((s, v) => s + v, 0);
  if (total === 0) return { hotDays: [], strength: 0, summary: 'no evidence in window' };
  const mean = total / 7;
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const hot = histogram.map((count, day) => ({ day, share: count / total })).filter((b) => b.share >= mean * procrastinationSignatureThreshold);
  const strength = Math.max(0, Math.min(1, hot.reduce((s, b) => s + (b.share - mean / total), 0) * 3));
  const summary = hot.length === 0 ? 'no recurring day band' : hot.map((b) => names[b.day]).join('/') + ` (strength ${(strength * 100).toFixed(0)}%)`;
  return { hotDays: hot.map((b) => b.day), strength, summary };
}

/** Text sparkline of a histogram for dashboards. */
export function procrastinationSignatureSparkline(histogram: readonly number[]): string {
  const blocks = '▁▂▃▄▅▆▇█';
  const max = Math.max(1, ...histogram);
  return histogram.map((v) => blocks[Math.min(7, Math.floor((v / max) * 7.999))]).join('');
}

/** Coverage: share of events inside the mined windows. */
export function procrastinationSignatureCoverage(pattern: RhythmPattern, events: readonly BehaviorEvent[]): number {
  if (pattern.windows.length === 0) return 0;
  const inside = events.filter((e) => procrastinationSignatureCovers(e.at, pattern)).length;
  return events.length === 0 ? 0 : inside / events.length;
}

/** Contrast two mined patterns of the same miner: overlap and verdict. */
export function procrastinationSignatureContrast(a: RhythmPattern, b: RhythmPattern): { overlap: number; verdict: string } {
  const overlapHours = a.windows.filter((wa) => b.windows.some((wb) => wa.startHour < wb.endHour && wb.startHour < wa.endHour)).length;
  const overlap = a.windows.length === 0 ? 0 : overlapHours / a.windows.length;
  const verdict = overlap > 0.6 ? 'patterns largely coincide' : overlap > 0.2 ? 'partial overlap' : 'distinct bands';
  return { overlap, verdict };
}

/** Trendline over successive deviation measurements. */
export function procrastinationSignatureTrendline(deviations: readonly number[]): { slope: number; verdict: string } {
  if (deviations.length < 2) return { slope: 0, verdict: 'not enough history' };
  const slope = deviations[deviations.length - 1]! - deviations[deviations.length - 2]!;
  const verdict = slope > 0.05 ? 'pattern holding less than before' : slope < -0.05 ? 'pattern strengthening' : 'stable';
  return { slope, verdict };
}

/** One-line profile of the mined pattern for dashboards. */
export function procrastinationSignatureProfileLine(pattern: RhythmPattern): string {
  if (pattern.windows.length === 0) return `${procrastinationSignaturePattern.name}: unmined.`;
  return `${procrastinationSignaturePattern.name}: ${pattern.summary} — ${pattern.windows.length} window(s), ${(pattern.strength * 100).toFixed(0)}% strength.`;
}

/** Stability: agreement between the hour and weekday axes of the same miner. */
export function procrastinationSignatureStability(events: readonly BehaviorEvent[]): { hourlyStrength: number; weekdayStrength: number; agreement: string } {
  const mined = procrastinationSignatureMine(events);
  const weekday = procrastinationSignatureMineWeekday(events);
  const delta = Math.abs(mined.strength - weekday.strength);
  const agreement = delta < 0.1 ? 'axes agree' : delta < 0.25 ? 'axes partially agree' : 'axes disagree';
  return { hourlyStrength: mined.strength, weekdayStrength: weekday.strength, agreement };
}

/** Worked example table row for docs. */
export const procrastinationSignatureExample = {
  threshold: 0.5,
  windowHours: 72,
  evidence: "Task-switch spikes within 48h before personal deadlines.",
};

/** Peak hour of a histogram with tie-breaking toward earlier hours. */
export function procrastinationSignaturePeakHour(histogram: readonly number[]): { hour: number; share: number } {
  const total = histogram.reduce((s, v) => s + v, 0);
  let hour = -1;
  let best = -1;
  for (let h = 0; h < histogram.length; h++) {
    if (histogram[h]! > best) { best = histogram[h]!; hour = h; }
  }
  return { hour, share: total === 0 ? 0 : best / total };
}

/** Miner health check: sample volume against the window the pattern promises. */
export function procrastinationSignatureHealthCheck(events: readonly BehaviorEvent[]): { verdict: 'thin' | 'workable' | 'solid'; samples: number; issues: readonly string[] } {
  const issues: string[] = [];
  const recent = events.filter((e) => e.at >= Date.now() - procrastinationSignatureWindowMs * 4).length;
  if (recent === 0) issues.push('no events inside four pattern windows: mining would be guesswork');
  if (recent > 0 && recent < 20) issues.push(`only ${recent} recent events: the threshold shares are fragile`);
  const verdict = recent >= 60 ? 'solid' : recent >= 20 ? 'workable' : 'thin';
  return { verdict, samples: recent, issues };
}

/** Next instant at or after 'from' that falls inside the mined windows. */
export function procrastinationSignatureNextOpen(from: number, pattern: RhythmPattern): number | null {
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
export function procrastinationSignatureConfidence(pattern: RhythmPattern, events: readonly BehaviorEvent[]): number {
  if (pattern.windows.length === 0 || pattern.sampleSize === 0) return 0;
  const coverage = procrastinationSignatureCoverage(pattern, events);
  const volumeTrust = Math.min(1, pattern.sampleSize / 200);
  return Math.max(0, Math.min(1, coverage * volumeTrust));
}
