// Six-field cron parser and next-fire calculator (UTC).

/**
 * The dialect is the standard six-field form with seconds:
 * second, minute, hour, day-of-month, month, day-of-week. Field syntax
 * supports `*`, `?` (dom/dow), ranges, steps and comma lists; month and weekday
 * names are accepted. All calculations are UTC because the engine stores epoch
 * milliseconds and local timezones are a presentation concern.
 */

/** Boolean masks per field; null means unconstrained (dom/dow `?` or `*`). */
export interface CronFields {
  readonly seconds: readonly boolean[];
  readonly minutes: readonly boolean[];
  readonly hours: readonly boolean[];
  readonly dom: readonly boolean[] | null;
  readonly months: readonly boolean[];
  readonly dow: readonly boolean[] | null;
}

/** A parsed expression with its masks and human summary. */
export interface ParsedCron {
  readonly expression: string;
  readonly fields: CronFields;
  readonly summary: string;
}

const MONTH_NAMES: readonly string[] = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DOW_NAMES: readonly string[] = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const MS_PER_DAY = 86_400_000;

/** Parse error with a precise message. */
class CronParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CronParseError';
  }
}

interface FieldRange {
  readonly min: number;
  readonly max: number;
  readonly names: readonly string[] | null;
}

const FIELD_RANGES: readonly FieldRange[] = [
  { min: 0, max: 59, names: null },
  { min: 0, max: 59, names: null },
  { min: 0, max: 23, names: null },
  { min: 1, max: 31, names: null },
  { min: 1, max: 12, names: MONTH_NAMES },
  { min: 0, max: 6, names: DOW_NAMES },
];

function resolveAtom(atom: string, range: FieldRange): number {
  const upper = atom.toUpperCase();
  if (range.names !== null) {
    const nameIndex = range.names.indexOf(upper);
    if (nameIndex !== -1) return range.min + nameIndex;
  }
  if (!/^\d{1,2}$/.test(atom)) throw new CronParseError(`'${atom}' is not a valid number or name`);
  const value = Number.parseInt(atom, 10);
  if (value < range.min || value > range.max) throw new CronParseError(`value ${value} outside [${range.min}, ${range.max}]`);
  if (range.names === DOW_NAMES && value === 7) return 0;
  return value;
}

function fill(value: boolean, size: number): boolean[] {
  const out: boolean[] = [];
  for (let i = 0; i < size; i += 1) out.push(value);
  return out;
}

function parseField(raw: string, fieldIndex: number): readonly boolean[] | null {
  const range = FIELD_RANGES[fieldIndex];
  if (range === undefined) return null;
  const size = range.max - range.min + 1;
  const isDayField = fieldIndex === 3 || fieldIndex === 5;
  if (raw === '*' || (raw === '?' && isDayField)) {
    return isDayField ? null : fill(true, size);
  }
  if (raw === '?' && !isDayField) {
    throw new CronParseError(`'?' is only valid in day-of-month and day-of-week`);
  }
  const mask: boolean[] = fill(false, size);
  const parts = raw.split(',');
  if (parts.length > 24) throw new CronParseError('field has too many list entries');
  for (const part of parts) {
    if (part.length === 0) throw new CronParseError('empty list entry');
    const stepSplit = part.split('/');
    if (stepSplit.length > 2) throw new CronParseError(`'${part}' has multiple steps`);
    const stepText = stepSplit.length === 2 ? (stepSplit[1] ?? '') : '1';
    if (!/^\d{1,2}$/.test(stepText)) throw new CronParseError(`step '${stepText}' is not a number`);
    const step = Number.parseInt(stepText, 10);
    if (step < 1) throw new CronParseError('step must be ≥ 1');
    const spanText = stepSplit[0] ?? '';
    let fromValue: number;
    let toValue: number;
    if (spanText === '*') {
      fromValue = range.min;
      toValue = range.max;
    } else if (spanText.includes('-')) {
      const boundSplit = spanText.split('-');
      if (boundSplit.length !== 2) throw new CronParseError(`range '${spanText}' is malformed`);
      fromValue = resolveAtom(boundSplit[0] ?? '', range);
      toValue = resolveAtom(boundSplit[1] ?? '', range);
      if (toValue < fromValue) throw new CronParseError(`range '${spanText}' is descending`);
    } else {
      fromValue = resolveAtom(spanText, range);
      toValue = fromValue;
    }
    for (let value = fromValue; value <= toValue; value += step) {
      const index = value - range.min;
      if (index < 0 || index >= size) throw new CronParseError(`value ${value} outside field range`);
      mask[index] = true;
    }
  }
  return mask;
}

function requireField(mask: readonly boolean[] | null, label: string): readonly boolean[] {
  if (mask === null) throw new CronParseError(`${label} field cannot be unconstrained`);
  return mask;
}

/** Parse a six-field cron expression. Throws CronParseError on bad input. */
export function parseCronExpression(expression: string): ParsedCron {
  if (typeof expression !== 'string') throw new CronParseError('cron expression must be a string');
  const trimmed = expression.trim().replace(/\s+/g, ' ');
  if (trimmed.length === 0) throw new CronParseError('cron expression is empty');
  if (trimmed.length > 120) throw new CronParseError('cron expression too long');
  const fields = trimmed.split(' ');
  if (fields.length !== 6) {
    throw new CronParseError(`expected 6 fields (sec min hour dom mon dow), found ${fields.length}`);
  }
  const seconds = requireField(parseField(fields[0] ?? '', 0), 'second');
  const minutes = requireField(parseField(fields[1] ?? '', 1), 'minute');
  const hours = requireField(parseField(fields[2] ?? '', 2), 'hour');
  const dom = parseField(fields[3] ?? '', 3);
  const months = requireField(parseField(fields[4] ?? '', 4), 'month');
  const dow = parseField(fields[5] ?? '', 5);
  if (!seconds.includes(true) || !minutes.includes(true) || !hours.includes(true) || !months.includes(true)) {
    throw new CronParseError('expression never matches (a required field is empty)');
  }
  if (dom !== null && !dom.includes(true) && dow !== null && !dow.includes(true)) {
    throw new CronParseError('neither day-of-month nor day-of-week ever matches');
  }
  const parsed: ParsedCron = {
    expression: trimmed,
    fields: { seconds, minutes, hours, dom, months, dow },
    summary: '',
  };
  return { ...parsed, summary: describeCron(parsed) };
}

/** Validate without keeping the parse; an issue message or null. */
export function validateCronExpression(expression: string): string | null {
  try {
    parseCronExpression(expression);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'invalid cron expression';
  }
}

/* -------------------------------------------------------------------------- */
/* Next-fire calculation                                                      */
/* -------------------------------------------------------------------------- */

function utcDow(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function dayMatches(fields: CronFields, year: number, month: number, day: number): boolean {
  if (fields.months[month - 1] !== true) return false;
  const domMask = fields.dom;
  const dowMask = fields.dow;
  const domRestricted = domMask !== null;
  const dowRestricted = dowMask !== null;
  const domOk = !domRestricted || domMask[day - 1] === true;
  const dowOk = !dowRestricted || dowMask[utcDow(year, month, day)] === true;
  if (domRestricted && dowRestricted) return domOk || dowOk;
  return domOk && dowOk;
}

/** Find the next fire strictly after `fromMs`, or null past the horizon. */
export function nextCronFire(parsed: ParsedCron, fromMs: number, horizonDays: number): number | null {
  const fields = parsed.fields;
  let cursor = Math.floor((fromMs + 1000) / 1000) * 1000;
  const horizon = fromMs + horizonDays * MS_PER_DAY;
  let year = new Date(cursor).getUTCFullYear();
  let month = new Date(cursor).getUTCMonth() + 1;
  let day = new Date(cursor).getUTCDate();
  for (let daysScanned = 0; daysScanned <= horizonDays && cursor <= horizon; daysScanned += 1) {
    if (dayMatches(fields, year, month, day)) {
      const fire = nextTimeOfDay(fields, cursor, year, month, day);
      if (fire !== null) return fire;
    }
    const nextDay = new Date(Date.UTC(year, month - 1, day + 1, 0, 0, 0));
    cursor = nextDay.getTime();
    year = nextDay.getUTCFullYear();
    month = nextDay.getUTCMonth() + 1;
    day = nextDay.getUTCDate();
  }
  return null;
}

function nextTimeOfDay(fields: CronFields, cursor: number, year: number, month: number, day: number): number | null {
  const at = new Date(cursor);
  const curH = at.getUTCHours();
  const curM = at.getUTCMinutes();
  const curS = at.getUTCSeconds();
  for (let h = curH; h < 24; h += 1) {
    if (fields.hours[h] !== true) continue;
    for (let m = h === curH ? curM : 0; m < 60; m += 1) {
      if (fields.minutes[m] !== true) continue;
      for (let s = h === curH && m === curM ? curS : 0; s < 60; s += 1) {
        if (fields.seconds[s] !== true) continue;
        return Date.UTC(year, month - 1, day, h, m, s);
      }
    }
  }
  return null;
}

/** Next N fires after `fromMs` for forecast surfaces. */
export function nextCronFires(parsed: ParsedCron, fromMs: number, horizonDays: number, limit: number): readonly number[] {
  const out: number[] = [];
  let cursor = fromMs;
  for (let i = 0; i < limit; i += 1) {
    const next = nextCronFire(parsed, cursor, horizonDays);
    if (next === null) break;
    out.push(next);
    cursor = next;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Description                                                                */
/* -------------------------------------------------------------------------- */

/** Human summary, e.g. "At 09:30:00, every day". */
export function describeCron(parsed: ParsedCron): string {
  const fields = parsed.fields;
  const times = describeTimeMask(fields.hours, fields.minutes, fields.seconds);
  const datePart = describeDateMask(fields);
  return `${times}${datePart.length > 0 ? `, ${datePart}` : ''}`;
}

function describeTimeMask(hours: readonly boolean[], minutes: readonly boolean[], seconds: readonly boolean[]): string {
  const hourList = maskValues(hours);
  const minuteList = maskValues(minutes);
  const secondList = maskValues(seconds);
  if (hourList.length === 24 && minuteList.length === 60 && secondList.length === 60) return 'Every second';
  if (secondList.length === 60) {
    if (minuteList.length === 60) return `Every hour at minute ${hourList[0] ?? 0}`;
    return `Hourly at :${pad(minuteList[0])}`;
  }
  const hh = pad(hourList[0]);
  const mm = pad(minuteList[0]);
  const ss = pad(secondList[0]);
  const everyMinute = minuteList.length === 60;
  const everySecond = secondList.length === 60;
  if (everyMinute && everySecond) return `Every minute of ${hh}:00`;
  if (everySecond) return `At ${hh}:${mm}, every second`;
  return `At ${hh}:${mm}:${ss}`;
}

function describeDateMask(fields: CronFields): string {
  const monthList = maskValues(fields.months);
  const allMonths = monthList.length === 12;
  if (fields.dom === null && fields.dow === null && allMonths) return 'every day';
  const monthLabel = allMonths ? '' : `in ${monthList.map((m) => MONTH_NAMES[m - 1]).join(',')}`;
  if (fields.dom !== null) {
    const domList = maskValues(fields.dom).map((d) => String(d + 1));
    return `day ${domList.join(',')} ${monthLabel}`.trim();
  }
  if (fields.dow !== null) {
    const dowList = maskValues(fields.dow).map((d) => DOW_NAMES[d]);
    return `on ${dowList.join(',')} ${monthLabel}`.trim();
  }
  return monthLabel;
}

function maskValues(mask: readonly boolean[] | null): readonly number[] {
  if (mask === null) return [];
  const values: number[] = [];
  for (let i = 0; i < mask.length; i += 1) if (mask[i]) values.push(i);
  return values;
}

function pad(value: number | undefined): string {
  return String(value ?? 0).padStart(2, '0');
}

/** Advance a schedule cursor; returns the next due instant or null. */
export function advanceCronSchedule(expression: string, lastDue: number, horizonDays: number): { readonly next: number | null; readonly summary: string } {
  try {
    const parsed = parseCronExpression(expression);
    return { next: nextCronFire(parsed, lastDue, horizonDays), summary: parsed.summary };
  } catch (error) {
    return { next: null, summary: error instanceof Error ? error.message : 'invalid cron' };
  }
}
