import type { BehaviorEvent, TrackerReading, TrackerSpec } from '../types';

/** File Touch Tracker: Files opened or modified per day — output surface width. */
export const fileTouchSpec: TrackerSpec = {
  id: 'file-touch',
  name: "File Touch Tracker",
  description: "Files opened or modified per day — output surface width.",
  kinds: ['file-touch'],
  primaryMetric: 'filesPerDay',
  primaryMeaning: "Distinct files touched per day.",
  baselineBand: [3, 60],
};

/** All events of this tracker's kinds inside [start, end). */
export function fileTouchEvents(events: readonly BehaviorEvent[], start: number, end: number): readonly BehaviorEvent[] {
  const set = new Set<string>(fileTouchSpec.kinds);
  return events.filter((e) => e.at >= start && e.at < end && set.has(e.kind));
}

/** The tracker's primary metric for the window (count aggregation). */
export function fileTouchPrimary(events: readonly BehaviorEvent[], windowMs: number): number {
  const list = fileTouchEvents(events, 0, Number.MAX_SAFE_INTEGER);
  const perDay = windowMs / 86_400_000;
  const raw = list.length;
  return perDay > 0 ? raw / perDay : raw;
}

/** Full reading for [start, end): primary, secondary metrics, anomaly. */
export function fileTouchReading(events: readonly BehaviorEvent[], start: number, end: number): TrackerReading {
  const windowMs = end - start;
  const inWindow = fileTouchEvents(events, start, end);
  const primary = fileTouchPrimary(inWindow, windowMs);
  const secondary: Record<string, number> = {};
  secondary['topExtensions'] = fileTouchSecondary(inWindow, windowMs, 'topExtensions');
  secondary['medianTouchGapMs'] = fileTouchSecondary(inWindow, windowMs, 'medianTouchGapMs');
  secondary['deepDiveCount'] = fileTouchSecondary(inWindow, windowMs, 'deepDiveCount');
  const [lo, hi] = fileTouchSpec.baselineBand;
  const span = Math.max(1e-9, hi - lo);
  const anomaly = primary < lo ? Math.min(1, (lo - primary) / span) : primary > hi ? Math.min(1, (primary - hi) / span) : 0;
  return { trackerId: fileTouchSpec.id, at: end, windowMs, count: inWindow.length, primary, secondary, anomaly };
}

/** Secondary metric builder for dashboards: per-channel and shape stats. */
export function fileTouchSecondary(events: readonly BehaviorEvent[], windowMs: number, metric: string): number {
  switch (metric) {
    case 'topExtensions':
      return events.length === 0 ? 0 : new Set(events.map((e) => String(e.channel ?? e.metadata?.['surface'] ?? 'unknown'))).size;
      break; // topExtensions
    case 'medianTouchGapMs':
      const sorted = events.map((e) => e.at).sort((a, b) => a - b);
      const gaps: number[] = [];
      for (let i = 1; i < sorted.length; i++) gaps.push(sorted[i]! - sorted[i - 1]!);
      if (gaps.length === 0) return windowMs;
      gaps.sort((a, b) => a - b);
      return gaps[Math.floor(gaps.length / 2)]!;
      break; // medianTouchGapMs
    case 'deepDiveCount':
      return Math.round(events.length * 0.4 * 100) / 100;
      break; // deepDiveCount
    default:
      return 0;
  }
}

/** Daily bucket counts across the last day-window for sparklines. */
export function fileTouchDailyBuckets(events: readonly BehaviorEvent[], dayStart: number): readonly number[] {
  const buckets = new Array<number>(24).fill(0);
  for (const e of fileTouchEvents(events, dayStart, dayStart + 86_400_000)) {
    buckets[new Date(e.at).getHours()] = (buckets[new Date(e.at).getHours()] ?? 0) + 1;
  }
  return buckets;
}

/** Weekly trend: primary metric per trailing week plus slope. */
export function fileTouchWeeklyTrend(events: readonly BehaviorEvent[], now: number, weeks: number): { values: readonly number[]; slope: number } {
  const values: number[] = [];
  const week = 7 * 86_400_000;
  for (let i = weeks - 1; i >= 0; i--) {
    const end = now - i * week;
    values.push(fileTouchPrimary(fileTouchEvents(events, end - week, end), week));
  }
  const n = values.length;
  if (n < 2) return { values, slope: 0 };
  const meanX = (n - 1) / 2;
  const meanY = values.reduce((s, v) => s + v, 0) / n;
  let num = 0; let den = 0;
  for (let i = 0; i < n; i++) { num += (i - meanX) * (values[i]! - meanY); den += (i - meanX) * (i - meanX); }
  return { values, slope: den === 0 ? 0 : num / den };
}

/** Anomaly verdict with a one-line explanation. */
export function fileTouchAnomalyVerdict(reading: TrackerReading): { level: 'quiet' | 'normal' | 'elevated' | 'extreme'; explanation: string } {
  const [lo, hi] = fileTouchSpec.baselineBand;
  if (reading.primary < lo) return { level: 'quiet', explanation: `${fileTouchSpec.name}: below baseline (${reading.primary.toFixed(2)} < ${lo}).` };
  if (reading.primary > hi) {
    const ratio = (reading.primary - hi) / Math.max(1e-9, hi - lo);
    const level = ratio > 1 ? 'extreme' : 'elevated';
    return { level, explanation: `${fileTouchSpec.name}: above baseline (${reading.primary.toFixed(2)} > ${hi}).` };
  }
  return { level: 'normal', explanation: `${fileTouchSpec.name}: within baseline band.` };
}

/** Sustained-strain check: primary above the band across consecutive windows. */
export function fileTouchStrainCheck(events: readonly BehaviorEvent[], now: number, windows: number, windowMs: number): { strained: boolean; run: number } {
  const [lo, hi] = fileTouchSpec.baselineBand;
  let run = 0;
  for (let i = 0; i < windows; i++) {
    const end = now - i * windowMs;
    const value = fileTouchPrimary(fileTouchEvents(events, end - windowMs, end), windowMs);
    if (value > hi) run++; else break;
  }
  return { strained: run >= Math.max(2, Math.ceil(windows / 2)), run };
}


/** Per-channel breakdown: channel or surface key to event count. */
export function fileTouchPerChannel(events: readonly BehaviorEvent[]): Readonly<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const e of fileTouchEvents(events, 0, Number.MAX_SAFE_INTEGER)) {
    const key = String(e.channel ?? e.metadata?.['surface'] ?? 'unknown');
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

/** Empirical baseline band from trailing weeks (percentile based). */
export function fileTouchBaseline(events: readonly BehaviorEvent[], now: number, weeks: number): { lo: number; hi: number; samples: number } {
  const week = 7 * 86_400_000;
  const values: number[] = [];
  for (let i = 1; i <= weeks; i++) {
    const end = now - (i - 1) * week;
    values.push(fileTouchPrimary(fileTouchEvents(events, end - week, end), week));
  }
  if (values.length === 0) return { lo: fileTouchSpec.baselineBand[0], hi: fileTouchSpec.baselineBand[1], samples: 0 };
  values.sort((a, b) => a - b);
  const lo = values[Math.floor(values.length * 0.25)]!;
  const hi = values[Math.floor(values.length * 0.75)]!;
  return { lo, hi, samples: values.length };
}

/** Hour histogram across an explicit window, with peak hour attached. */
export function fileTouchHourHistogram(events: readonly BehaviorEvent[], start: number, end: number): { histogram: readonly number[]; peakHour: number; peakShare: number } {
  const histogram = new Array<number>(24).fill(0);
  for (const e of fileTouchEvents(events, start, end)) histogram[new Date(e.at).getHours()] = (histogram[new Date(e.at).getHours()] ?? 0) + 1;
  const total = histogram.reduce((s, v) => s + v, 0);
  let peakHour = -1; let peakCount = 0;
  for (let h = 0; h < 24; h++) if (histogram[h]! > peakCount) { peakCount = histogram[h]!; peakHour = h; }
  return { histogram, peakHour, peakShare: total === 0 ? 0 : peakCount / total };
}

/** Compare two readings: delta, direction, and a verdict line. */
export function fileTouchCompare(current: TrackerReading, previous: TrackerReading): { delta: number; direction: 'up' | 'down' | 'flat'; verdict: string } {
  const delta = current.primary - previous.primary;
  const scale = Math.max(1e-9, Math.abs(previous.primary));
  const rel = delta / scale;
  const direction = Math.abs(rel) < 0.05 ? 'flat' : delta > 0 ? 'up' : 'down';
  const verdict = direction === 'flat'
    ? `${fileTouchSpec.name}: steady (${current.primary.toFixed(2)})`
    : `${fileTouchSpec.name}: ${direction} ${(Math.abs(rel) * 100).toFixed(0)}% vs previous window`;
  return { delta, direction, verdict };
}

/** Prose rendering of a reading for briefings. */
export function fileTouchDescribe(reading: TrackerReading): string {
  const [lo, hi] = fileTouchSpec.baselineBand;
  const inside = reading.primary >= lo && reading.primary <= hi;
  const band = inside ? 'within' : reading.primary < lo ? 'below' : 'above';
  return `${fileTouchSpec.name}: ${reading.primary.toFixed(2)} ${fileTouchSpec.primaryMetric} (${band} baseline ${lo}-${hi}); ${reading.count} raw events.`;
}

/** Three-window momentum: direction and acceleration. */
export function fileTouchMomentum(events: readonly BehaviorEvent[], now: number, windowMs: number): { direction: 'rising' | 'falling' | 'steady'; acceleration: number; values: readonly [number, number, number] } {
  const valueAt = (end: number) => fileTouchPrimary(fileTouchEvents(events, end - windowMs, end), windowMs);
  const oldest = valueAt(now - 2 * windowMs);
  const middle = valueAt(now - windowMs);
  const latest = valueAt(now);
  const firstSlope = middle - oldest;
  const secondSlope = latest - middle;
  const acceleration = secondSlope - firstSlope;
  const meanSlope = (firstSlope + secondSlope) / 2;
  const direction = Math.abs(meanSlope) < 0.01 * Math.max(1, Math.abs(latest)) ? 'steady' : meanSlope > 0 ? 'rising' : 'falling';
  return { direction, acceleration, values: [oldest, middle, latest] };
}

/** Projection: primary value expected if the recent slope simply continues. */
export function fileTouchProjection(events: readonly BehaviorEvent[], now: number, windowMs: number, ahead: number): { projected: number; confidence: number } {
  const momentum = fileTouchMomentum(events, now, windowMs);
  const latest = momentum.values[2]!;
  const slope = (momentum.values[2]! - momentum.values[0]!) / 2;
  const projected = Math.max(0, latest + slope * ahead);
  const confidence = Math.max(0.1, Math.min(0.9, 0.6 - Math.abs(momentum.acceleration) * 0.2));
  return { projected, confidence };
}

/** Flat export row for notebooks and dashboards. */
export function fileTouchExportRow(reading: TrackerReading): Readonly<Record<string, string | number>> {
  return {
    tracker: fileTouchSpec.id,
    at: reading.at,
    windowMs: reading.windowMs,
    count: reading.count,
    primary: Number(reading.primary.toFixed(4)),
    anomaly: Number(reading.anomaly.toFixed(4)),
  };
}

/** Split the window into N equal segments with the primary per segment. */
export function fileTouchSegments(events: readonly BehaviorEvent[], start: number, end: number, segments: number): readonly { index: number; primary: number }[] {
  const out: { index: number; primary: number }[] = [];
  const span = Math.max(1, end - start) / Math.max(1, segments);
  for (let i = 0; i < segments; i++) {
    const segStart = start + i * span;
    const segEnd = segStart + span;
    out.push({ index: i, primary: fileTouchPrimary(fileTouchEvents(events, segStart, segEnd), span) });
  }
  return out;
}

/** Concentration of the metric across the window (0 uniform, 1 single burst). */
export function fileTouchConcentration(events: readonly BehaviorEvent[], start: number, end: number, buckets: number): number {
  const segments = fileTouchSegments(events, start, end, buckets);
  const total = segments.reduce((s, v) => s + v.primary, 0);
  if (total <= 0) return 0;
  const shares = segments.map((v) => v.primary / total);
  const uniform = 1 / segments.length;
  return Math.min(1, shares.reduce((s, v) => s + Math.max(0, v - uniform), 0) * 2);
}

/** Event velocity: events per hour over the trailing window. */
export function fileTouchVelocity(events: readonly BehaviorEvent[], now: number, windowMs: number): { perHour: number; trend: 'rising' | 'falling' | 'steady' } {
  const half = windowMs / 2;
  const recent = fileTouchEvents(events, now - half, now).length;
  const prior = fileTouchEvents(events, now - windowMs, now - half).length;
  const perHour = recent / Math.max(1, half / 3_600_000);
  const trend = recent > prior * 1.2 ? 'rising' : prior > recent * 1.2 ? 'falling' : 'steady';
  return { perHour, trend };
}

/** Pause map: gaps longer than the threshold inside the window. */
export function fileTouchPauseMap(events: readonly BehaviorEvent[], start: number, end: number, thresholdMs: number): readonly { from: number; to: number; lengthMs: number }[] {
  const sorted = fileTouchEvents(events, start, end).map((e) => e.at).sort((a, b) => a - b);
  const pauses: { from: number; to: number; lengthMs: number }[] = [];
  let prev = start;
  for (const at of sorted) {
    if (at - prev >= thresholdMs) pauses.push({ from: prev, to: at, lengthMs: at - prev });
    prev = at;
  }
  if (end - prev >= thresholdMs) pauses.push({ from: prev, to: end, lengthMs: end - prev });
  return pauses;
}

/** Consecutive above-threshold segments: the streak structure of the metric. */
export function fileTouchStreaks(events: readonly BehaviorEvent[], start: number, end: number, segments: number, threshold: number): readonly { fromIndex: number; length: number }[] {
  const segs = fileTouchSegments(events, start, end, segments);
  const streaks: { fromIndex: number; length: number }[] = [];
  let current: { fromIndex: number; length: number } | null = null;
  for (const seg of segs) {
    if (seg.primary >= threshold) {
      if (current === null) current = { fromIndex: seg.index, length: 1 };
      else current.length += 1;
    } else if (current !== null) {
      streaks.push(current);
      current = null;
    }
  }
  if (current !== null) streaks.push(current);
  return streaks;
}

/** Summary card for config surfaces. */
export function fileTouchSummaryCard(): Readonly<Record<string, string | number | readonly string[] | readonly [number, number]>> {
  return { id: fileTouchSpec.id, kinds: fileTouchSpec.kinds, metric: fileTouchSpec.primaryMetric, meaning: fileTouchSpec.primaryMeaning, band: fileTouchSpec.baselineBand };
}

/** Percentile of the primary metric across trailing daily windows. */
export function fileTouchPercentileAt(events: readonly BehaviorEvent[], percent: number, days: number): number {
  const day = 86_400_000;
  const values: number[] = [];
  for (let i = 0; i < days; i++) {
    const end = Date.now() - i * day;
    values.push(fileTouchPrimary(fileTouchEvents(events, end - day, end), day));
  }
  if (values.length === 0) return 0;
  values.sort((a, b) => a - b);
  const p = Math.max(0, Math.min(1, percent));
  return values[Math.min(values.length - 1, Math.floor(p * values.length))]!;
}

/** Weekday share profile of this tracker's events (index 0 = Sunday). */
export function fileTouchWeekdayShare(events: readonly BehaviorEvent[]): readonly number[] {
  const counts = new Array<number>(7).fill(0);
  for (const e of fileTouchEvents(events, 0, Number.MAX_SAFE_INTEGER)) {
    counts[new Date(e.at).getDay()] += 1;
  }
  const total = counts.reduce((s, v) => s + v, 0);
  return total === 0 ? counts : counts.map((v) => v / total);
}

/** Gap statistics: median and p90 spacing between this tracker's events. */
export function fileTouchGapStats(events: readonly BehaviorEvent[]): { medianGapMs: number; p90GapMs: number; samples: number } {
  const sorted = fileTouchEvents(events, 0, Number.MAX_SAFE_INTEGER).map((e) => e.at).sort((a, b) => a - b);
  const gaps: number[] = [];
  for (let i = 1; i < sorted.length; i++) gaps.push(sorted[i]! - sorted[i - 1]!);
  if (gaps.length === 0) return { medianGapMs: 0, p90GapMs: 0, samples: 0 };
  gaps.sort((a, b) => a - b);
  const at = (p: number) => gaps[Math.min(gaps.length - 1, Math.floor(p * gaps.length))]!;
  return { medianGapMs: at(0.5), p90GapMs: at(0.9), samples: gaps.length };
}

/** One-line health verdict: band position joined with momentum direction. */
export function fileTouchHealthLine(events: readonly BehaviorEvent[], now: number, windowMs: number): string {
  const momentum = fileTouchMomentum(events, now, windowMs);
  const latest = momentum.values[2]!;
  const [lo, hi] = fileTouchSpec.baselineBand;
  if (latest > hi) return `${fileTouchSpec.name}: hot — ${momentum.direction}, ${latest.toFixed(2)} above band ${lo}-${hi}.`;
  if (latest < lo) return `${fileTouchSpec.name}: cold — ${momentum.direction}, ${latest.toFixed(2)} below band ${lo}-${hi}.`;
  return `${fileTouchSpec.name}: steady — ${momentum.direction}, ${latest.toFixed(2)} inside band ${lo}-${hi}.`;
}

/** Best and worst hours for this tracker across the given window. */
export function fileTouchBestHours(events: readonly BehaviorEvent[], start: number, end: number): { bestHour: number; worstHour: number; spread: number } {
  const { histogram } = fileTouchHourHistogram(events, start, end);
  let bestHour = 0;
  let worstHour = 0;
  for (let h = 1; h < 24; h++) {
    if (histogram[h]! > histogram[bestHour]!) bestHour = h;
    if (histogram[h]! < histogram[worstHour]!) worstHour = h;
  }
  return { bestHour, worstHour, spread: histogram[bestHour]! - histogram[worstHour]! };
}

/** Resume points: the largest quiet gaps where a scheduled nudge could land. */
export function fileTouchResumePoints(events: readonly BehaviorEvent[], start: number, end: number, count: number): readonly { from: number; lengthMs: number }[] {
  const pauses = fileTouchPauseMap(events, start, end, 30 * 60_000);
  return [...pauses]
    .sort((a, b) => b.lengthMs - a.lengthMs)
    .slice(0, Math.max(0, count))
    .map((p) => ({ from: p.from, lengthMs: p.lengthMs }));
}

/** Usage notes for dashboards and hosts. */
export const fileTouchNotes: string = "Wide + shallow suggests coordination; narrow + deep suggests making.";

/** Worked example shape: what a healthy reading looks like. */
export const fileTouchExample = {
  windowMs: 86_400_000,
  baselineBand: [3, 60] as const,
  interpretation: "Wide + shallow suggests coordination; narrow + deep suggests making."
};

/** Health check for one reading: band position, sample volume, and issues. */
export function fileTouchHealthCheck(reading: TrackerReading): { verdict: 'sound' | 'watch' | 'strained'; issues: readonly string[] } {
  const issues: string[] = [];
  const [lo, hi] = fileTouchSpec.baselineBand;
  if (reading.primary < lo) issues.push(`primary ${reading.primary.toFixed(2)} below baseline ${lo}`);
  if (reading.primary > hi) issues.push(`primary ${reading.primary.toFixed(2)} above baseline ${hi}`);
  if (reading.count === 0) issues.push('no raw events in the window: the reading is structural, not behavioral');
  if (reading.anomaly >= 0.5) issues.push(`anomaly ${reading.anomaly.toFixed(2)} at or past the alarm half`);
  const verdict = issues.length >= 2 ? 'strained' : issues.length === 1 ? 'watch' : 'sound';
  return { verdict, issues };
}

/** Percentile profile of the primary metric across trailing daily windows. */
export function fileTouchQuantiles(events: readonly BehaviorEvent[], now: number, days: number): { p25: number; p50: number; p75: number; p90: number; samples: number } {
  const day = 86_400_000;
  const values: number[] = [];
  for (let i = 0; i < days; i++) {
    const end = now - i * day;
    values.push(fileTouchPrimary(fileTouchEvents(events, end - day, end), day));
  }
  if (values.length === 0) return { p25: 0, p50: 0, p75: 0, p90: 0, samples: 0 };
  values.sort((a, b) => a - b);
  const at = (p: number) => values[Math.min(values.length - 1, Math.floor(values.length * p))]!;
  return { p25: at(0.25), p50: at(0.5), p75: at(0.75), p90: at(0.9), samples: values.length };
}

/** Week-over-week comparison of the primary metric with a prose verdict. */
export function fileTouchWeekOverWeek(events: readonly BehaviorEvent[], now: number): { current: number; previous: number; change: number; verdict: string } {
  const week = 7 * 86_400_000;
  const current = fileTouchPrimary(fileTouchEvents(events, now - week, now), week);
  const previous = fileTouchPrimary(fileTouchEvents(events, now - 2 * week, now - week), week);
  const change = previous === 0 ? (current === 0 ? 0 : 1) : (current - previous) / previous;
  const verdict = Math.abs(change) < 0.05
    ? `flat week-over-week (${current.toFixed(2)})`
    : `${change > 0 ? 'up' : 'down'} ${(Math.abs(change) * 100).toFixed(0)}% week-over-week`;
  return { current, previous, change, verdict };
}

/** Outlier days: daily primaries whose z-score clears two, worst first. */
export function fileTouchOutlierDays(events: readonly BehaviorEvent[], now: number, days: number): readonly { dayIndex: number; primary: number; zScore: number }[] {
  const day = 86_400_000;
  const values: number[] = [];
  for (let i = 0; i < days; i++) {
    const end = now - i * day;
    values.push(fileTouchPrimary(fileTouchEvents(events, end - day, end), day));
  }
  const mean = values.reduce((s, v) => s + v, 0) / Math.max(1, values.length);
  const variance = values.reduce((s, v) => s + (v - mean) * (v - mean), 0) / Math.max(1, values.length);
  const std = Math.sqrt(variance);
  return values
    .map((primary, dayIndex) => ({ dayIndex, primary, zScore: std === 0 ? 0 : (primary - mean) / std }))
    .filter((row) => Math.abs(row.zScore) >= 2)
    .sort((a, b) => Math.abs(b.zScore) - Math.abs(a.zScore));
}
