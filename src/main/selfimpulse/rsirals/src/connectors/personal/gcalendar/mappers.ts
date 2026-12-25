/**
 * Calendar event ↔ NormalizedRecord mapping: GcalEvent → 'event' records
 * (timing = start/end + allDay + timeZone, attendees → assignees, reminders/
 * conference data/recurrence in fields), plus GcalEvent ↔ IcsEvent conversion
 * for the ICS import/export surface (ics.ts does the wire format).
 */
import type { GcalAttendee, GcalEvent, GcalWhen } from './client.js';
import { NormalizedRecordSchema, type NormalizedRecord, type RecordActor } from '../../core/schemas/record.js';
import { ConnectorValidationError } from '../../core/errors/index.js';
import type { IcsEvent } from './ics.js';

/** Gcalendar fields payload. */
export interface GcalRecordFields {
  calendarId: string;
  iCalUID: string | null;
  location: string | null;
  recurrenceRule: string | null;
  reminders: { useDefault: boolean; overrides: Array<{ method: string; minutes: number }> };
  conference: { conferenceId: string | null; entryPoints: Array<{ type: string; uri: string }> } | null;
  htmlLink: string | null;
  organizer: string | null;
  attendeeResponse: Record<string, string>;
  transparency: string | null;
  /** Input-only flag: request a Meet conference on create. */
  createConference?: boolean;
  /** Input-only flag / tombstone marker used by sync stubs. */
  deleted?: boolean;
}

/** Convert a GcalWhen into an instant + zone + allDay flag. */
export function parseWhen(when: GcalWhen): { instant: number; timeZone: string | null; allDay: boolean; dateOnly: string | null } {
  if (when.date !== undefined) {
    const compact = when.date.replace(/[^0-9]/g, '');
    const instant = Date.UTC(Number(compact.slice(0, 4)), Number(compact.slice(4, 6)) - 1, Number(compact.slice(6, 8)));
    return { instant, timeZone: null, allDay: true, dateOnly: when.date };
  }
  const iso = when.dateTime ?? '';
  const instant = Date.parse(iso);
  return {
    instant: Number.isFinite(instant) ? instant : 0,
    timeZone: when.timeZone ?? null,
    allDay: false,
    dateOnly: null,
  };
}

/** Map a GcalEvent into the unified record envelope. */
export function mapGcalEvent(event: GcalEvent, calendarId: string, platform = 'gcalendar'): NormalizedRecord {
  const start = parseWhen(event.start);
  const end = parseWhen(event.end);
  const created = event.created !== null ? Date.parse(event.created) || 0 : 0;
  const updated = event.updated !== null ? Date.parse(event.updated) || 0 : created;
  const attendees: RecordActor[] = event.attendees.map((a) => ({
    platformUserId: a.email,
    displayName: a.displayName,
    email: a.email,
  }));
  const record: NormalizedRecord = {
    id: event.id,
    platform,
    kind: 'event',
    title: event.summary ?? '',
    description: event.description ?? '',
    status: event.status === 'cancelled' ? 'cancelled' : event.status === 'tentative' ? 'in-progress' : 'open',
    priority: 'none',
    assignees: attendees,
    reporter: event.organizer !== null
      ? { platformUserId: event.organizer.email, displayName: event.organizer.displayName, email: event.organizer.email }
      : null,
    labels: [calendarId, ...(event.status === 'cancelled' ? ['cancelled'] : [])],
    parentId: calendarId,
    url: event.htmlLink,
    attachments: [],
    timing: {
      startAt: start.instant,
      endAt: end.instant > start.instant ? end.instant : null,
      allDay: start.allDay,
      timeZone: start.timeZone,
    },
    createdAt: created,
    updatedAt: updated,
    deletedAt: event.status === 'cancelled' ? updated : null,
    version: event.sequence + 1,
    fields: {
      calendarId,
      iCalUID: event.iCalUID,
      location: event.location,
      recurrenceRule: event.recurrence !== null && event.recurrence.length > 0 ? event.recurrence[0]!.replace(/^RRULE:/i, '') : null,
      reminders:
        event.reminders !== null
          ? { useDefault: event.reminders.useDefault, overrides: event.reminders.overrides.map((o) => ({ method: o.method, minutes: o.minutes })) }
          : { useDefault: true, overrides: [] },
      conference:
        event.conferenceData !== null
          ? {
              conferenceId: event.conferenceData.conferenceId,
              entryPoints: event.conferenceData.entryPoints.map((e) => ({ type: e.entryPointType, uri: e.uri })),
            }
          : null,
      htmlLink: event.htmlLink,
      organizer: event.organizer !== null ? event.organizer.email : null,
      attendeeResponse: Object.fromEntries(event.attendees.map((a) => [a.email, a.responseStatus])),
      transparency: event.transparency,
    } satisfies GcalRecordFields,
  };
  const parsed = NormalizedRecordSchema.safeParse(record);
  if (!parsed.success) {
    throw ConnectorValidationError.fromZod('gcalendar', parsed.error);
  }
  return parsed.data;
}

/** Convert a NormalizedRecord (kind event) back into a partial GcalEvent. */
export function recordToGcalEvent(record: Partial<NormalizedRecord> & { timing?: NormalizedRecord['timing'] }): Partial<GcalEvent> {
  const timing = record.timing ?? null;
  const event: Partial<GcalEvent> = {};
  if (record.title !== undefined) event.summary = record.title;
  if (record.description !== undefined) event.description = record.description;
  if (timing !== null) {
    event.start = instantToWhen(timing.startAt, timing.allDay, timing.timeZone);
    const endAt = timing.endAt ?? timing.startAt + 3600_000;
    event.end = instantToWhen(endAt, timing.allDay, timing.timeZone);
  }
  if (record.assignees !== undefined) {
    event.attendees = record.assignees.map((a) => ({
      email: a.email ?? a.platformUserId,
      displayName: a.displayName,
      responseStatus: 'needsAction' as const,
      optional: false,
      organizer: false,
    }));
  }
  return event;
}

/** Instant → GcalWhen (date for all-day, RFC3339 dateTime otherwise). */
export function instantToWhen(instant: number, allDay: boolean, timeZone: string | null): GcalWhen {
  if (allDay) {
    const d = new Date(instant);
    const p = (n: number, w = 2): string => String(n).padStart(w, '0');
    return { date: `${p(d.getUTCFullYear(), 4)}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}` };
  }
  return { dateTime: new Date(instant).toISOString(), ...(timeZone !== null ? { timeZone } : {}) };
}

/** GcalEvent → IcsEvent (ICS export path). */
export function gcalEventToIcs(event: GcalEvent, calendarId: string): IcsEvent {
  const start = parseWhen(event.start);
  const end = parseWhen(event.end);
  return {
    uid: event.iCalUID ?? event.id,
    summary: event.summary ?? '',
    description: event.description ?? '',
    location: event.location,
    start: start.instant,
    end: end.instant,
    allDay: start.allDay,
    timeZone: start.timeZone,
    rrule: event.recurrence !== null && event.recurrence.length > 0 ? event.recurrence[0]!.replace(/^RRULE:/i, '') : null,
    exdates: [],
    organizer: event.organizer !== null ? event.organizer.email : null,
    attendees: event.attendees.map((a) => (a.displayName !== null ? `${a.displayName} <${a.email}>` : a.email)),
    status: event.status === 'cancelled' ? 'CANCELLED' : event.status === 'tentative' ? 'TENTATIVE' : 'CONFIRMED',
    transparency: event.transparency,
    sequence: event.sequence,
    createdAt: event.created !== null ? Date.parse(event.created) || null : null,
    lastModified: event.updated !== null ? Date.parse(event.updated) || null : null,
    extras: [],
  };
}

/** IcsEvent → partial GcalEvent (ICS import path). */
export function icsToGcalEvent(ics: IcsEvent): Partial<GcalEvent> {
  return {
    summary: ics.summary,
    description: ics.description,
    location: ics.location ?? undefined,
    start: instantToWhen(ics.start, ics.allDay, ics.timeZone),
    end: instantToWhen(ics.end, ics.allDay, ics.timeZone),
    recurrence: ics.rrule !== null ? [`RRULE:${ics.rrule}`] : undefined,
    attendees: ics.attendees.map((a) => {
      const email = /<(.+)>/.exec(a)?.[1] ?? a;
      const cn = /^(.*)<.+>$/.exec(a)?.[1] ?? null;
      return {
        email,
        displayName: cn,
        responseStatus: 'needsAction' as const,
        optional: false,
        organizer: false,
      };
    }),
    status: ics.status === 'CANCELLED' ? 'cancelled' : ics.status === 'TENTATIVE' ? 'tentative' : 'confirmed',
  };
}

/** Attendee list summary for policy gate params (emails only). */
export function attendeeEmails(attendees: readonly GcalAttendee[]): string[] {
  return attendees.map((a) => a.email);
}
