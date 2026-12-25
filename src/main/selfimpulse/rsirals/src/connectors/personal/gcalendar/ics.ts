/**
 * A real ICS (RFC 5545) engine: unfolding parser (continuation lines), a
 * complete VEVENT/VCALENDAR content-line reader, a serializer with 75-octet
 * line folding and text escaping, and basic RRULE expansion (FREQ
 * DAILY/WEEKLY/MONTHLY/YEARLY, INTERVAL, COUNT, UNTIL, BYDAY for WEEKLY,
 * BYMONTHDAY for MONTHLY, EXDATE exclusions) over named-timezone event times
 * (see tz.ts for offset math). Round-trip: parse → serialize → parse is
 * stable for the supported property set.
 */
import { icsLocalToZoned, utcToZoned, zonedToIcsLocal, zonedToUtc, type ZonedDateTime } from './tz.js';

/* ------------------------------------------------------------------ */
/* Property model                                                      */
/* ------------------------------------------------------------------ */

/** One content line (property). */
export interface IcsProperty {
  name: string;
  params: Record<string, string>;
  value: string;
}

/** One ICS event (VEVENT). */
export interface IcsEvent {
  uid: string;
  summary: string;
  description: string;
  location: string | null;
  /** DTSTART — UTC instant (ms). */
  start: number;
  /** DTEND — UTC instant (ms). */
  end: number;
  allDay: boolean;
  /** Original TZID when the event was zoned (null = UTC/floating). */
  timeZone: string | null;
  /** Raw RRULE string (null when not recurring). */
  rrule: string | null;
  /** EXDATE instants (ms, UTC). */
  exdates: number[];
  organizer: string | null;
  attendees: string[];
  status: string | null;
  transparency: string | null;
  sequence: number;
  createdAt: number | null;
  lastModified: number | null;
  /** All unrecognized properties preserved verbatim (lossless round-trip). */
  extras: IcsProperty[];
}

/** A parsed calendar. */
export interface IcsCalendar {
  version: string;
  prodId: string;
  timeZoneIds: string[];
  events: IcsEvent[];
}

/* ------------------------------------------------------------------ */
/* Parser                                                              */
/* ------------------------------------------------------------------ */

/** Unfold continuation lines (RFC 5545 §3.1: CRLF followed by WSP). */
export function unfoldIcs(raw: string): string[] {
  const physical = raw.split(/\r?\n/);
  const logical: string[] = [];
  for (const line of physical) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && logical.length > 0) {
      logical[logical.length - 1] += line.slice(1);
    } else {
      logical.push(line);
    }
  }
  return logical.filter((l) => l.length > 0);
}

/** Parse one content line into name/params/value. */
export function parseIcsLine(line: string): IcsProperty | null {
  let name = '';
  let i = 0;
  // name and params (before ':', honoring quoted params)
  while (i < line.length && line[i] !== ':') {
    const ch = line[i]!;
    if (ch === '"') {
      // skip quoted param value wholesale
      i++;
      while (i < line.length && line[i] !== '"') i++;
      i++;
      continue;
    }
    if (ch === ';') {
      i++;
      continue;
    }
    i++;
  }
  if (i >= line.length) return null;
  const head = line.slice(0, i);
  const value = line.slice(i + 1);
  const [rawName, ...rawParams] = head.split(';');
  name = (rawName ?? '').toUpperCase();
  const params: Record<string, string> = {};
  for (const rawParam of rawParams) {
    const eq = rawParam.indexOf('=');
    if (eq === -1) continue;
    const key = rawParam.slice(0, eq).toUpperCase();
    let val = rawParam.slice(eq + 1);
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) val = val.slice(1, -1);
    params[key] = val;
  }
  return { name, params, value };
}

/** Unescape ICS text (\\n, \\,, \\; and \\\\). */
export function unescapeIcsText(value: string): string {
  return value
    .replaceAll('\\n', '\n')
    .replaceAll('\\N', '\n')
    .replaceAll('\\,', ',')
    .replaceAll('\\;', ';')
    .replaceAll('\\\\', '\\');
}

/** Escape ICS text. */
export function escapeIcsText(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll(';', '\\;')
    .replaceAll(',', '\\,')
    .replace(/\r?\n/g, '\\n');
}

/** Parse an ICS calendar. Throws on malformed structure. */
export function parseIcs(raw: string): IcsCalendar {
  const lines = unfoldIcs(raw);
  const calendar: IcsCalendar = { version: '2.0', prodId: '', timeZoneIds: [], events: [] };
  let idx = 0;
  const expect = (token: string): boolean => {
    const prop = parseIcsLine(lines[idx] ?? '');
    return prop !== null && prop.name === token;
  };
  if (!expect('BEGIN:VCALENDAR')) {
    const first = parseIcsLine(lines[0] ?? '');
    if (first === null || first.value !== 'VCALENDAR') {
      throw new Error('ICS: expected BEGIN:VCALENDAR');
    }
  }
  idx++;
  let currentEvent: { props: IcsProperty[] } | null = null;
  for (; idx < lines.length; idx++) {
    const prop = parseIcsLine(lines[idx]!);
    if (prop === null) continue;
    if (prop.name === 'BEGIN') {
      if (prop.value === 'VEVENT') {
        currentEvent = { props: [] };
      } else if (prop.value === 'VTIMEZONE') {
        // consume until END:VTIMEZONE, remember its TZID
        idx++;
        while (idx < lines.length) {
          const tzProp = parseIcsLine(lines[idx]!);
          if (tzProp === null) { idx++; continue; }
          if (tzProp.name === 'TZID') calendar.timeZoneIds.push(tzProp.value);
          if (tzProp.name === 'END' && tzProp.value === 'VTIMEZONE') break;
          idx++;
        }
      }
      continue;
    }
    if (prop.name === 'END') {
      if (prop.value === 'VEVENT' && currentEvent !== null) {
        calendar.events.push(buildEvent(currentEvent.props));
        currentEvent = null;
      }
      continue;
    }
    if (currentEvent !== null) {
      currentEvent.props.push(prop);
      continue;
    }
    if (prop.name === 'VERSION') calendar.version = prop.value;
    if (prop.name === 'PRODID') calendar.prodId = prop.value;
  }
  return calendar;
}

/** Build an IcsEvent from its raw properties. */
function buildEvent(props: readonly IcsProperty[]): IcsEvent {
  const get = (name: string): IcsProperty | undefined => props.find((p) => p.name === name);
  const getAll = (name: string): IcsProperty[] => props.filter((p) => p.name === name);
  const dtstart = get('DTSTART');
  const dtend = get('DTEND');
  if (dtstart === undefined) {
    throw new Error('ICS: VEVENT without DTSTART');
  }
  const start = propertyToInstant(dtstart);
  const duration = get('DURATION');
  let end: number;
  if (dtend !== undefined) {
    end = propertyToInstant(dtend);
  } else if (duration !== undefined) {
    end = start + parseDuration(duration.value);
  } else {
    const isDate = 'VALUE' in dtstart.params && dtstart.params['VALUE'] === 'DATE';
    end = isDate ? start + 24 * 3600 * 1000 : start;
  }
  const event: IcsEvent = {
    uid: get('UID')?.value ?? '',
    summary: unescapeIcsText(get('SUMMARY')?.value ?? ''),
    description: unescapeIcsText(get('DESCRIPTION')?.value ?? ''),
    location: get('LOCATION') !== undefined ? unescapeIcsText(get('LOCATION')!.value) : null,
    start,
    end,
    allDay: dtstart.params['VALUE'] === 'DATE',
    timeZone: dtstart.params['TZID'] ?? null,
    rrule: get('RRULE')?.value ?? null,
    exdates: getAll('EXDATE').flatMap((p) =>
      p.value.split(',').filter((v) => v.length > 0).map((v) => propertyToInstant({ name: 'EXDATE', params: p.params, value: v })),
    ),
    organizer: get('ORGANIZER')?.value ?? null,
    attendees: getAll('ATTENDEE').map((p) => p.params['CN'] !== undefined ? `${p.params['CN']} <${p.value}>` : p.value),
    status: get('STATUS')?.value ?? null,
    transparency: get('TRANSP')?.value ?? null,
    sequence: Number(get('SEQUENCE')?.value ?? 0) || 0,
    createdAt: get('CREATED') !== undefined ? Date.parse(get('CREATED')!.value) || null : null,
    lastModified: get('LAST-MODIFIED') !== undefined ? Date.parse(get('LAST-MODIFIED')!.value) || null : null,
    extras: props.filter((p) => !KNOWN_EVENT_PROPS.has(p.name)),
  };
  return event;
}

/** Event properties consumed by buildEvent. */
const KNOWN_EVENT_PROPS = new Set([
  'UID', 'SUMMARY', 'DESCRIPTION', 'LOCATION', 'DTSTART', 'DTEND', 'DURATION',
  'RRULE', 'EXDATE', 'ORGANIZER', 'ATTENDEE', 'STATUS', 'TRANSP', 'SEQUENCE',
  'CREATED', 'LAST-MODIFIED',
]);

/** Convert a date-time property value into a UTC instant. */
export function propertyToInstant(prop: IcsProperty): number {
  const v = prop.value;
  if (prop.params['TZID'] !== undefined) {
    // local wall time in a named zone
    return zonedToUtc(icsLocalToZoned(v, prop.params['TZID']));
  }
  const compact = v.replace(/[^0-9]/g, '');
  return Date.UTC(
    Number(compact.slice(0, 4)),
    Number(compact.slice(4, 6)) - 1,
    Number(compact.slice(6, 8)),
    Number(compact.slice(8, 10) || 0),
    Number(compact.slice(10, 12) || 0),
    Number(compact.slice(12, 14) || 0),
  );
}

/** Parse an RFC 5545 DURATION value into ms (±). */
export function parseDuration(value: string): number {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  if (m === null) return 0;
  const sign = m[1] === '-' ? -1 : 1;
  const weeks = Number(m[2] ?? 0);
  const days = Number(m[3] ?? 0);
  const hours = Number(m[4] ?? 0);
  const minutes = Number(m[5] ?? 0);
  const seconds = Number(m[6] ?? 0);
  return sign * (((weeks * 7 + days) * 24 + hours) * 60 + minutes) * 60 * 1000 + sign * seconds * 1000;
}

/* ------------------------------------------------------------------ */
/* Serializer                                                          */
/* ------------------------------------------------------------------ */

/** Serialize a calendar (RFC 5545 §3.1 folding at 75 octets). */
export function serializeIcs(calendar: IcsCalendar): string {
  const lines: string[] = [];
  lines.push('BEGIN:VCALENDAR');
  lines.push('VERSION:2.0');
  lines.push(`PRODID:${calendar.prodId.length > 0 ? calendar.prodId : '-//RSIRALS//personal-calendar//EN'}`);
  lines.push('CALSCALE:GREGORIAN');
  for (const event of calendar.events) {
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${event.uid}`);
    lines.push(`SEQUENCE:${event.sequence}`);
    lines.push(serializeDateProp('DTSTART', event.start, event.allDay, event.timeZone));
    lines.push(serializeDateProp('DTEND', event.end, event.allDay, event.timeZone));
    lines.push(`SUMMARY:${escapeIcsText(event.summary)}`);
    if (event.description.length > 0) lines.push(`DESCRIPTION:${escapeIcsText(event.description)}`);
    if (event.location !== null && event.location.length > 0) lines.push(`LOCATION:${escapeIcsText(event.location)}`);
    if (event.rrule !== null) lines.push(`RRULE:${event.rrule}`);
    for (const ex of event.exdates) {
      lines.push(serializeDateProp('EXDATE', ex, event.allDay, event.timeZone));
    }
    if (event.status !== null) lines.push(`STATUS:${event.status}`);
    if (event.transparency !== null) lines.push(`TRANSP:${event.transparency}`);
    for (const attendee of event.attendees) {
      const cn = /^(.*)<(.+)>$/.exec(attendee);
      lines.push(cn !== null ? `ATTENDEE;CN="${cn[1]!.trim()}";RSVP=TRUE:${cn[2]}` : `ATTENDEE;RSVP=TRUE:${attendee}`);
    }
    if (event.organizer !== null) lines.push(`ORGANIZER:${event.organizer}`);
    for (const extra of event.extras) {
      const paramText = Object.entries(extra.params).map(([k, v]) => `;${k}=${v}`).join('');
      lines.push(`${extra.name}${paramText}:${extra.value}`);
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}

/** Serialize one date-time property with TZID/VALUE params. */
function serializeDateProp(name: string, instant: number, allDay: boolean, timeZone: string | null): string {
  if (allDay) {
    const d = new Date(instant);
    const p = (n: number, w = 2): string => String(n).padStart(w, '0');
    return `${name};VALUE=DATE:${p(d.getUTCFullYear(), 4)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`;
  }
  if (timeZone !== null) {
    const local = zonedToIcsLocal(utcToZoned(instant, timeZone));
    return `${name};TZID=${timeZone}:${local}`;
  }
  const d = new Date(instant);
  const p = (n: number, w = 2): string => String(n).padStart(w, '0');
  return `${name}:${p(d.getUTCFullYear(), 4)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

/** Fold a content line at 75 octets with continuation lines (RFC 5545 §3.1). */
export function foldIcsLine(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out: string[] = [];
  let start = 0;
  let first = true;
  while (start < bytes.length) {
    let len = first ? 75 : 74;
    // avoid splitting a UTF-8 sequence
    while (start + len < bytes.length && (bytes[start + len]! & 0xc0) === 0x80) {
      len--;
    }
    const slice = new TextDecoder('utf-8').decode(bytes.slice(start, start + len));
    out.push(first ? slice : ` ${slice}`);
    start += len;
    first = false;
  }
  return out.join('\r\n');
}

/* ------------------------------------------------------------------ */
/* RRULE expansion                                                     */
/* ------------------------------------------------------------------ */

/** Parsed RRULE. */
export interface RRule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count: number | null;
  until: number | null;
  byDay: string[]; // MO..SU (WEEKLY)
  byMonthDay: number[]; // MONTHLY
}

/** Parse an RRULE value into its normalized shape. */
export function parseRrule(value: string): RRule {
  const parts: Record<string, string> = {};
  for (const chunk of value.split(';')) {
    const eq = chunk.indexOf('=');
    if (eq === -1) continue;
    parts[chunk.slice(0, eq).toUpperCase()] = chunk.slice(eq + 1);
  }
  const freqRaw = (parts['FREQ'] ?? 'DAILY').toUpperCase();
  const freq: RRule['freq'] =
    freqRaw === 'WEEKLY' ? 'WEEKLY' : freqRaw === 'MONTHLY' ? 'MONTHLY' : freqRaw === 'YEARLY' ? 'YEARLY' : 'DAILY';
  const interval = Math.max(1, Number(parts['INTERVAL'] ?? 1) || 1);
  const count = parts['COUNT'] !== undefined ? Number(parts['COUNT']) : null;
  let until: number | null = null;
  if (parts['UNTIL'] !== undefined) {
    const prop: IcsProperty = { name: 'UNTIL', params: {}, value: parts['UNTIL'] };
    until = propertyToInstant(prop);
  }
  return {
    freq,
    interval,
    count: count !== null && Number.isFinite(count) ? count : null,
    until,
    byDay: parts['BYDAY'] !== undefined ? parts['BYDAY'].split(',').filter(Boolean) : [],
    byMonthDay: parts['BYMONTHDAY'] !== undefined ? parts['BYMONTHDAY'].split(',').filter(Boolean).map(Number) : [],
  };
}

/** Expanded occurrence. */
export interface Occurrence {
  start: number;
  end: number;
}

const DAY_MS = 24 * 3600 * 1000;
const DAY_NAMES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;

/**
 * Expand a recurring event into concrete occurrences within [windowStart,
 * windowEnd] (UTC ms), honoring COUNT/UNTIL/INTERVAL/BYDAY/BYMONTHDAY/EXDATE.
 * Max occurrences guards runaway rules (e.g. no COUNT+no UNTIL).
 */
export function expandOccurrences(
  event: IcsEvent,
  windowStart: number,
  windowEnd: number,
  maxOccurrences = 1000,
): Occurrence[] {
  if (event.rrule === null || event.rrule.trim().length === 0) {
    return event.start >= windowStart && event.start <= windowEnd ? [{ start: event.start, end: event.end }] : [];
  }
  const rule = parseRrule(event.rrule);
  const duration = event.end - event.start;
  const exset = new Set(event.exdates);
  const out: Occurrence[] = [];
  const hardLimit = rule.count !== null ? rule.count : maxOccurrences;
  let generated = 0;
  const tz = event.timeZone ?? 'UTC';
  const firstStart = event.start;
  const stepMs =
    rule.freq === 'DAILY' ? DAY_MS
      : rule.freq === 'WEEKLY' ? 7 * DAY_MS
        : 0; // MONTHLY/YEARLY handled by wall-calendar walk
  if (rule.freq === 'DAILY' || rule.freq === 'WEEKLY') {
    let cursor = firstStart;
    let weekIndex = 0;
    while (generated < hardLimit && out.length < maxOccurrences) {
      if (rule.until !== null && cursor > rule.until) break;
      const include = matchesDayFilter(rule, cursor, tz);
      if (include) {
        // COUNT ranges over the recurrence set BEFORE EXDATE exclusions
        generated++;
        if (!exset.has(cursor) && cursor + duration >= windowStart && cursor <= windowEnd) {
          out.push({ start: cursor, end: cursor + duration });
        }
      }
      // advance
      if (rule.freq === 'WEEKLY' && rule.byDay.length > 0) {
        // walk day-by-day, only counting in-week days
        cursor = advanceToNextByDay(rule, cursor, tz, weekIndex);
      } else {
        cursor = cursor + stepMs * rule.interval;
      }
      weekIndex = 0;
      if (cursor > windowEnd + 366 * DAY_MS) break; // guard: far past the window
    }
    return out;
  }
  // MONTHLY / YEARLY: walk wall-calendar
  let wall = utcToZoned(firstStart, tz);
  while (generated < hardLimit && out.length < maxOccurrences) {
    const candidate = zonedToUtc(wall);
    if (rule.until !== null && candidate > rule.until) break;
    if (matchesMonthFilter(rule, wall)) {
      // COUNT ranges over the recurrence set BEFORE EXDATE exclusions
      generated++;
      if (!exset.has(candidate) && candidate + duration >= windowStart && candidate <= windowEnd) {
        out.push({ start: candidate, end: candidate + duration });
      }
    }
    wall = advanceWall(wall, rule);
    if (zonedToUtc(wall) > windowEnd + 366 * DAY_MS) break;
  }
  return out;
}

/** Advance a wall time by the rule's month/year interval (BYMONTHDAY pins the day). */
function advanceWall(wall: ZonedDateTime, rule: RRule): ZonedDateTime {
  const step = rule.freq === 'MONTHLY' ? rule.interval : rule.interval * 12;
  const total = (wall.year * 12 + (wall.month - 1)) + step;
  const next: ZonedDateTime = { ...wall, year: Math.floor(total / 12), month: (total % 12) + 1 };
  if (rule.freq === 'MONTHLY' && rule.byMonthDay.length > 0) {
    // BYMONTHDAY occurrences land on that day of the month (DTSTART-normalized)
    const day = rule.byMonthDay[0]!;
    if (day >= 1 && day <= 31) next.day = day;
  }
  return next;
}

/** DAILY/WEEKLY day filter. */
function matchesDayFilter(rule: RRule, cursor: number, tz: string): boolean {
  if (rule.freq === 'WEEKLY' && rule.byDay.length > 0) {
    const dayName = DAY_NAMES[dayOfWeekUtc(cursor, tz)];
    return rule.byDay.some((d) => d.toUpperCase().startsWith(dayName));
  }
  return true;
}

/** MONTHLY/YEARLY month filter (BYMONTHDAY subset). */
function matchesMonthFilter(rule: RRule, wall: ZonedDateTime): boolean {
  if (rule.byMonthDay.length === 0) return true;
  return rule.byMonthDay.includes(wall.day);
}

/** Day-of-week (0=SU..6=SA) of an instant in a zone. */
function dayOfWeekUtc(instant: number, tz: string): number {
  const wall = utcToZoned(instant, tz);
  const utc = Date.UTC(wall.year, wall.month - 1, wall.day);
  return new Date(utc).getUTCDay();
}

/** Advance to the next BYDAY weekday occurrence (WEEKLY). */
function advanceToNextByDay(rule: RRule, cursor: number, tz: string, _weekIndex: number): number {
  void _weekIndex;
  let next = cursor + DAY_MS;
  let guard = 0;
  while (guard++ < 60) {
    if (matchesDayFilter(rule, next, tz)) return next;
    next += DAY_MS;
  }
  return next;
}

