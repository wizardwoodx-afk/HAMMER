/**
 * Timezone handling for the calendar connector: wall-time ↔ instant
 * conversion for named IANA zones WITHOUT a full tz database — offsets are
 * derived at runtime from `Intl.DateTimeFormat` formatToParts (the standard
 * trick), which handles DST transitions because we can ask the runtime for
 * the offset at any instant. Includes a small local cache since conversions
 * during RRULE expansion are hot.
 */

/** A wall-clock timestamp in a named zone. */
export interface ZonedDateTime {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number;
  minute: number;
  second: number;
  timeZone: string;
}

/** UTC offset (ms east of Greenwich) of `timeZone` AT the given instant. */
export function tzOffsetMsAt(timeZone: string, atMs: number): number {
  const dtf = getFormatter(timeZone);
  const parts = dtf.formatToParts(new Date(atMs));
  const asUTC = Date.UTC(
    num(parts, 'year'),
    num(parts, 'month') - 1,
    num(parts, 'day'),
    num(parts, 'hour'),
    num(parts, 'minute'),
    num(parts, 'second'),
  );
  if (Number.isNaN(asUTC)) return 0;
  const offset = asUTC - Math.floor(atMs / 1000) * 1000;
  return offset;
}

/** True when the IANA zone id is supported by the runtime. */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Wall-time in a zone → UTC instant. Uses the two-pass technique: guess the
 * offset, compute, then correct (handles DST boundaries where the first
 * guess crosses a transition).
 */
export function zonedToUtc(wall: ZonedDateTime): number {
  const naive = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  const guess = tzOffsetMsAt(wall.timeZone, naive);
  let instant = naive - guess;
  // second pass: refine with the offset at the (approximate) instant
  const refined = tzOffsetMsAt(wall.timeZone, instant);
  if (refined !== guess) {
    instant = naive - refined;
  }
  return instant;
}

/** UTC instant → wall-time components in the named zone. */
export function utcToZoned(instantMs: number, timeZone: string): ZonedDateTime {
  const dtf = getFormatter(timeZone);
  const parts = dtf.formatToParts(new Date(instantMs));
  return {
    year: num(parts, 'year'),
    month: num(parts, 'month'),
    day: num(parts, 'day'),
    hour: num(parts, 'hour'),
    minute: num(parts, 'minute'),
    second: num(parts, 'second'),
    timeZone,
  };
}

/** Format a ZonedDateTime as an ICS DTSTART/DTEND local value (YYYYMMDDTHHMMSS). */
export function zonedToIcsLocal(wall: ZonedDateTime): string {
  const p = (n: number, w = 2): string => String(n).padStart(w, '0');
  return `${p(wall.year, 4)}${p(wall.month)}${p(wall.day)}T${p(wall.hour)}${p(wall.minute)}${p(wall.second)}`;
}

/** Parse an ICS local value (YYYYMMDD[THHMMSS]) into a wall time. */
export function icsLocalToZoned(value: string, timeZone: string): ZonedDateTime {
  const v = value.replaceAll(/[^0-9]/g, '');
  const year = Number(v.slice(0, 4));
  const month = Number(v.slice(4, 6));
  const day = Number(v.slice(6, 8));
  const hour = v.length >= 10 ? Number(v.slice(8, 10)) : 0;
  const minute = v.length >= 12 ? Number(v.slice(10, 12)) : 0;
  const second = v.length >= 14 ? Number(v.slice(12, 14)) : 0;
  return { year, month, day, hour, minute, second, timeZone };
}

/* ------------------------------------------------------------------ */

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let dtf = formatterCache.get(timeZone);
  if (dtf === undefined) {
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(timeZone, dtf);
  }
  return dtf;
}

function num(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): number {
  const part = parts.find((p) => p.type === type);
  if (part === undefined) return 0;
  const n = Number(part.value);
  // hour '24' can appear with hour12:false in some runtimes — normalize
  return Number.isFinite(n) ? (type === 'hour' && n === 24 ? 0 : n) : 0;
}
