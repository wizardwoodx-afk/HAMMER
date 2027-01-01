/**
 * Google Calendar personal platform client: calendarList, events list
 * (timeMin/timeMax windows + syncToken incremental sync + pageToken),
 * event get/insert/patch/delete (attendees, reminders, conference data),
 * and freebusy queries — behind the `GcalendarPlatformClient` port.
 */
import { RestJsonClient, requireJson, type HttpFetch } from '../data-core/http.js';
import { fetchHttpFetch } from '../data-core/http.js';
import type { AuthProvider } from '../../core/ports.js';

/** A calendar entry (calendarList resource). */
export interface GcalCalendar {
  id: string;
  summary: string;
  description: string | null;
  timeZone: string | null;
  primary: boolean;
  accessRole: string;
  backgroundColor: string | null;
}

/** Event attendee. */
export interface GcalAttendee {
  email: string;
  displayName: string | null;
  responseStatus: 'accepted' | 'declined' | 'needsAction' | 'tentative' | 'unknown';
  optional: boolean;
  organizer: boolean;
}

/** Event reminder override. */
export interface GcalReminder {
  method: 'email' | 'popup';
  minutes: number;
}

/** Conference (meet) data attached to an event. */
export interface GcalConferenceData {
  createRequest?: { requestId: string; conferenceSolutionKey: { type: string } };
  conferenceId: string | null;
  entryPoints: Array<{ entryPointType: string; uri: string }>;
}

/** A calendar event resource (the subset consumed + produced). */
export interface GcalEvent {
  id: string;
  iCalUID: string | null;
  summary: string | null;
  description: string | null;
  location: string | null;
  start: GcalWhen;
  end: GcalWhen;
  attendees: GcalAttendee[];
  recurrence: string[] | null;
  reminders: { useDefault: boolean; overrides: GcalReminder[] } | null;
  conferenceData: GcalConferenceData | null;
  status: 'confirmed' | 'tentative' | 'cancelled' | 'unknown';
  created: string | null;
  updated: string | null;
  htmlLink: string | null;
  sequence: number;
  organizer: { email: string; displayName: string | null } | null;
  transparency: string | null;
  visibility: string | null;
}

/** A start/end value: date (all-day) or dateTime (+timeZone). */
export interface GcalWhen {
  date?: string;
  dateTime?: string;
  timeZone?: string;
}

/** One page of events. */
export interface GcalEventPage {
  events: GcalEvent[];
  nextPageToken: string | null;
  nextSyncToken: string | null;
}

/** One free/busy block. */
export interface GcalBusyBlock {
  start: string;
  end: string;
}

/** Free/busy result per calendar. */
export interface GcalFreeBusy {
  calendars: Record<string, { busy: GcalBusyBlock[]; errors?: string[] }>;
}

/**
 * The Google Calendar platform port.
 */
export interface GcalendarPlatformClient {
  /** GET /calendar/v3/users/me/calendarList — liveness probe. */
  listCalendars(signal?: AbortSignal): Promise<GcalCalendar[]>;
  /** GET events with window/syncToken/pagination. */
  listEvents(opts: {
    calendarId: string;
    timeMin?: number | null;
    timeMax?: number | null;
    syncToken?: string | null;
    pageToken?: string | null;
    maxResults?: number;
    showDeleted?: boolean;
  }, signal?: AbortSignal): Promise<GcalEventPage>;
  /** GET events/{id}. */
  getEvent(calendarId: string, eventId: string, signal?: AbortSignal): Promise<GcalEvent | null>;
  /** POST events (insert). */
  insertEvent(calendarId: string, event: Partial<GcalEvent>, signal?: AbortSignal): Promise<GcalEvent>;
  /** PATCH events/{id}. */
  patchEvent(calendarId: string, eventId: string, patch: Partial<GcalEvent>, signal?: AbortSignal): Promise<GcalEvent>;
  /** DELETE events/{id}. */
  deleteEvent(calendarId: string, eventId: string, signal?: AbortSignal): Promise<void>;
  /** POST freeBusy query. */
  freeBusy(opts: { calendarIds: readonly string[]; timeMin: number; timeMax: number }, signal?: AbortSignal): Promise<GcalFreeBusy>;
}

/** Client options. */
export interface GcalendarClientOptions {
  auth: AuthProvider;
  fetch?: HttpFetch;
  baseUrl?: string;
  now?: () => number;
}

/** Fetch-based Google Calendar client. */
export class GcalendarHttpClient implements GcalendarPlatformClient {
  private readonly rest: RestJsonClient;

  constructor(opts: GcalendarClientOptions) {
    this.rest = new RestJsonClient({
      platform: 'gcalendar',
      baseUrl: opts.baseUrl ?? 'https://www.googleapis.com',
      auth: opts.auth,
      fetch: opts.fetch ?? fetchHttpFetch,
      now: opts.now,
    });
  }

  /** Rate-limit model. */
  get limits(): RestJsonClient['limits'] {
    return this.rest.limits;
  }

  async listCalendars(signal?: AbortSignal): Promise<GcalCalendar[]> {
    const res = await this.rest.req({ path: '/calendar/v3/users/me/calendarList', signal }, signal);
    const json = requireJson(res, 'gcalendar', 'listCalendars');
    const items = Array.isArray(json['items']) ? (json['items'] as Array<Record<string, unknown>>) : [];
    return items.map((raw) => ({
      id: String(raw['id'] ?? ''),
      summary: String(raw['summary'] ?? ''),
      description: typeof raw['description'] === 'string' ? (raw['description'] as string) : null,
      timeZone: typeof raw['timeZone'] === 'string' ? (raw['timeZone'] as string) : null,
      primary: raw['primary'] === true,
      accessRole: String(raw['accessRole'] ?? 'reader'),
      backgroundColor: typeof raw['backgroundColor'] === 'string' ? (raw['backgroundColor'] as string) : null,
    }));
  }

  async listEvents(opts: {
    calendarId: string;
    timeMin?: number | null;
    timeMax?: number | null;
    syncToken?: string | null;
    pageToken?: string | null;
    maxResults?: number;
    showDeleted?: boolean;
  }, signal?: AbortSignal): Promise<GcalEventPage> {
    const query: Record<string, string | number | boolean | undefined> = {
      maxResults: opts.maxResults ?? 50,
      showDeleted: opts.showDeleted ?? undefined,
      pageToken: opts.pageToken ?? undefined,
      syncToken: opts.syncToken ?? undefined,
      timeMin: opts.timeMin !== null && opts.timeMin !== undefined && !opts.syncToken ? new Date(opts.timeMin).toISOString() : undefined,
      timeMax: opts.timeMax !== null && opts.timeMax !== undefined && !opts.syncToken ? new Date(opts.timeMax).toISOString() : undefined,
    };
    const res = await this.rest.req({
      path: `/calendar/v3/calendars/${encodeURIComponent(opts.calendarId)}/events`,
      query,
      signal,
      allowStatuses: [410],
    }, signal);
    if (res.status === 410) {
      // sync token expired: signal callers to full-resync
      return { events: [], nextPageToken: null, nextSyncToken: null };
    }
    const json = requireJson(res, 'gcalendar', 'listEvents');
    const items = Array.isArray(json['items']) ? (json['items'] as Array<Record<string, unknown>>) : [];
    return {
      events: items.map(parseGcalEvent),
      nextPageToken: typeof json['nextPageToken'] === 'string' ? (json['nextPageToken'] as string) : null,
      nextSyncToken: typeof json['nextSyncToken'] === 'string' ? (json['nextSyncToken'] as string) : null,
    };
  }

  async getEvent(calendarId: string, eventId: string, signal?: AbortSignal): Promise<GcalEvent | null> {
    const res = await this.rest.req({
      path: `/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      signal,
      allowStatuses: [404],
    }, signal);
    if (res.status === 404) return null;
    const json = requireJson(res, 'gcalendar', 'getEvent');
    return parseGcalEvent(json);
  }

  async insertEvent(calendarId: string, event: Partial<GcalEvent>, signal?: AbortSignal): Promise<GcalEvent> {
    const res = await this.rest.req({
      method: 'POST',
      path: `/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
      json: serializeGcalEvent(event),
      query: { conferenceDataVersion: 1 },
      signal,
    }, signal);
    const json = requireJson(res, 'gcalendar', 'insertEvent');
    return parseGcalEvent(json);
  }

  async patchEvent(calendarId: string, eventId: string, patch: Partial<GcalEvent>, signal?: AbortSignal): Promise<GcalEvent> {
    const res = await this.rest.req({
      method: 'PATCH',
      path: `/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      json: serializeGcalEvent(patch),
      query: { conferenceDataVersion: 1 },
      signal,
    }, signal);
    const json = requireJson(res, 'gcalendar', 'patchEvent');
    return parseGcalEvent(json);
  }

  async deleteEvent(calendarId: string, eventId: string, signal?: AbortSignal): Promise<void> {
    await this.rest.req({
      method: 'DELETE',
      path: `/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      signal,
    }, signal);
  }

  async freeBusy(opts: { calendarIds: readonly string[]; timeMin: number; timeMax: number }, signal?: AbortSignal): Promise<GcalFreeBusy> {
    const res = await this.rest.req({
      method: 'POST',
      path: '/calendar/v3/freeBusy',
      json: {
        timeMin: new Date(opts.timeMin).toISOString(),
        timeMax: new Date(opts.timeMax).toISOString(),
        items: opts.calendarIds.map((id) => ({ id })),
      },
      signal,
    }, signal);
    const json = requireJson(res, 'gcalendar', 'freeBusy');
    const calendarsRaw = (json['calendars'] ?? {}) as Record<string, Record<string, unknown>>;
    const calendars: GcalFreeBusy['calendars'] = {};
    for (const [id, raw] of Object.entries(calendarsRaw)) {
      const busy = Array.isArray(raw['busy']) ? (raw['busy'] as Array<Record<string, unknown>>) : [];
      calendars[id] = {
        busy: busy.map((b) => ({ start: String(b['start'] ?? ''), end: String(b['end'] ?? '') })),
        ...(Array.isArray(raw['errors']) ? { errors: (raw['errors'] as Array<Record<string, unknown>>).map((e) => String(e['reason'] ?? '')) } : {}),
      };
    }
    return { calendars };
  }
}

/** Parse a raw event resource. */
export function parseGcalEvent(raw: Record<string, unknown>): GcalEvent {
  const attendeesRaw = Array.isArray(raw['attendees']) ? (raw['attendees'] as Array<Record<string, unknown>>) : [];
  const remindersRaw = raw['reminders'] as Record<string, unknown> | undefined;
  const conferenceRaw = raw['conferenceData'] as Record<string, unknown> | undefined;
  const organizerRaw = raw['organizer'] as Record<string, unknown> | undefined;
  const startRaw = (raw['start'] ?? {}) as Record<string, unknown>;
  const endRaw = (raw['end'] ?? {}) as Record<string, unknown>;
  const status = String(raw['status'] ?? 'confirmed');
  return {
    id: String(raw['id'] ?? ''),
    iCalUID: typeof raw['iCalUID'] === 'string' ? (raw['iCalUID'] as string) : null,
    summary: typeof raw['summary'] === 'string' ? (raw['summary'] as string) : null,
    description: typeof raw['description'] === 'string' ? (raw['description'] as string) : null,
    location: typeof raw['location'] === 'string' ? (raw['location'] as string) : null,
    start: {
      ...(typeof startRaw['date'] === 'string' ? { date: startRaw['date'] as string } : {}),
      ...(typeof startRaw['dateTime'] === 'string' ? { dateTime: startRaw['dateTime'] as string } : {}),
      ...(typeof startRaw['timeZone'] === 'string' ? { timeZone: startRaw['timeZone'] as string } : {}),
    },
    end: {
      ...(typeof endRaw['date'] === 'string' ? { date: endRaw['date'] as string } : {}),
      ...(typeof endRaw['dateTime'] === 'string' ? { dateTime: endRaw['dateTime'] as string } : {}),
      ...(typeof endRaw['timeZone'] === 'string' ? { timeZone: endRaw['timeZone'] as string } : {}),
    },
    attendees: attendeesRaw.map((a) => ({
      email: String(a['email'] ?? ''),
      displayName: typeof a['displayName'] === 'string' ? (a['displayName'] as string) : null,
      responseStatus: normalizeResponseStatus(String(a['responseStatus'] ?? 'needsAction')),
      optional: a['optional'] === true,
      organizer: a['organizer'] === true,
    })),
    recurrence: Array.isArray(raw['recurrence']) ? (raw['recurrence'] as unknown[]).map(String) : null,
    reminders: remindersRaw
      ? {
          useDefault: remindersRaw['useDefault'] === true,
          overrides: Array.isArray(remindersRaw['overrides'])
            ? (remindersRaw['overrides'] as Array<Record<string, unknown>>).map((o) => ({
                method: o['method'] === 'email' ? 'email' as const : 'popup' as const,
                minutes: Number(o['minutes'] ?? 0),
              }))
            : [],
        }
      : null,
    conferenceData: conferenceRaw
      ? {
          ...(conferenceRaw['createRequest'] !== undefined
            ? {
                createRequest: {
                  requestId: String((conferenceRaw['createRequest'] as Record<string, unknown>)['requestId'] ?? ''),
                  conferenceSolutionKey: { type: String(((conferenceRaw['createRequest'] as Record<string, unknown>)['conferenceSolutionKey'] as Record<string, unknown> | undefined)?.['type'] ?? 'hangoutsMeet') },
                },
              }
            : {}),
          conferenceId: typeof conferenceRaw['conferenceId'] === 'string' ? (conferenceRaw['conferenceId'] as string) : null,
          entryPoints: Array.isArray(conferenceRaw['entryPoints'])
            ? (conferenceRaw['entryPoints'] as Array<Record<string, unknown>>).map((e) => ({
                entryPointType: String(e['entryPointType'] ?? 'video'),
                uri: String(e['uri'] ?? ''),
              }))
            : [],
        }
      : null,
    status: status === 'confirmed' || status === 'tentative' || status === 'cancelled' ? status : 'unknown',
    created: typeof raw['created'] === 'string' ? (raw['created'] as string) : null,
    updated: typeof raw['updated'] === 'string' ? (raw['updated'] as string) : null,
    htmlLink: typeof raw['htmlLink'] === 'string' ? (raw['htmlLink'] as string) : null,
    sequence: Number(raw['sequence'] ?? 0) || 0,
    organizer: organizerRaw
      ? { email: String(organizerRaw['email'] ?? ''), displayName: typeof organizerRaw['displayName'] === 'string' ? (organizerRaw['displayName'] as string) : null }
      : null,
    transparency: typeof raw['transparency'] === 'string' ? (raw['transparency'] as string) : null,
    visibility: typeof raw['visibility'] === 'string' ? (raw['visibility'] as string) : null,
  };
}

/** Serialize a partial event for insert/patch (only defined fields go out). */
export function serializeGcalEvent(event: Partial<GcalEvent>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (event.summary !== undefined) out['summary'] = event.summary;
  if (event.description !== undefined) out['description'] = event.description;
  if (event.location !== undefined) out['location'] = event.location;
  if (event.start !== undefined) out['start'] = event.start;
  if (event.end !== undefined) out['end'] = event.end;
  if (event.attendees !== undefined) out['attendees'] = event.attendees.map((a) => ({ email: a.email, displayName: a.displayName ?? undefined, optional: a.optional || undefined }));
  if (event.recurrence !== undefined) out['recurrence'] = event.recurrence;
  if (event.reminders !== undefined && event.reminders !== null) {
    const reminders = event.reminders;
    out['reminders'] = {
      useDefault: reminders.useDefault,
      ...(reminders.overrides.length > 0
        ? { overrides: reminders.overrides.map((o) => ({ method: o.method, minutes: o.minutes })) }
        : {}),
    };
  }
  if (event.conferenceData !== undefined && event.conferenceData !== null) {
    const conference = event.conferenceData;
    const cd: Record<string, unknown> = {};
    if (conference.createRequest !== undefined) {
      cd['createRequest'] = {
        requestId: conference.createRequest.requestId,
        conferenceSolutionKey: { type: conference.createRequest.conferenceSolutionKey.type },
      };
    }
    if (conference.entryPoints.length > 0) {
      cd['entryPoints'] = conference.entryPoints;
    }
    out['conferenceData'] = cd;
  }
  if (event.status !== undefined) out['status'] = event.status;
  if (event.sequence !== undefined) out['sequence'] = event.sequence;
  if (event.transparency !== undefined) out['transparency'] = event.transparency;
  if (event.visibility !== undefined) out['visibility'] = event.visibility;
  return out;
}

/** Normalize an attendee response status. */
function normalizeResponseStatus(value: string): GcalAttendee['responseStatus'] {
  return value === 'accepted' || value === 'declined' || value === 'tentative' ? value : value === 'needsAction' ? 'needsAction' : 'unknown';
}
