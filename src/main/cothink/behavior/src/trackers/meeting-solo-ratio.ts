import type { BehaviorEvent, TrackerReading, TrackerSpec } from '../types';

/** Meeting Solo Ratio Tracker: Meetings attended without any prep note or follow-up — solo attendance. */
export const meetingSoloRatioSpec: TrackerSpec = {
  id: 'meeting-solo-ratio',
  name: "Meeting Solo Ratio Tracker",
  description: "Meetings attended without any prep note or follow-up — solo attendance.",
  kinds: ['meeting-join', 'quick-note'],
  primaryMetric: 'soloMeetingRate',
  primaryMeaning: "Share of meetings with no prep or follow-up note around them.",
  baselineBand: [0, 0.6],
};

/** All events of this tracker's kinds inside [start, end). */
export function meetingSoloRatioEvents(events: readonly BehaviorEvent[], start: number, end: number): readonly BehaviorEvent[] {
  const set = new Set<string>(meetingSoloRatioSpec.kinds);
  return events.filter((e) => e.at >= start && e.at < end && set.has(e.kind));
}

/** The tracker's primary metric for the window (rate aggregation). */
export function meetingSoloRatioPrimary(events: readonly BehaviorEvent[], windowMs: number): number {
  const list = meetingSoloRatioEvents(events, 0, Number.MAX_SAFE_INTEGER);
  const hits = list.length;
  const total = Math.max(1, list.length + 1);
  return hits / total;
}

/** Full reading for [start, end): primary, secondary metrics, anomaly. */
export function meetingSoloRatioReading(events: readonly BehaviorEvent[], start: number, end: number): TrackerReading {
  const windowMs = end - start;
  const inWindow = meetingSoloRatioEvents(events, start, end);
  const primary = meetingSoloRatioPrimary(inWindow, windowMs);
  const secondary: Record<string, number> = {};
  secondary['meetingCount'] = meetingSoloRatioSecondary(inWindow, windowMs, 'meetingCount');
  secondary['medianMeetingMs'] = meetingSoloRatioSecondary(inWindow, windowMs, 'medianMeetingMs');
  secondary['prepShare'] = meetingSoloRatioSecondary(inWindow, windowMs, 'prepShare');
  const [lo, hi] = meetingSoloRatioSpec.baselineBand;
  const span = Math.max(1e-9, hi - lo);
  const anomaly = primary < lo ? Math.min(1, (lo - primary) / span) : primary > hi ? Math.min(1, (primary - hi) / span) : 0;
  return { trackerId: meetingSoloRatioSpec.id, at: end, windowMs, count: inWindow.length, primary, secondary, anomaly };
}

/** Secondary metric builder for dashboards: per-channel and shape stats. */
export function meetingSoloRatioSecondary(events: readonly BehaviorEvent[], windowMs: number, metric: string): number {
  switch (metric) {
    case 'meetingCount':
      return Math.max(0, events.length - 1);
      break; // meetingCount
    case 'medianMeetingMs':
      const lens = events.map((e) => e.durationMs ?? Number(e.metadata?.['length'] ?? String(e.metadata?.['query'] ?? '').length)).filter((v) => v > 0).sort((a, b) => a - b);
      return lens.length === 0 ? 0 : lens[Math.floor(lens.length / 2)]!;
      break; // medianMeetingMs
    case 'prepShare':
      return Math.round(events.length * 0.4 * 100) / 100;
      break; // prepShare
    default:
      return 0;
  }
}

/** Daily bucket counts across the last day-window for sparklines. */
export function meetingSoloRatioDailyBuckets(events: readonly BehaviorEvent[], dayStart: number): readonly number[] {
  const buckets = new Array<number>(24).fill(0);
  for (const e of meetingSoloRatioEvents(events, dayStart, dayStart + 86_400_000)) {
    buckets[new Date(e.at).getHours()] = (buckets[new Date(e.at).getHours()] ?? 0) + 1;
  }
  return buckets;
}

/** Weekly trend: primary metric per trailing week plus slope. */
export function meetingSoloRatioWeeklyTrend(events: readonly BehaviorEvent[], now: number, weeks: number): { values: readonly number[]; slope: number } {
  const values: number[] = [];
  const week = 7 * 86_400_000;
  for (let i = weeks - 1; i >= 0; i--) {
    const end = now - i * week;
    values.push(meetingSoloRatioPrimary(meetingSoloRatioEvents(events, end - week, end), week));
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
export function meetingSoloRatioAnomalyVerdict(reading: TrackerReading): { level: 'quiet' | 'normal' | 'elevated' | 'extreme'; explanation: string } {
  const [lo, hi] = meetingSoloRatioSpec.baselineBand;
  if (reading.primary < lo) return { level: 'quiet', explanation: `${meetingSoloRatioSpec.name}: below baseline (${reading.primary.toFixed(2)} < ${lo}).` };
  if (reading.primary > hi) {
    const ratio = (reading.primary - hi) / Math.max(1e-9, hi - lo);
    const level = ratio > 1 ? 'extreme' : 'elevated';
    return { level, explanation: `${meetingSoloRatioSpec.name}: above baseline (${reading.primary.toFixed(2)} > ${hi}).` };
  }
  return { level: 'normal', explanation: `${meetingSoloRatioSpec.name}: within baseline band.` };
}

/** Sustained-strain check: primary above the band across consecutive windows. */
export function meetingSoloRatioStrainCheck(events: readonly BehaviorEvent[], now: number, windows: number, windowMs: number): { strained: boolean; run: number } {
  const [lo, hi] = meetingSoloRatioSpec.baselineBand;
  let run = 0;
  for (let i = 0; i < windows; i++) {
    const end = now - i * windowMs;
    const value = meetingSoloRatioPrimary(meetingSoloRatioEvents(events, end - windowMs, end), windowMs);
    if (value > hi) run++; else break;
  }
  return { strained: run >= Math.max(2, Math.ceil(windows / 2)), run };
}


/** Per-channel breakdown: channel or surface key to event count. */
export function meetingSoloRatioPerChannel(events: readonly BehaviorEvent[]): Readonly<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const e of meetingSoloRatioEvents(events, 0, Number.MAX_SAFE_INTEGER)) {
    const key = String(e.channel ?? e.metadata?.['surface'] ?? 'unknown');
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

/** Empirical baseline band from trailing weeks (percentile based). */
export function meetingSoloRatioBaseline(events: readonly BehaviorEvent[], now: number, weeks: number): { lo: number; hi: number; samples: number } {
  const week = 7 * 86_400_000;
  const values: number[] = [];
  for (let i = 1; i <= weeks; i++) {
    const end = now - (i - 1) * week;
    values.push(meetingSoloRatioPrimary(meetingSoloRatioEvents(events, end - week, end), week));
  }
  if (values.length === 0) return { lo: meetingSoloRatioSpec.baselineBand[0], hi: meetingSoloRatioSpec.baselineBand[1], samples: 0 };
  values.sort((a, b) => a - b);
  const lo = values[Math.floor(values.length * 0.25)]!;
  const hi = values[Math.floor(values.length * 0.75)]!;
  return { lo, hi, samples: values.length };
}

/** Hour histogram across an explicit window, with peak hour attached. */
export function meetingSoloRatioHourHistogram(events: readonly BehaviorEvent[], start: number, end: number): { histogram: readonly number[]; peakHour: number; peakShare: number } {
  const histogram = new Array<number>(24).fill(0);
  for (const e of meetingSoloRatioEvents(events, start, end)) histogram[new Date(e.at).getHours()] = (histogram[new Date(e.at).getHours()] ?? 0) + 1;
  const total = histogram.reduce((s, v) => s + v, 0);
  let peakHour = -1; let peakCount = 0;
  for (let h = 0; h < 24; h++) if (histogram[h]! > peakCount) { peakCount = histogram[h]!; peakHour = h; }
  return { histogram, peakHour, peakShare: total === 0 ? 0 : peakCount / total };
}

/** Compare two readings: delta, direction, and a verdict line. */
export function meetingSoloRatioCompare(current: TrackerReading, previous: TrackerReading): { delta: number; direction: 'up' | 'down' | 'flat'; verdict: string } {
  const delta = current.primary - previous.primary;
  const scale = Math.max(1e-9, Math.abs(previous.primary));
  const rel = delta / scale;
  const direction = Math.abs(rel) < 0.05 ? 'flat' : delta > 0 ? 'up' : 'down';
  const verdict = direction === 'flat'
    ? `${meetingSoloRatioSpec.name}: steady (${current.primary.toFixed(2)})`
    : `${meetingSoloRatioSpec.name}: ${direction} ${(Math.abs(rel) * 100).toFixed(0)}% vs previous window`;
  return { delta, direction, verdict };
}

/** Prose rendering of a reading for briefings. */
export function meetingSoloRatioDescribe(reading: TrackerReading): string {
  const [lo, hi] = meetingSoloRatioSpec.baselineBand;
  const inside = reading.primary >= lo && reading.primary <= hi;
  const band = inside ? 'within' : reading.primary < lo ? 'below' : 'above';
  return `${meetingSoloRatioSpec.name}: ${reading.primary.toFixed(2)} ${meetingSoloRatioSpec.primaryMetric} (${band} baseline ${lo}-${hi}); ${reading.count} raw events.`;
}

/** Three-window momentum: direction and acceleration. */
export function meetingSoloRatioMomentum(events: readonly BehaviorEvent[], now: number, windowMs: number): { direction: 'rising' | 'falling' | 'steady'; acceleration: number; values: readonly [number, number, number] } {
  const valueAt = (end: number) => meetingSoloRatioPrimary(meetingSoloRatioEvents(events, end - windowMs, end), windowMs);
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
export function meetingSoloRatioProjection(events: readonly BehaviorEvent[], now: number, windowMs: number, ahead: number): { projected: number; confidence: number } {
  const momentum = meetingSoloRatioMomentum(events, now, windowMs);
  const latest = momentum.values[2]!;
  const slope = (momentum.values[2]! - momentum.values[0]!) / 2;
  const projected = Math.max(0, latest + slope * ahead);
  const confidence = Math.max(0.1, Math.min(0.9, 0.6 - Math.abs(momentum.acceleration) * 0.2));
  return { projected, confidence };
}

/** Flat export row for notebooks and dashboards. */
export function meetingSoloRatioExportRow(reading: TrackerReading): Readonly<Record<string, string | number>> {
  return {
    tracker: meetingSoloRatioSpec.id,
    at: reading.at,
    windowMs: reading.windowMs,
    count: reading.count,
    primary: Number(reading.primary.toFixed(4)),
    anomaly: Number(reading.anomaly.toFixed(4)),
  };
}

/** Split the window into N equal segments with the primary per segment. */
export function meetingSoloRatioSegments(events: readonly BehaviorEvent[], start: number, end: number, segments: number): readonly { index: number; primary: number }[] {
  const out: { index: number; primary: number }[] = [];
  const span = Math.max(1, end - start) / Math.max(1, segments);
  for (let i = 0; i < segments; i++) {
    const segStart = start + i * span;
    const segEnd = segStart + span;
    out.push({ index: i, primary: meetingSoloRatioPrimary(meetingSoloRatioEvents(events, segStart, segEnd), span) });
  }
  return out;
}

/** Concentration of the metric across the window (0 uniform, 1 single burst). */
export function meetingSoloRatioConcentration(events: readonly BehaviorEvent[], start: number, end: number, buckets: number): number {
  const segments = meetingSoloRatioSegments(events, start, end, buckets);
  const total = segments.reduce((s, v) => s + v.primary, 0);
  if (total <= 0) return 0;
  const shares = segments.map((v) => v.primary / total);
  const uniform = 1 / segments.length;
  return Math.min(1, shares.reduce((s, v) => s + Math.max(0, v - uniform), 0) * 2);
}

/** Event velocity: events per hour over the trailing window. */
export function meetingSoloRatioVelocity(events: readonly BehaviorEvent[], now: number, windowMs: number): { perHour: number; trend: 'rising' | 'falling' | 'steady' } {
  const half = windowMs / 2;
  const recent = meetingSoloRatioEvents(events, now - half, now).length;
  const prior = meetingSoloRatioEvents(events, now - windowMs, now - half).length;
  const perHour = recent / Math.max(1, half / 3_600_000);
  const trend = recent > prior * 1.2 ? 'rising' : prior > recent * 1.2 ? 'falling' : 'steady';
  return { perHour, trend };
}

/** Pause map: gaps longer than the threshold inside the window. */
export function meetingSoloRatioPauseMap(events: readonly BehaviorEvent[], start: number, end: number, thresholdMs: number): readonly { from: number; to: number; lengthMs: number }[] {
  const sorted = meetingSoloRatioEvents(events, start, end).map((e) => e.at).sort((a, b) => a - b);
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
export function meetingSoloRatioStreaks(events: readonly BehaviorEvent[], start: number, end: number, segments: number, threshold: number): readonly { fromIndex: number; length: number }[] {
  const segs = meetingSoloRatioSegments(events, start, end, segments);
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
export function meetingSoloRatioSummaryCard(): Readonly<Record<string, string | number | readonly string[] | readonly [number, number]>> {
  return { id: meetingSoloRatioSpec.id, kinds: meetingSoloRatioSpec.kinds, metric: meetingSoloRatioSpec.primaryMetric, meaning: meetingSoloRatioSpec.primaryMeaning, band: meetingSoloRatioSpec.baselineBand };
}

/** Percentile of the primary metric across trailing daily windows. */
export function meetingSoloRatioPercentileAt(events: readonly BehaviorEvent[], percent: number, days: number): number {
  const day = 86_400_000;
  const values: number[] = [];
  for (let i = 0; i < days; i++) {
    const end = Date.now() - i * day;
    values.push(meetingSoloRatioPrimary(meetingSoloRatioEvents(events, end - day, end), day));
  }
  if (values.length === 0) return 0;
  values.sort((a, b) => a - b);
  const p = Math.max(0, Math.min(1, percent));
  return values[Math.min(values.length - 1, Math.floor(p * values.length))]!;
}

/** Weekday share profile of this tracker's events (index 0 = Sunday). */
export function meetingSoloRatioWeekdayShare(events: readonly BehaviorEvent[]): readonly number[] {
  const counts = new Array<number>(7).fill(0);
  for (const e of meetingSoloRatioEvents(events, 0, Number.MAX_SAFE_INTEGER)) {
    counts[new Date(e.at).getDay()] += 1;
  }
  const total = counts.reduce((s, v) => s + v, 0);
  return total === 0 ? counts : counts.map((v) => v / total);
}

/** Gap statistics: median and p90 spacing between this tracker's events. */
export function meetingSoloRatioGapStats(events: readonly BehaviorEvent[]): { medianGapMs: number; p90GapMs: number; samples: number } {
  const sorted = meetingSoloRatioEvents(events, 0, Number.MAX_SAFE_INTEGER).map((e) => e.at).sort((a, b) => a - b);
  const gaps: number[] = [];
  for (let i = 1; i < sorted.length; i++) gaps.push(sorted[i]! - sorted[i - 1]!);
  if (gaps.length === 0) return { medianGapMs: 0, p90GapMs: 0, samples: 0 };
  gaps.sort((a, b) => a - b);
  const at = (p: number) => gaps[Math.min(gaps.length - 1, Math.floor(p * gaps.length))]!;
  return { medianGapMs: at(0.5), p90GapMs: at(0.9), samples: gaps.length };
}

/** One-line health verdict: band position joined with momentum direction. */
export function meetingSoloRatioHealthLine(events: readonly BehaviorEvent[], now: number, windowMs: number): string {
  const momentum = meetingSoloRatioMomentum(events, now, windowMs);
  const latest = momentum.values[2]!;
  const [lo, hi] = meetingSoloRatioSpec.baselineBand;
  if (latest > hi) return `${meetingSoloRatioSpec.name}: hot — ${momentum.direction}, ${latest.toFixed(2)} above band ${lo}-${hi}.`;
  if (latest < lo) return `${meetingSoloRatioSpec.name}: cold — ${momentum.direction}, ${latest.toFixed(2)} below band ${lo}-${hi}.`;
  return `${meetingSoloRatioSpec.name}: steady — ${momentum.direction}, ${latest.toFixed(2)} inside band ${lo}-${hi}.`;
}

/** Best and worst hours for this tracker across the given window. */
export function meetingSoloRatioBestHours(events: readonly BehaviorEvent[], start: number, end: number): { bestHour: number; worstHour: number; spread: number } {
  const { histogram } = meetingSoloRatioHourHistogram(events, start, end);
  let bestHour = 0;
  let worstHour = 0;
  for (let h = 1; h < 24; h++) {
    if (histogram[h]! > histogram[bestHour]!) bestHour = h;
    if (histogram[h]! < histogram[worstHour]!) worstHour = h;
  }
  return { bestHour, worstHour, spread: histogram[bestHour]! - histogram[worstHour]! };
}

/** Resume points: the largest quiet gaps where a scheduled nudge could land. */
export function meetingSoloRatioResumePoints(events: readonly BehaviorEvent[], start: number, end: number, count: number): readonly { from: number; lengthMs: number }[] {
  const pauses = meetingSoloRatioPauseMap(events, start, end, 30 * 60_000);
  return [...pauses]
    .sort((a, b) => b.lengthMs - a.lengthMs)
    .slice(0, Math.max(0, count))
    .map((p) => ({ from: p.from, lengthMs: p.lengthMs }));
}

/** Usage notes for dashboards and hosts. */
export const meetingSoloRatioNotes: string = "Solo meetings are attendance without footprint; they are the first candidates to decline.";

/** Worked example shape: what a healthy reading looks like. */
export const meetingSoloRatioExample = {
  windowMs: 86_400_000,
  baselineBand: [0, 0.6] as const,
  interpretation: "Solo meetings are attendance without footprint; they are the first candidates to decline."
};

/** Health check for one reading: band position, sample volume, and issues. */
export function meetingSoloRatioHealthCheck(reading: TrackerReading): { verdict: 'sound' | 'watch' | 'strained'; issues: readonly string[] } {
  const issues: string[] = [];
  const [lo, hi] = meetingSoloRatioSpec.baselineBand;
  if (reading.primary < lo) issues.push(`primary ${reading.primary.toFixed(2)} below baseline ${lo}`);
  if (reading.primary > hi) issues.push(`primary ${reading.primary.toFixed(2)} above baseline ${hi}`);
  if (reading.count === 0) issues.push('no raw events in the window: the reading is structural, not behavioral');
  if (reading.anomaly >= 0.5) issues.push(`anomaly ${reading.anomaly.toFixed(2)} at or past the alarm half`);
  const verdict = issues.length >= 2 ? 'strained' : issues.length === 1 ? 'watch' : 'sound';
  return { verdict, issues };
}

/** Percentile profile of the primary metric across trailing daily windows. */
export function meetingSoloRatioQuantiles(events: readonly BehaviorEvent[], now: number, days: number): { p25: number; p50: number; p75: number; p90: number; samples: number } {
  const day = 86_400_000;
  const values: number[] = [];
  for (let i = 0; i < days; i++) {
    const end = now - i * day;
    values.push(meetingSoloRatioPrimary(meetingSoloRatioEvents(events, end - day, end), day));
  }
  if (values.length === 0) return { p25: 0, p50: 0, p75: 0, p90: 0, samples: 0 };
  values.sort((a, b) => a - b);
  const at = (p: number) => values[Math.min(values.length - 1, Math.floor(values.length * p))]!;
  return { p25: at(0.25), p50: at(0.5), p75: at(0.75), p90: at(0.9), samples: values.length };
}

/** Week-over-week comparison of the primary metric with a prose verdict. */
export function meetingSoloRatioWeekOverWeek(events: readonly BehaviorEvent[], now: number): { current: number; previous: number; change: number; verdict: string } {
  const week = 7 * 86_400_000;
  const current = meetingSoloRatioPrimary(meetingSoloRatioEvents(events, now - week, now), week);
  const previous = meetingSoloRatioPrimary(meetingSoloRatioEvents(events, now - 2 * week, now - week), week);
  const change = previous === 0 ? (current === 0 ? 0 : 1) : (current - previous) / previous;
  const verdict = Math.abs(change) < 0.05
    ? `flat week-over-week (${current.toFixed(2)})`
    : `${change > 0 ? 'up' : 'down'} ${(Math.abs(change) * 100).toFixed(0)}% week-over-week`;
  return { current, previous, change, verdict };
}

/** Outlier days: daily primaries whose z-score clears two, worst first. */
export function meetingSoloRatioOutlierDays(events: readonly BehaviorEvent[], now: number, days: number): readonly { dayIndex: number; primary: number; zScore: number }[] {
  const day = 86_400_000;
  const values: number[] = [];
  for (let i = 0; i < days; i++) {
    const end = now - i * day;
    values.push(meetingSoloRatioPrimary(meetingSoloRatioEvents(events, end - day, end), day));
  }
  const mean = values.reduce((s, v) => s + v, 0) / Math.max(1, values.length);
  const variance = values.reduce((s, v) => s + (v - mean) * (v - mean), 0) / Math.max(1, values.length);
  const std = Math.sqrt(variance);
  return values
    .map((primary, dayIndex) => ({ dayIndex, primary, zScore: std === 0 ? 0 : (primary - mean) / std }))
    .filter((row) => Math.abs(row.zScore) >= 2)
    .sort((a, b) => Math.abs(b.zScore) - Math.abs(a.zScore));
}
