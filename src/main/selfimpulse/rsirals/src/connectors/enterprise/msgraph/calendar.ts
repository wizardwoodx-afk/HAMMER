/**
 * Outlook Calendar operations (enterprise msgraph): calendar view + list,
 * event CRUD, and getSchedule (free/busy) — all available app-only (shared
 * calendars) and delegated (user calendars via OBO).
 */
import type { GraphApiClient } from './graph-client.js';
import type { OnBehalfOfUser } from '../../core/ports.js';
import { GraphEventSchema, GraphScheduleItemSchema, parseGraphPayload } from './schemas.js';
import type { GraphEvent, GraphScheduleItem } from './schemas.js';
import { graphEventToRecord, recordToGraphEventBody } from './mapper.js';
import type { NormalizedRecord, RecordPatch } from '../../core/schemas/record.js';

/** Calendar selector: 'me' (delegated) or a user principal / calendar id. */
export interface CalendarRef {
  user: string;
  /** Specific calendar id (default: user's primary calendar). */
  calendarId?: string;
}

/** Input for the calendar view window. */
export interface CalendarWindow {
  startAt: number;
  endAt: number;
}

/** Schedule availability input (getSchedule). */
export interface ScheduleInput {
  mailbox: { user: string };
  schedules: string[];
  startAt: number;
  endAt: number;
  intervalMinutes?: number;
}

/**
 * CalendarOps — events CRUD + view + schedule. Records map onto the
 * NormalizedRecord 'event' kind via the mapper for the DataConnector surface.
 */
export class CalendarOps {
  constructor(private readonly graph: GraphApiClient) {}

  private calendarPath(cal: CalendarRef): string {
    const userPath = cal.user === 'me' ? '/me' : `/users/${encodeURIComponent(cal.user)}`;
    return cal.calendarId !== undefined ? `${userPath}/calendars/${encodeURIComponent(cal.calendarId)}` : `${userPath}/calendar`;
  }

  /** Calendar view (occurrences inside a window — expanded recurrences). */
  async view(cal: CalendarRef, window: CalendarWindow, opts: { top?: number; delegatedUser?: OnBehalfOfUser } = {}, signal?: AbortSignal): Promise<GraphEvent[]> {
    const raw = await this.graph.get<{ value: unknown[] }>(`${this.calendarPath(cal)}/calendarView`, {
      query: {
        startDateTime: new Date(window.startAt).toISOString(),
        endDateTime: new Date(window.endAt).toISOString(),
        $top: opts.top ?? 50,
        $orderby: 'start/dateTime',
      },
      delegatedUser: opts.delegatedUser,
      signal,
    });
    return (raw.value ?? []).map((e) => parseGraphPayload(GraphEventSchema, e, 'calendar event'));
  }

  /** List events (raw events, no recurrence expansion). */
  async list(cal: CalendarRef, opts: { top?: number; filter?: string | null; delegatedUser?: OnBehalfOfUser; signal?: AbortSignal } = {}): Promise<GraphEvent[]> {
    const raw = await this.graph.get<{ value: unknown[] }>(`${this.calendarPath(cal)}/events`, {
      query: { $top: opts.top ?? 50, ...(opts.filter ? { $filter: opts.filter } : {}) },
      delegatedUser: opts.delegatedUser,
      signal: opts.signal,
    });
    return (raw.value ?? []).map((e) => parseGraphPayload(GraphEventSchema, e, 'calendar event'));
  }

  /** Get one event. */
  async get(cal: CalendarRef, eventId: string, delegatedUser?: OnBehalfOfUser, signal?: AbortSignal): Promise<GraphEvent> {
    const raw = await this.graph.get<unknown>(`${this.calendarPath(cal)}/events/${encodeURIComponent(eventId)}`, { delegatedUser, signal });
    return parseGraphPayload(GraphEventSchema, raw, 'calendar event');
  }

  /** Create an event. */
  async create(cal: CalendarRef, input: { title: string; description?: string; timing: { startAt: number; endAt: number | null; timeZone?: string | null }; attendees?: NormalizedRecord['assignees']; location?: string | null; delegatedUser?: OnBehalfOfUser }, signal?: AbortSignal): Promise<GraphEvent> {
    const body = recordToGraphEventBody({
      title: input.title,
      description: input.description,
      timing: input.timing,
      attendees: input.attendees,
      location: input.location,
    });
    const raw = await this.graph.post<unknown>(`${this.calendarPath(cal)}/events`, body, { delegatedUser: input.delegatedUser, signal });
    return parseGraphPayload(GraphEventSchema, raw, 'calendar event');
  }

  /** Update an event (patch fields). */
  async update(cal: CalendarRef, eventId: string, patch: RecordPatch, delegatedUser?: OnBehalfOfUser, signal?: AbortSignal): Promise<GraphEvent> {
    const body: Record<string, unknown> = {};
    if (patch.title !== undefined) body['subject'] = patch.title;
    if (patch.description !== undefined) body['body'] = { contentType: 'html', content: patch.description.replaceAll('\n', '<br>') };
    if (patch.timing !== null && patch.timing !== undefined) {
      body['start'] = { dateTime: new Date(patch.timing.startAt).toISOString(), timeZone: patch.timing.timeZone ?? 'UTC' };
      body['end'] = { dateTime: new Date(patch.timing.endAt ?? patch.timing.startAt + 3_600_000).toISOString(), timeZone: patch.timing.timeZone ?? 'UTC' };
    }
    if (patch.assignees !== undefined) {
      body['attendees'] = patch.assignees.map((a) => ({ emailAddress: { address: a.email ?? a.platformUserId, name: a.displayName ?? a.platformUserId } }));
    }
    const raw = await this.graph.patch<unknown>(`${this.calendarPath(cal)}/events/${encodeURIComponent(eventId)}`, body, { delegatedUser, signal });
    return parseGraphPayload(GraphEventSchema, raw, 'calendar event');
  }

  /** Delete (cancel) an event. */
  async remove(cal: CalendarRef, eventId: string, delegatedUser?: OnBehalfOfUser, signal?: AbortSignal): Promise<void> {
    await this.graph.delete(`${this.calendarPath(cal)}/events/${encodeURIComponent(eventId)}`, { delegatedUser, signal });
  }

  /** getSchedule — free/busy for a set of principals (schedules). */
  async getSchedule(input: ScheduleInput, delegatedUser?: OnBehalfOfUser, signal?: AbortSignal): Promise<GraphScheduleItem[]> {
    const userPath = input.mailbox.user === 'me' ? '/me' : `/users/${encodeURIComponent(input.mailbox.user)}`;
    const raw = await this.graph.post<{ value: unknown[] }>(`${userPath}/calendar/getSchedule`, {
      schedules: input.schedules,
      startTime: { dateTime: new Date(input.startAt).toISOString(), timeZone: 'UTC' },
      endTime: { dateTime: new Date(input.endAt).toISOString(), timeZone: 'UTC' },
      availabilityViewInterval: input.intervalMinutes ?? 30,
    }, { delegatedUser, signal });
    return (raw.value ?? []).map((s) => parseGraphPayload(GraphScheduleItemSchema, s, 'schedule item'));
  }

  /** Event → NormalizedRecord (DataConnector mapping). */
  static toRecord(event: GraphEvent, now?: number): NormalizedRecord {
    return graphEventToRecord(event, now);
  }
}
