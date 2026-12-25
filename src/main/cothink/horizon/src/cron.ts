/**
 * Cron description and analysis.
 *
 * Turns a parsed cron expression into a short human sentence ("Every 15
 * minutes", "Every weekday at 09:00", "Monthly on day 1 at 03:17") so a
 * schedule surface can explain what a routine will do without the user
 * reading the raw expression. Pure over ParsedCron: no clock, no Node.
 *
 * Note: the parser's `wildcard` flag is unreliable for day-of-week (Sunday=7
 * normalizes to 0, so a full `*` yields 7 values against an 8-value range).
 * This module therefore decides "unrestricted" from the actual value coverage
 * of each field, not from the flag.
 */

/* Cron core inline: types, parser, next/prev computation. Extracted verbatim from
 * scheduler.ts 2026-12-12 when the dormant HorizonScheduler poller was archived
 * (full file in D:\SELFIMPULSE\archive\dead-code-2026-12-12\horizon-pollers\);
 * the parser is live (playbooks consumes parseCron/nextCronRun). */

export type CronField = {
  readonly values: readonly number[];
  readonly wildcard: boolean;
};

export interface ParsedCron {
  readonly minute: CronField;
  readonly hour: CronField;
  readonly dayOfMonth: CronField;
  readonly month: CronField;
  readonly dayOfWeek: CronField;
  readonly raw: string;
}

export class CronParseError extends Error {
  constructor(detail: string) {
    super(`invalid cron expression: ${detail}`);
    this.name = "CronParseError";
  }
}

const MONTH_ALIASES: Readonly<Record<string, number>> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const DAY_ALIASES: Readonly<Record<string, number>> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

const RANGES: readonly [number, number][] = [
  [0, 59], // minute
  [0, 23], // hour
  [1, 31], // day of month
  [1, 12], // month
  [0, 7],  // day of week (7 == 0 == Sunday)
];

export function parseCron(raw: string): ParsedCron {
  const normalized = raw.trim().replace(/\s+/gu, " ");
  const parts = normalized.split(" ");
  if (parts.length !== 5) {
    throw new CronParseError(`expected 5 fields, got ${parts.length}`);
  }
  const fields = parts.map((part, index) => parseField(part, index));
  const minute = fields[0]!;
  const hour = fields[1]!;
  const dayOfMonth = fields[2]!;
  const month = fields[3]!;
  const dayOfWeek = fields[4]!;
  return { minute, hour, dayOfMonth, month, dayOfWeek, raw: normalized };
}

function parseField(raw: string, fieldIndex: number): CronField {
  const [min, max] = RANGES[fieldIndex]!;
  const values = new Set<number>();
  let wildcard = false;

  for (const chunk of raw.split(",")) {
    if (chunk.length === 0) {
      throw new CronParseError(`empty list item in field ${fieldIndex + 1}`);
    }
    const [rangePart, stepPart] = chunk.split("/");
    const step = stepPart === undefined ? 1 : parseNumber(stepPart, 1, 59, fieldIndex);
    if (rangePart === "*") {
      if (chunk === "*") {
        wildcard = true;
      }
      for (let value = min; value <= max; value += step) {
        values.add(normalizeDay(value, fieldIndex));
      }
      continue;
    }
    const rangeMatch = /^(\w+)-(\w+)$/u.exec(rangePart!);
    if (rangeMatch !== null) {
      const from = parseAtom(rangeMatch[1]!, fieldIndex);
      const to = parseAtom(rangeMatch[2]!, fieldIndex);
      if (from > to) {
        throw new CronParseError(`descending range in field ${fieldIndex + 1}`);
      }
      for (let value = from; value <= to; value += step) {
        values.add(normalizeDay(value, fieldIndex));
      }
      continue;
    }
    const single = parseAtom(rangePart!, fieldIndex);
    if (stepPart !== undefined && stepPart !== "1") {
      // A single value with a step: treat as value..max/step.
      for (let v = single; v <= max; v += step) {
        values.add(normalizeDay(v, fieldIndex));
      }
      continue;
    }
    values.add(normalizeDay(single, fieldIndex));
  }
  if (values.size === 0) {
    throw new CronParseError(`field ${fieldIndex + 1} matches nothing`);
  }
  return { values: [...values].sort((a, b) => a - b), wildcard: wildcard && values.size === max - min + 1 };
}

function parseAtom(atom: string, fieldIndex: number): number {
  const lowered = atom.toLowerCase();
  if (fieldIndex === 3 && MONTH_ALIASES[lowered] !== undefined) {
    return MONTH_ALIASES[lowered]!;
  }
  if (fieldIndex === 4 && DAY_ALIASES[lowered] !== undefined) {
    return DAY_ALIASES[lowered]!;
  }
  const [min, max] = RANGES[fieldIndex]!;
  return parseNumber(atom, min, max, fieldIndex);
}

function parseNumber(raw: string, min: number, max: number, fieldIndex: number): number {
  if (!/^\d{1,2}$/u.test(raw)) {
    throw new CronParseError(`"${raw}" is not a number in field ${fieldIndex + 1}`);
  }
  const value = Number(raw);
  if (value < min || value > max) {
    throw new CronParseError(`${value} out of range ${min}-${max} in field ${fieldIndex + 1}`);
  }
  return value;
}

function normalizeDay(value: number, fieldIndex: number): number {
  if (fieldIndex === 4 && value === 7) {
    return 0;
  }
  return value;
}

/** Compute the next matching time strictly after `after`. */
export function nextCronRun(parsed: ParsedCron, after: Date): Date {
  // Scan minute-by-minute capped at 2 years; cron semantics make this exact.
  const cursor = new Date(after.getTime() + 60_000);
  cursor.setUTCSeconds(0, 0);
  const limit = new Date(after.getTime() + 2 * 365 * 24 * 3600 * 1000);
  while (cursor <= limit) {
    if (matches(parsed, cursor)) {
      return new Date(cursor.getTime());
    }
    cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
  }
  throw new CronParseError("no matching time within two years");
}

/** Prev matching time strictly before `before` (for missed-run detection). */
export function prevCronRun(parsed: ParsedCron, before: Date): Date | null {
  const cursor = new Date(before.getTime() - 60_000);
  cursor.setUTCSeconds(0, 0);
  const limit = new Date(before.getTime() - 365 * 24 * 3600 * 1000);
  while (cursor >= limit) {
    if (matches(parsed, cursor)) {
      return new Date(cursor.getTime());
    }
    cursor.setUTCMinutes(cursor.getUTCMinutes() - 1);
  }
  return null;
}

function matches(parsed: ParsedCron, at: Date): boolean {
  if (!parsed.minute.values.includes(at.getUTCMinutes())) {
    return false;
  }
  if (!parsed.hour.values.includes(at.getUTCHours())) {
    return false;
  }
  if (!parsed.month.values.includes(at.getUTCMonth() + 1)) {
    return false;
  }
  const dayMatch = parsed.dayOfMonth.values.includes(at.getUTCDate());
  const weekday = at.getUTCDay();
  const weekdayMatch = parsed.dayOfWeek.values.includes(weekday);
  // Standard cron: when both day fields are restricted, OR applies.
  if (!parsed.dayOfMonth.wildcard && !parsed.dayOfWeek.wildcard) {
    return dayMatch || weekdayMatch;
  }
  return dayMatch && weekdayMatch;
}


const WEEKDAY_NAMES: readonly string[] = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const MONTH_NAMES: readonly string[] = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** Distinct value counts of each field's full range. */
const FIELD_SIZE: Readonly<Record<"minute" | "hour" | "dayOfMonth" | "month" | "dayOfWeek", number>> = {
  minute: 60,
  hour: 24,
  dayOfMonth: 31,
  month: 12,
  dayOfWeek: 7
};

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** True when a field covers its entire range (an "unrestricted" field). */
function coversAll(field: CronField, size: number): boolean {
  return field.values.length >= size;
}

/** Detect an arithmetic step (min, min+step, ...) that spans the field, else null. */
function regularStep(field: CronField, min: number, max: number): number | null {
  const values = field.values;
  if (values.length < 2) {
    return null;
  }
  const step = values[1]! - values[0]!;
  if (step <= 1) {
    return null;
  }
  if (values[0] !== min) {
    return null;
  }
  for (let index = 0; index < values.length; index += 1) {
    const expected = min + index * step;
    if (values[index] !== expected || expected > max) {
      return null;
    }
  }
  return step;
}

function joinList(items: readonly string[]): string {
  if (items.length === 0) {
    return "";
  }
  if (items.length === 1) {
    return items[0]!;
  }
  if (items.length === 2) {
    return `${items[0]} and ${items[1]}`;
  }
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

/** "HH:MM" when minute and hour are both single values, else null. */
function describeTime(parsed: ParsedCron): string | null {
  if (parsed.minute.values.length !== 1 || parsed.hour.values.length !== 1) {
    return null;
  }
  return `${pad2(parsed.hour.values[0]!)}:${pad2(parsed.minute.values[0]!)}`;
}

/**
 * Describe a parsed cron expression in plain language. The fallback is the
 * raw expression so the description is never wrong - only less friendly.
 */
export function describeCron(parsed: ParsedCron): string {
  const { minute, hour, dayOfMonth, month, dayOfWeek } = parsed;
  const minuteFull = coversAll(minute, FIELD_SIZE.minute);
  const hourFull = coversAll(hour, FIELD_SIZE.hour);
  const domFull = coversAll(dayOfMonth, FIELD_SIZE.dayOfMonth);
  const monthFull = coversAll(month, FIELD_SIZE.month);
  const dowFull = coversAll(dayOfWeek, FIELD_SIZE.dayOfWeek);

  if (minuteFull && hourFull && domFull && monthFull && dowFull) {
    return "Every minute";
  }

  const time = describeTime(parsed);
  const domRestricted = !domFull;
  const monthRestricted = !monthFull;
  const dowRestricted = !dowFull;

  // Step minutes with every other field open: "Every 15 minutes".
  if (hourFull && domFull && monthFull && dowFull) {
    const step = regularStep(minute, 0, 59);
    if (step !== null) {
      return `Every ${step} minutes`;
    }
  }

  // Step hours with the day fields open: "Every 2 hours at :30".
  if (domFull && monthFull && dowFull) {
    const hourStep = regularStep(hour, 0, 23);
    if (hourStep !== null) {
      const minuteText = minute.values.length === 1 ? ` at :${pad2(minute.values[0]!)}` : "";
      return `Every ${hourStep} hours${minuteText}`;
    }
  }

  // Fixed time on specific weekdays: "Every Monday and Wednesday at 09:00".
  if (time !== null && !domRestricted && dowRestricted && monthFull) {
    const days = dayOfWeek.values.map((day) => WEEKDAY_NAMES[day] ?? String(day));
    return `Every ${joinList(days)} at ${time}`;
  }

  // Fixed time on specific days of the month: "Monthly on day 1 at 03:17".
  if (time !== null && domRestricted && !dowRestricted && monthFull) {
    const days = dayOfMonth.values;
    if (days.length === 1) {
      return `Monthly on day ${days[0]} at ${time}`;
    }
    return `Monthly on days ${joinList(days.map(String))} at ${time}`;
  }

  // Fixed time in specific months.
  if (time !== null && monthRestricted && !dowRestricted && !domRestricted) {
    const months = month.values.map((value) => MONTH_NAMES[value - 1] ?? String(value));
    return `Every day in ${joinList(months)} at ${time}`;
  }

  // Fixed time every day.
  if (time !== null && !domRestricted && !dowRestricted && !monthRestricted) {
    return `Every day at ${time}`;
  }

  return `Cron: ${parsed.raw}`;
}

/** True when the expression matches every minute (always due). */
export function isAlways(parsed: ParsedCron): boolean {
  return (
    coversAll(parsed.minute, FIELD_SIZE.minute) &&
    coversAll(parsed.hour, FIELD_SIZE.hour) &&
    coversAll(parsed.dayOfMonth, FIELD_SIZE.dayOfMonth) &&
    coversAll(parsed.month, FIELD_SIZE.month) &&
    coversAll(parsed.dayOfWeek, FIELD_SIZE.dayOfWeek)
  );
}

/** A short description of when the job next fires, or the plain description on error. */
export function describeNextRun(parsed: ParsedCron, after: Date): string {
  try {
    const next = nextCronRun(parsed, after);
    return `${describeCron(parsed)} · next ${next.toISOString()}`;
  } catch {
    return describeCron(parsed);
  }
}

/** True when the expression fires on a weekend day (Saturday or Sunday). */
export function firesOnWeekend(parsed: ParsedCron): boolean {
  if (coversAll(parsed.dayOfWeek, FIELD_SIZE.dayOfWeek)) {
    return true;
  }
  return parsed.dayOfWeek.values.some((day) => day === 0 || day === 6);
}

/** True when the expression only ever fires on weekdays (Mon-Fri). */
export function weekdaysOnly(parsed: ParsedCron): boolean {
  if (coversAll(parsed.dayOfWeek, FIELD_SIZE.dayOfWeek)) {
    return false;
  }
  return parsed.dayOfWeek.values.every((day) => day >= 1 && day <= 5);
}