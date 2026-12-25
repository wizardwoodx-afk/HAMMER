import type { RunwayItem, WorkstyleSlot, WorkstyleStrategySpec } from '../types';

/** One calendar block already committed for the day. */
export interface AdminSweepHourCalendarBlock {
  readonly startAt: number;
  readonly endAt: number;
  readonly title: string;
}

/** The working-style profile placement reads. */
export interface AdminSweepHourWorkProfile {
  readonly dayStartHour: number;
  readonly dayEndHour: number;
  readonly peakHour: number;
  readonly deepBlockHours: readonly number[];
  readonly meetingHeavyDays: readonly number[];
}

/** Admin Sweep Hour: Concentrates small admin into one hourly sweep so tiny tasks stop scattering across the day. */
export const adminSweepHourStrategy: WorkstyleStrategySpec = {
  id: "admin-sweep-hour",
  name: "Admin Sweep Hour",
  description: "Concentrates small admin into one hourly sweep so tiny tasks stop scattering across the day.",
};

/** The kind of slot this strategy places. */
export const adminSweepHourSlotKind = "admin" as const;

/** Slots below this quality are refused instead of placed. */
export const adminSweepHourQualityFloor = 0.3;

/** Usage note. */
export const adminSweepHourNote: string = "Small tasks are cheap once and expensive every time they interrupt; the sweep is the once.";

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));

/** Worked minutes the item needs, from its spoon cost (25 min floor, 150 min cap). */
export function adminSweepHourDurationMs(item: RunwayItem): number {
  return Math.min(150, Math.max(25, item.spoonCost * 22)) * 60_000;
}

/** Hour of day (UTC-anchored, quarter-hour resolution, deterministic). */
export function adminSweepHourHourOfDay(at: number): number {
  return Math.round(((at / 3_600_000) % 24) * 4) / 4;
}

/** Day index mod 7 (0 = Thursday, epoch-anchored; deterministic). */
export function adminSweepHourWeekday(at: number): number {
  return Math.floor(at / 86_400_000) % 7;
}

/** 0..1 quality of an hour for this strategy’s kind of work. */
export function adminSweepHourScore(startHour: number, workProfile: AdminSweepHourWorkProfile): number {
  const distance = Math.abs(startHour - workProfile.peakHour);
  const base = 1 - Math.min(1, Math.min(distance, 24 - distance) / 12);
  const blocky = startHour >= 9 && startHour <= 15 ? 1 : 0.6;
  const inDay = startHour >= workProfile.dayStartHour && startHour <= workProfile.dayEndHour ? 1 : 0.3;
  return Math.max(0, Math.min(1, base * blocky * inDay));
}

/** Merge the calendar into free windows inside [dayStart, dayEnd). */
export function adminSweepHourFreeWindows(calendar: readonly AdminSweepHourCalendarBlock[], dayStart: number, dayEnd: number): readonly { startAt: number; endAt: number }[] {
  const busy = calendar
    .filter((block) => block.endAt > dayStart && block.startAt < dayEnd)
    .sort((a, b) => a.startAt - b.startAt);
  const windows: { startAt: number; endAt: number }[] = [];
  let cursor = dayStart;
  for (const block of busy) {
    if (block.startAt > cursor) windows.push({ startAt: cursor, endAt: Math.min(block.startAt, dayEnd) });
    cursor = Math.max(cursor, block.endAt);
  }
  if (cursor < dayEnd) windows.push({ startAt: cursor, endAt: dayEnd });
  return windows.filter((window) => window.endAt - window.startAt >= 15 * 60_000);
}

/** Total meeting minutes inside the day window. */
export function adminSweepHourMeetingPressure(calendar: readonly AdminSweepHourCalendarBlock[], dayStart: number, dayEnd: number): number {
  let minutes = 0;
  for (const block of calendar) {
    const overlapStart = Math.max(block.startAt, dayStart);
    const overlapEnd = Math.min(block.endAt, dayEnd);
    if (overlapEnd > overlapStart) minutes += (overlapEnd - overlapStart) / 60_000;
  }
  return Math.round(minutes);
}

/** Refusal slot: quality 0, reason stated, nothing silently squeezed in. */
export function adminSweepHourRefusal(item: RunwayItem, durationMs: number, dayStart: number, windowCount: number, reason: string): WorkstyleSlot {
  return {
    startAt: dayStart + 9 * 3_600_000,
    endAt: dayStart + 9 * 3_600_000 + durationMs,
    kind: adminSweepHourSlotKind,
    quality: 0,
    rationale: 'Refused for ' + item.title + ' (' + reason + '; ' + String(windowCount) + ' window(s) scanned, ' + String(Math.round(durationMs / 60_000)) + ' min needed).',
  };
}

/** Place one item into the day according to this strategy. */
export function adminSweepHourSlotFor(item: RunwayItem, calendar: readonly AdminSweepHourCalendarBlock[], workProfile: AdminSweepHourWorkProfile, dayStart: number): WorkstyleSlot {
  const durationMs = adminSweepHourDurationMs(item);
  const dayEnd = dayStart + 24 * 3_600_000;
  const windows = adminSweepHourFreeWindows(calendar, dayStart, dayEnd);
  let longest: { startAt: number; endAt: number; span: number } | null = null;
  for (const window of windows) {
    const span = window.endAt - window.startAt;
    if (span < durationMs) continue;
    if (longest === null || span > longest.span) longest = { startAt: window.startAt, endAt: window.endAt, span };
  }
  if (longest === null) return adminSweepHourRefusal(item, durationMs, dayStart, windows.length, 'no window long enough to stack into');
  let best: { startAt: number; endAt: number; quality: number } | null = null;
  for (let start = longest.startAt; start + durationMs <= longest.endAt; start += 15 * 60_000) {
    const hour = adminSweepHourHourOfDay(start);
    const quality = adminSweepHourScore(hour, workProfile);
    if (best === null || quality > best.quality) best = { startAt: start, endAt: start + durationMs, quality };
  }
  if (best === null || best.quality < adminSweepHourQualityFloor) return adminSweepHourRefusal(item, durationMs, dayStart, windows.length, 'the longest window still scores below the floor');
  return { startAt: best.startAt, endAt: best.endAt, kind: adminSweepHourSlotKind, quality: Math.round(best.quality * 100) / 100, rationale: 'Stacked into the longest window (' + String(Math.round(longest.span / 60_000)) + ' min) so same-kind items batch with edges.' };
}

/** Prose summary of a placed (or refused) slot. */
export function adminSweepHourDescribe(slot: WorkstyleSlot): string {
  if (slot.quality === 0) return 'Refused slot — ' + slot.rationale;
  const start = new Date(slot.startAt).toISOString().slice(11, 16);
  const end = new Date(slot.endAt).toISOString().slice(11, 16);
  return slot.kind + ' slot ' + start + '-' + end + ' UTC (quality ' + Math.round(slot.quality * 100) + '%): ' + slot.rationale;
}

/** Prose brief of the day’s free windows, for cards and logs. */
export function adminSweepHourWindowsBrief(calendar: readonly AdminSweepHourCalendarBlock[], dayStart: number, dayEnd: number): string {
  const windows = adminSweepHourFreeWindows(calendar, dayStart, dayEnd);
  if (windows.length === 0) return 'No free windows; the day is fully booked.';
  const spans = windows.map((window) => String(Math.round((window.endAt - window.startAt) / 60_000)) + 'min').join(', ');
  return String(windows.length) + ' free window(s): ' + spans + '; meetings take ' + String(adminSweepHourMeetingPressure(calendar, dayStart, dayEnd)) + ' min.';
}

/** Share of the working day held by deep blocks, 0..1. */
export function adminSweepHourDeepShare(workProfile: AdminSweepHourWorkProfile): number {
  const span = Math.max(1, workProfile.dayEndHour - workProfile.dayStartHour);
  const deep = workProfile.deepBlockHours.filter((hour) => hour >= workProfile.dayStartHour && hour <= workProfile.dayEndHour).length;
  return Math.round((deep / span) * 100) / 100;
}

/** Length of a slot in whole minutes. */
export function adminSweepHourSlotMinutes(slot: WorkstyleSlot): number {
  return Math.max(0, Math.round((slot.endAt - slot.startAt) / 60_000));
}

/** Whether a free window can hold the duration without fragmenting it. */
export function adminSweepHourFitsWindow(window: { readonly startAt: number; readonly endAt: number }, durationMs: number): boolean {
  return window.endAt - window.startAt >= durationMs;
}

/** Hourly quality curve across the working day, from day start to day end. */
export function adminSweepHourDayCurve(workProfile: AdminSweepHourWorkProfile): readonly number[] {
  const curve: number[] = [];
  for (let hour = Math.floor(workProfile.dayStartHour); hour <= Math.ceil(workProfile.dayEndHour); hour++) {
    curve.push(Math.round(adminSweepHourScore(hour, workProfile) * 100) / 100);
  }
  return curve;
}

/** The best hour of the working day under this strategy’s score. */
export function adminSweepHourBestHour(workProfile: AdminSweepHourWorkProfile): { hour: number; quality: number } {
  let bestHour = Math.floor(workProfile.dayStartHour);
  let bestQuality = -1;
  for (let hour = Math.floor(workProfile.dayStartHour); hour <= Math.ceil(workProfile.dayEndHour); hour++) {
    const quality = adminSweepHourScore(hour, workProfile);
    if (quality > bestQuality) { bestQuality = quality; bestHour = hour; }
  }
  return { hour: bestHour, quality: Math.round(bestQuality * 100) / 100 };
}

/** Longest contiguous free window in minutes (0 when the day is fully booked). */
export function adminSweepHourLongestFree(calendar: readonly AdminSweepHourCalendarBlock[], dayStart: number, dayEnd: number): number {
  const windows = adminSweepHourFreeWindows(calendar, dayStart, dayEnd);
  const longest = windows.reduce((best, window) => Math.max(best, window.endAt - window.startAt), 0);
  return Math.round(longest / 60_000);
}

/** Place several items into one day without overlap: each placed slot blocks its window. */
export function adminSweepHourPlanDay(items: readonly RunwayItem[], calendar: readonly AdminSweepHourCalendarBlock[], workProfile: AdminSweepHourWorkProfile, dayStart: number): readonly WorkstyleSlot[] {
  const slots: WorkstyleSlot[] = [];
  const blocked: AdminSweepHourCalendarBlock[] = [...calendar];
  for (const item of items) {
    const slot = adminSweepHourSlotFor(item, blocked, workProfile, dayStart);
    slots.push(slot);
    if (slot.quality > 0) blocked.push({ startAt: slot.startAt, endAt: slot.endAt, title: item.title });
  }
  return slots;
}

/** Count placed slots by kind, with the dominant kind named. */
export function adminSweepHourLoadBalance(slots: readonly WorkstyleSlot[]): { deep: number; admin: number; comms: number; rest: number; dominant: 'deep' | 'admin' | 'comms' | 'rest' | 'none' } {
  const counts = { deep: 0, admin: 0, comms: 0, rest: 0 };
  for (const slot of slots) {
    switch (slot.kind) {
      case 'deep':
        counts.deep++;
        break;
      case 'admin':
        counts.admin++;
        break;
      case 'comms':
        counts.comms++;
        break;
      case 'rest':
        counts.rest++;
        break;
    }
  }
  let dominant: 'deep' | 'admin' | 'comms' | 'rest' | 'none' = 'none';
  let bestCount = 0;
  const entries: readonly { kind: 'deep' | 'admin' | 'comms' | 'rest'; count: number }[] = [
    { kind: 'deep', count: counts.deep },
    { kind: 'admin', count: counts.admin },
    { kind: 'comms', count: counts.comms },
    { kind: 'rest', count: counts.rest },
  ];
  for (const entry of entries) {
    if (entry.count > bestCount) { bestCount = entry.count; dominant = entry.kind; }
  }
  return { deep: counts.deep, admin: counts.admin, comms: counts.comms, rest: counts.rest, dominant };
}

/** Prose brief of the work profile this strategy reads. */
export function adminSweepHourProfileBrief(workProfile: AdminSweepHourWorkProfile): string {
  const deepHours = workProfile.deepBlockHours.length === 0 ? '(none)' : workProfile.deepBlockHours.join(', ');
  return 'Day ' + String(workProfile.dayStartHour) + '-' + String(workProfile.dayEndHour) + 'h, peak at ' + String(workProfile.peakHour) + 'h, deep blocks at ' + deepHours + ', meeting-heavy on ' + String(workProfile.meetingHeavyDays.length) + ' day(s).';
}

/** Prose contrast between two slots offered for the same item. */
export function adminSweepHourSlotContrast(chosen: WorkstyleSlot, alternative: WorkstyleSlot): string {
  const gapMinutes = Math.round(Math.abs(chosen.startAt - alternative.startAt) / 60_000);
  const lead = chosen.quality >= alternative.quality ? 'The chosen slot leads by ' : 'The alternative leads by ';
  return lead + String(Math.round(Math.abs(chosen.quality - alternative.quality) * 100)) + ' quality points and ' + String(gapMinutes) + ' minutes; chosen: ' + chosen.rationale;
}

/** Worked example: a day, a calendar, and the slot this strategy picks. */
export const adminSweepHourExample = {
  dayStart: 1_707_868_800_000, // 2024-02-14T00:00:00Z, a Wednesday
  item: { id: 'ex-1', title: 'Draft the monthly report', dueAt: 12, spoonCost: 4, dependsOn: [], scale: 'week', progress: 0.2 } as RunwayItem,
  calendar: [
    { startAt: 1_707_868_800_000 + 9 * 3_600_000, endAt: 1_707_868_800_000 + 10 * 3_600_000, title: 'Weekly sync' },
    { startAt: 1_707_868_800_000 + 13 * 3_600_000, endAt: 1_707_868_800_000 + 14 * 3_600_000, title: "Budget review" },
  ] as readonly AdminSweepHourCalendarBlock[],
  workProfile: { dayStartHour: 8, dayEndHour: 18, peakHour: 10, deepBlockHours: [9, 10, 14], meetingHeavyDays: [1, 3] } as AdminSweepHourWorkProfile,
  note: "Admin Sweep Hour picks its slot from the free windows around the two meetings; Small tasks are cheap once and expensive every time they interrupt; the sweep is the once.",
};

/** Flat export row for notebooks and dashboards. */
export function adminSweepHourExportRow(slot: WorkstyleSlot): Readonly<Record<string, string | number>> {
  return {
    strategy: adminSweepHourStrategy.id,
    kind: slot.kind,
    startAt: slot.startAt,
    endAt: slot.endAt,
    quality: Number(slot.quality.toFixed(4)),
    minutes: adminSweepHourSlotMinutes(slot),
  };
}

//** Quality percentiles of a placed-slot batch: typical day shape under this strategy. */
export function adminSweepHourQualityPercentiles(slots: readonly WorkstyleSlot[]): { p50: number; p90: number; refused: number } {
  const placed = slots.filter((slot) => slot.quality > 0).map((slot) => slot.quality).sort((a, b) => a - b);
  const refused = slots.length - placed.length;
  if (placed.length === 0) return { p50: 0, p90: 0, refused };
  const at = (p: number) => placed[Math.min(placed.length - 1, Math.floor(placed.length * p))];
  return { p50: at(0.5), p90: at(0.9), refused };
}

/** Quality bands across the working day: hours scoring low, mid, and high. */
export function adminSweepHourQualityBands(workProfile: AdminSweepHourWorkProfile): { low: number; mid: number; high: number; bestHour: number } {
  const curve = adminSweepHourDayCurve(workProfile);
  let low = 0;
  let mid = 0;
  let high = 0;
  for (const quality of curve) {
    if (quality < 0.35) low++;
    else if (quality < 0.7) mid++;
    else high++;
  }
  return { low, mid, high, bestHour: adminSweepHourBestHour(workProfile).hour };
}

/** Slot verdict prose: accepted or refused, with the quality read for humans. */
export function adminSweepHourSlotVerdict(slot: WorkstyleSlot): string {
  if (slot.quality === 0) return 'Refused: ' + slot.rationale;
  const band = slot.quality >= 0.7 ? 'strong' : slot.quality >= 0.4 ? 'workable' : 'weak';
  return 'Placed a ' + band + ' slot (quality ' + Math.round(slot.quality * 100) + '%): ' + slot.rationale;
}
