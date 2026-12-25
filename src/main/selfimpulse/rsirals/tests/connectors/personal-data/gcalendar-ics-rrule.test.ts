/**
 * ICS engine + RRULE expansion + timezone specs (pure functions, no I/O):
 * RFC 5545 unfolding/parsing (TZID params, escaped text, EXDATE lists,
 * DURATION, folded lines), the serializer with 75-octet folding + UTF-8-safe
 * splits, parse → serialize → parse round-trips, RRULE expansion (DAILY
 * COUNT/INTERVAL, UNTIL, WEEKLY BYDAY, MONTHLY BYMONTHDAY, EXDATE), and the
 * Intl-based wall-time ↔ instant conversions including DST transitions.
 */
import { describe, expect, it } from 'vitest';
import {
  unfoldIcs,
  parseIcsLine,
  parseIcs,
  serializeIcs,
  escapeIcsText,
  unescapeIcsText,
  parseDuration,
  parseRrule,
  expandOccurrences,
  foldIcsLine,
  propertyToInstant,
  type IcsCalendar,
  type IcsEvent,
} from '../../../src/connectors/personal/gcalendar/ics.js';
import {
  zonedToUtc,
  utcToZoned,
  icsLocalToZoned,
  zonedToIcsLocal,
  tzOffsetMsAt,
  isValidTimeZone,
  type ZonedDateTime,
} from '../../../src/connectors/personal/gcalendar/tz.js';

const DAY = 24 * 3600_000;

/** A sample calendar exercising the supported property set. */
function sampleCalendarText(): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//RSIRALS//spec//EN',
    'BEGIN:VTIMEZONE',
    'TZID:Europe/Berlin',
    'END:VTIMEZONE',
    'BEGIN:VEVENT',
    'UID:spec-1@rsirals.local',
    'SEQUENCE:2',
    'DTSTART;TZID=Europe/Berlin:20260302T090000',
    'DTEND;TZID=Europe/Berlin:20260302T100000',
    'SUMMARY:Standup with commas\\, semicolons\\; and escapes',
    'DESCRIPTION:A very long description that will be folded by the serializer',
    '  because continuation lines are folded back by the parser',
    'LOCATION:Berlin HQ',
    'RRULE:FREQ=DAILY;COUNT=3',
    'EXDATE;TZID=Europe/Berlin:20260303T090000',
    'STATUS:CONFIRMED',
    'TRANSP:OPAQUE',
    'ORGANIZER:mailto:me@example.com',
    'ATTENDEE;CN="Alice";RSVP=TRUE:alice@example.com',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

describe('ICS parsing', () => {
  it('unfolds continuation lines (RFC 5545 §3.1)', () => {
    // the folding CRLF + ONE leading WSP is removed; the rest rejoins the line
    const logical = unfoldIcs('SUMMARY:folded\r\n  over two\r\nX-OTHER:plain');
    expect(logical).toEqual(['SUMMARY:folded over two', 'X-OTHER:plain']);
  });

  it('parses content lines with quoted params and TZID', () => {
    const prop = parseIcsLine('ATTENDEE;CN="Doe, Jane";RSVP=TRUE:mailto:jane@example.com')!;
    expect(prop.name).toBe('ATTENDEE');
    expect(prop.params['CN']).toBe('Doe, Jane');
    expect(prop.params['RSVP']).toBe('TRUE');
    expect(prop.value).toBe('mailto:jane@example.com');
    expect(parseIcsLine('NO-COLON-LINE')).toBeNull();
  });

  it('escapes and unescapes ICS text symmetrically', () => {
    const text = 'comma, semicolon; backslash\\ and\nnewline';
    expect(unescapeIcsText(escapeIcsText(text))).toBe(text);
  });

  it('parses a full calendar: TZID collection, events, EXDATEs, extras', () => {
    const calendar = parseIcs(sampleCalendarText());
    expect(calendar.version).toBe('2.0');
    expect(calendar.prodId).toBe('-//RSIRALS//spec//EN');
    expect(calendar.timeZoneIds).toContain('Europe/Berlin');
    expect(calendar.events).toHaveLength(1);
    const event = calendar.events[0]!;
    expect(event.uid).toBe('spec-1@rsirals.local');
    expect(event.summary).toBe('Standup with commas, semicolons; and escapes');
    expect(event.sequence).toBe(2);
    expect(event.rrule).toBe('FREQ=DAILY;COUNT=3');
    expect(event.status).toBe('CONFIRMED');
    expect(event.attendees).toEqual(['Alice <alice@example.com>']);
    // Europe/Berlin 09:00 on 2026-03-02 = 08:00 UTC (CET, UTC+1)
    expect(event.start).toBe(Date.UTC(2026, 2, 2, 8, 0, 0));
    expect(event.end).toBe(Date.UTC(2026, 2, 2, 9, 0, 0));
    // EXDATE parsed in the event zone
    expect(event.exdates).toEqual([Date.UTC(2026, 2, 3, 8, 0, 0)]);
    // VTIMEZONE block consumed, unknown props preserved
    expect(event.extras.map((e) => e.name)).not.toContain('BEGIN');
  });

  it('computes DTEND from DURATION when DTEND is absent', () => {
    const calendar = parseIcs([
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:dur@rsirals.local',
      'DTSTART:20260401T090000Z',
      'DURATION:P1DT2H30M',
      'SUMMARY:Duration event',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n'));
    const event = calendar.events[0]!;
    expect(event.end - event.start).toBe((24 + 2.5) * 3600_000);
  });

  it('parses RFC 5545 DURATION values (weeks/days/hours/minutes/seconds, signs)', () => {
    expect(parseDuration('P1W')).toBe(7 * DAY);
    expect(parseDuration('P2DT3H')).toBe(2 * DAY + 3 * 3600_000);
    expect(parseDuration('PT45M')).toBe(45 * 60_000);
    expect(parseDuration('-PT30S')).toBe(-30_000);
    expect(parseDuration('P')).toBe(0);
  });

  it('rejects malformed structure', () => {
    expect(() => parseIcs('BEGIN:VCARD\r\nEND:VCARD\r\n')).toThrow(/VCALENDAR/);
    expect(() => parseIcs('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:no dtstart\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n')).toThrow(/DTSTART/);
  });
});

describe('ICS serialization', () => {
  it('round-trips parse → serialize → parse for the supported property set', () => {
    const first = parseIcs(sampleCalendarText());
    const serialized = serializeIcs(first);
    const second = parseIcs(serialized);
    expect(second.events).toHaveLength(1);
    const a = first.events[0]!;
    const b = second.events[0]!;
    expect(b.uid).toBe(a.uid);
    expect(b.summary).toBe(a.summary);
    expect(b.description).toBe(a.description);
    expect(b.location).toBe(a.location);
    expect(b.start).toBe(a.start);
    expect(b.end).toBe(a.end);
    expect(b.rrule).toBe(a.rrule);
    expect(b.exdates).toEqual(a.exdates);
    expect(b.status).toBe(a.status);
    expect(b.sequence).toBe(a.sequence);
    expect(b.attendees).toEqual(a.attendees);
    expect(b.timeZone).toBe(a.timeZone);
  });

  it('folds long lines at 75 octets without splitting UTF-8 sequences', () => {
    const long = `SUMMARY:${'é'.repeat(80)}${'x'.repeat(20)}`;
    const folded = foldIcsLine(long);
    const physical = folded.split('\r\n');
    expect(physical.length).toBeGreaterThanOrEqual(3);
    const byteLen = (s: string): number => new TextEncoder().encode(s).length;
    expect(byteLen(physical[0]!)).toBeLessThanOrEqual(75);
    expect(byteLen(physical[1]!)).toBeLessThanOrEqual(75);
    // unfolding restores the exact original
    expect(unfoldIcs(folded).join('')).toBe(long);
  });

  it('serializes all-day events with VALUE=DATE and UTC events with Z', () => {
    const calendar: IcsCalendar = {
      version: '2.0',
      prodId: '-//RSIRALS//spec//EN',
      timeZoneIds: [],
      events: [
        {
          uid: 'all-day@rsirals.local',
          summary: 'Away day',
          description: '',
          location: null,
          start: Date.UTC(2026, 5, 1),
          end: Date.UTC(2026, 5, 2),
          allDay: true,
          timeZone: null,
          rrule: null,
          exdates: [],
          organizer: null,
          attendees: [],
          status: 'CONFIRMED',
          transparency: null,
          sequence: 0,
          createdAt: null,
          lastModified: null,
          extras: [],
        },
      ],
    };
    const text = serializeIcs(calendar);
    expect(text).toContain('DTSTART;VALUE=DATE:20260601');
    expect(text).toContain('DTEND;VALUE=DATE:20260602');

    const utcCalendar: IcsCalendar = {
      ...calendar,
      events: [
        {
          ...calendar.events[0]!,
          uid: 'utc@rsirals.local',
          start: Date.UTC(2026, 5, 1, 12, 30, 0),
          end: Date.UTC(2026, 5, 1, 13, 30, 0),
          allDay: false,
        },
      ],
    };
    const utcText = serializeIcs(utcCalendar);
    expect(utcText).toContain('DTSTART:20260601T123000Z');
    expect(utcText).toContain('DTEND:20260601T133000Z');
  });
});

describe('RRULE expansion', () => {
  /** A base recurring event starting 2026-03-02T09:00Z (a Monday). */
  function recurringEvent(rrule: string, opts: Partial<IcsEvent> = {}): IcsEvent {
    const start = Date.UTC(2026, 2, 2, 9, 0, 0);
    return {
      uid: 'recur@rsirals.local',
      summary: 'Recur',
      description: '',
      location: null,
      start,
      end: start + 3600_000,
      allDay: false,
      timeZone: null,
      rrule,
      exdates: [],
      organizer: null,
      attendees: [],
      status: 'CONFIRMED',
      transparency: null,
      sequence: 0,
      createdAt: null,
      lastModified: null,
      extras: [],
      ...opts,
    };
  }

  it('parses RRULE values into the normalized shape', () => {
    const rule = parseRrule('FREQ=WEEKLY;INTERVAL=2;COUNT=8;BYDAY=MO,WE;BYMONTHDAY=15');
    expect(rule.freq).toBe('WEEKLY');
    expect(rule.interval).toBe(2);
    expect(rule.count).toBe(8);
    expect(rule.byDay).toEqual(['MO', 'WE']);
    expect(rule.byMonthDay).toEqual([15]);
    const until = parseRrule('FREQ=DAILY;UNTIL=20260310T090000Z');
    expect(until.until).toBe(Date.UTC(2026, 2, 10, 9, 0, 0));
    expect(parseRrule('FREQ=DAILY').until).toBeNull();
    expect(parseRrule('FREQ=DAILY').count).toBeNull();
  });

  it('expands DAILY with COUNT into consecutive days', () => {
    const occurrences = expandOccurrences(recurringEvent('FREQ=DAILY;COUNT=5'), 0, Date.UTC(2027, 0, 1));
    expect(occurrences).toHaveLength(5);
    expect(occurrences[0]!.start).toBe(Date.UTC(2026, 2, 2, 9, 0, 0));
    expect(occurrences[1]!.start).toBe(Date.UTC(2026, 2, 3, 9, 0, 0));
    expect(occurrences[4]!.start).toBe(Date.UTC(2026, 2, 6, 9, 0, 0));
    expect(occurrences.every((o) => o.end - o.start === 3600_000)).toBe(true);
  });

  it('expands DAILY with INTERVAL and stops at UNTIL', () => {
    const occurrences = expandOccurrences(recurringEvent('FREQ=DAILY;INTERVAL=2;UNTIL=20260310T090000Z'), 0, Date.UTC(2027, 0, 1));
    // 02, 04, 06, 08, 10 March 2026
    expect(occurrences.map((o) => new Date(o.start).getUTCDate())).toEqual([2, 4, 6, 8, 10]);
  });

  it('expands WEEKLY BYDAY onto the named weekdays only', () => {
    const occurrences = expandOccurrences(recurringEvent('FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4'), 0, Date.UTC(2027, 0, 1));
    expect(occurrences).toHaveLength(4);
    // Mon 02, Wed 04, Mon 09, Wed 11 March 2026
    const days = occurrences.map((o) => new Date(o.start).getUTCDate());
    expect(days).toEqual([2, 4, 9, 11]);
    expect(occurrences.every((o) => [1, 3].includes(new Date(o.start).getUTCDay()))).toBe(true);
  });

  it('expands MONTHLY BYMONTHDAY onto that day of each month', () => {
    // DTSTART on the 15th (RFC 5545: DTSTART is the first occurrence)
    const start = Date.UTC(2026, 2, 15, 9, 0, 0);
    const occurrences = expandOccurrences(recurringEvent('FREQ=MONTHLY;BYMONTHDAY=15;COUNT=3', { start, end: start + 3600_000 }), 0, Date.UTC(2027, 0, 1));
    expect(occurrences).toHaveLength(3);
    expect(occurrences.map((o) => new Date(o.start).getUTCDate())).toEqual([15, 15, 15]);
    const months = occurrences.map((o) => new Date(o.start).getUTCMonth());
    expect(months).toEqual([2, 3, 4]); // March, April, May 2026
  });

  it('honors EXDATE exclusions and windows the output', () => {
    const excluded = Date.UTC(2026, 2, 3, 9, 0, 0);
    const occurrences = expandOccurrences(
      recurringEvent('FREQ=DAILY;COUNT=5', { exdates: [excluded] }),
      0,
      Date.UTC(2027, 0, 1),
    );
    expect(occurrences).toHaveLength(4);
    expect(occurrences.every((o) => o.start !== excluded)).toBe(true);

    // windowing: only occurrences intersecting [windowStart, windowEnd]
    const windowed = expandOccurrences(recurringEvent('FREQ=DAILY;COUNT=5'), Date.UTC(2026, 2, 4, 0, 0, 0), Date.UTC(2026, 2, 5, 0, 0, 0));
    expect(windowed.map((o) => new Date(o.start).getUTCDate())).toEqual([4]);
  });

  it('returns the single occurrence for non-recurring events inside the window', () => {
    const event = recurringEvent('');
    const inside = expandOccurrences(event, 0, event.end);
    expect(inside).toEqual([{ start: event.start, end: event.end }]);
    const outside = expandOccurrences(event, event.end + DAY, event.end + 2 * DAY);
    expect(outside).toEqual([]);
  });

  it('guards runaway rules with the occurrence cap', () => {
    const occurrences = expandOccurrences(recurringEvent('FREQ=DAILY'), 0, Date.UTC(2036, 0, 1), 50);
    expect(occurrences.length).toBeLessThanOrEqual(50);
  });
});

describe('timezone handling', () => {
  it('validates IANA zone ids', () => {
    expect(isValidTimeZone('Europe/Berlin')).toBe(true);
    expect(isValidTimeZone('Not/AZone')).toBe(false);
  });

  it('round-trips instants through wall time in a named zone', () => {
    const instant = Date.UTC(2026, 2, 2, 7, 30, 0);
    const wall = utcToZoned(instant, 'Europe/Berlin');
    expect(wall).toMatchObject({ year: 2026, month: 3, day: 2, hour: 8, minute: 30, timeZone: 'Europe/Berlin' });
    expect(zonedToUtc(wall)).toBe(instant);
  });

  it('derives DST-dependent offsets from the runtime', () => {
    // Europe/Berlin: CET (UTC+1) in January, CEST (UTC+2) in July
    const january = tzOffsetMsAt('Europe/Berlin', Date.UTC(2026, 0, 15, 12, 0, 0));
    const july = tzOffsetMsAt('Europe/Berlin', Date.UTC(2026, 6, 15, 12, 0, 0));
    expect(january).toBe(3600_000);
    expect(july).toBe(7200_000);
  });

  it('parses and renders ICS local values', () => {
    const wall: ZonedDateTime = icsLocalToZoned('20260302T090000', 'Europe/Berlin');
    expect(wall).toMatchObject({ year: 2026, month: 3, day: 2, hour: 9, minute: 0, second: 0 });
    expect(zonedToIcsLocal(wall)).toBe('20260302T090000');
    const dateOnly = icsLocalToZoned('20260704', 'UTC');
    expect(dateOnly).toMatchObject({ month: 7, day: 4, hour: 0 });
  });

  it('converts TZID date-times through the wall-clock path', () => {
    // 2026-03-02T09:00 Berlin (CET, +1) = 08:00 UTC; July is CEST (+2)
    const march = propertyToInstant({ name: 'DTSTART', params: { TZID: 'Europe/Berlin' }, value: '20260302T090000' });
    expect(march).toBe(Date.UTC(2026, 2, 2, 8, 0, 0));
    const july = propertyToInstant({ name: 'DTSTART', params: { TZID: 'Europe/Berlin' }, value: '20260702T090000' });
    expect(july).toBe(Date.UTC(2026, 6, 2, 7, 0, 0));
  });

  it('parses plain UTC and date-only values', () => {
    const utc = propertyToInstant({ name: 'DTSTART', params: {}, value: '20260401T090000Z' });
    expect(utc).toBe(Date.UTC(2026, 3, 1, 9, 0, 0));
    const dateOnly = propertyToInstant({ name: 'DTSTART', params: { VALUE: 'DATE' }, value: '20260401' });
    expect(dateOnly).toBe(Date.UTC(2026, 3, 1));
  });
});
