/**
 * Google Calendar personal connector: implements the core DataConnector port —
 * calendar list, event listing with timeMin/timeMax windows and pageToken
 * cursors, event CRUD with attendees/reminders/conference data, free/busy
 * queries, ICS import/export (ics.ts engine + RRULE expansion), policy-gated
 * deletes, and incremental sync via the events syncToken feed.
 */
import { BaseDataConnector, dataOptionsFromConfig, type DataConnectorBaseOptions } from '../data-core/base.js';
import type {
  ConnectorCapabilities,
  ConnectorContext,
  ConnectorMetadata,
  DataConnector,
} from '../../core/ports.js';
import type {
  CreateRecordInput,
  NormalizedRecord,
  RecordKind,
  RecordPage,
  RecordPatch,
  RecordQuery,
} from '../../core/schemas/record.js';
import { NormalizedRecordSchema } from '../../core/schemas/record.js';
import { ConnectorValidationError } from '../../core/errors/index.js';
import { OAuth2PkceFlow, type OAuth2ProviderConfig, type OAuthHttpClient } from '../../core/auth/oauth2.js';
import { GcalendarHttpClient, type GcalCalendar, type GcalFreeBusy, type GcalendarPlatformClient } from './client.js';
import { fetchHttpFetch } from '../data-core/http.js';
import { mapGcalEvent, recordToGcalEvent, gcalEventToIcs, icsToGcalEvent, attendeeEmails, type GcalRecordFields } from './mappers.js';
import { parseIcs, serializeIcs, expandOccurrences, type IcsCalendar, type IcsEvent, type Occurrence } from './ics.js';

/** Calendar record kinds. */
export const GCAL_KINDS: readonly RecordKind[] = ['event'];

/** Calendar connector config. */
export interface GcalendarConnectorConfig {
  /** Primary calendar scope (default 'primary'). */
  calendarId?: string;
  /** Default window for listRecords (days, default 30). */
  windowDays?: number;
  /** Default timezone for created events (IANA id). */
  defaultTimeZone?: string;
}

/** Connector options. */
export interface GcalendarConnectorOptions extends DataConnectorBaseOptions {
  client?: GcalendarPlatformClient;
}

/** Parse the gcalendar config record. */
export function parseGcalendarConfig(config: Record<string, unknown>): GcalendarConnectorConfig {
  const calendarId = config['calendarId'];
  const windowDays = config['windowDays'];
  const defaultTimeZone = config['defaultTimeZone'];
  return {
    calendarId: typeof calendarId === 'string' && calendarId.length > 0 ? calendarId : 'primary',
    windowDays: typeof windowDays === 'number' && Number.isFinite(windowDays) && windowDays > 0 ? windowDays : 30,
    defaultTimeZone: typeof defaultTimeZone === 'string' ? defaultTimeZone : undefined,
  };
}

/** Capabilities. */
export function gcalendarCapabilities(): ConnectorCapabilities {
  return {
    sendMessages: false,
    receiveMessages: false,
    typing: false,
    threads: false,
    reactions: false,
    presence: false,
    channelEnumeration: true,
    editMessages: true,
    deleteMessages: true,
    mentionLookup: false,
    dataRecords: true,
    fileUpload: false,
    history: true,
    maxMessageLength: 0,
    maxAttachments: 0,
    maxFileSizeBytes: 0,
  };
}

/** Cursor payload for listRecords (pageToken + syncToken). */
interface GcalCursor {
  pageToken: string | null;
  syncToken: string | null;
}

/**
 * GcalendarConnector — the personal Google Calendar DataConnector.
 */
export class GcalendarConnector extends BaseDataConnector implements DataConnector {
  readonly capabilities = gcalendarCapabilities();
  readonly metadata: ConnectorMetadata = {
    platformId: 'gcalendar',
    displayName: 'Google Calendar (personal)',
    description: 'Personal Calendar: events CRUD, free/busy, ICS import/export, RRULE expansion, syncToken sync',
    mode: 'personal',
    version: '1.0.0',
    authKinds: ['oauth2-pkce'],
    features: ['events-crud', 'freebusy', 'ics-import-export', 'rrule-expansion', 'timezone-handling', 'syncToken-sync'],
    docsUrl: 'https://developers.google.com/calendar/api/v3/reference',
  };

  readonly config: GcalendarConnectorConfig;
  private readonly client: GcalendarPlatformClient;
  private calendarsLoaded = false;
  private calendarById = new Map<string, GcalCalendar>();

  constructor(ctx: ConnectorContext, opts: GcalendarConnectorOptions = {}) {
    super(ctx, 'gcalendar', { ...dataOptionsFromConfig(ctx.config), ...opts });
    this.config = parseGcalendarConfig(ctx.config);
    this.client = opts.client ?? new GcalendarHttpClient({ auth: ctx.auth, fetch: fetchHttpFetch, now: () => this.clock.now() });
  }

  /* ---------------- DataConnector: reads ---------------- */

  /** List events as 'event' records (window + pageToken/syncToken cursor). */
  async listRecords(query: RecordQuery, signal?: AbortSignal): Promise<RecordPage> {
    this.requireActive();
    await this.ensureCalendars(signal);
    const cursor = parseCursor(query.cursor);
    const windowDays = this.config.windowDays ?? 30;
    const timeMin = cursor !== null && cursor.syncToken !== null ? null : this.clock.now() - windowDays * 24 * 3600_000;
    const timeMax = cursor !== null && cursor.syncToken !== null ? null : this.clock.now() + windowDays * 24 * 3600_000;
    const page = await this.client.listEvents(
      {
        calendarId: this.config.calendarId!,
        timeMin,
        timeMax,
        syncToken: cursor?.syncToken ?? null,
        pageToken: cursor?.pageToken ?? null,
        maxResults: query.limit,
        showDeleted: false,
      },
      signal,
    );
    return {
      records: page.events.map((e) => mapGcalEvent(e, this.config.calendarId!)),
      cursor: encodeCursor({ pageToken: page.nextPageToken, syncToken: page.nextSyncToken }),
      hasMore: page.nextPageToken !== null,
    };
  }

  /** Fetch one event. */
  async getRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<NormalizedRecord | null> {
    this.requireActive();
    this.assertKind(kind);
    const event = await this.client.getEvent(this.config.calendarId!, id, signal);
    return event === null ? null : mapGcalEvent(event, this.config.calendarId!);
  }

  /* ---------------- DataConnector: writes ---------------- */

  /** createRecord(kind 'event') = insert a calendar event. */
  async createRecord(input: CreateRecordInput, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.requireActive();
    this.assertKind(input.kind);
    const partial = recordToGcalEvent(input);
    const fields = (input.fields ?? {}) as Partial<GcalRecordFields>;
    if (fields.location !== undefined && fields.location !== null) partial.location = fields.location;
    if (fields.recurrenceRule !== undefined && fields.recurrenceRule !== null) {
      partial.recurrence = [`RRULE:${fields.recurrenceRule}`];
    }
    if (fields.reminders !== undefined) {
      partial.reminders = {
        useDefault: fields.reminders.useDefault,
        overrides: fields.reminders.overrides.map((o) => ({ method: o.method === 'email' ? 'email' : 'popup', minutes: o.minutes })),
      };
    }
    if (fields.createConference === true) {
      partial.conferenceData = {
        createRequest: {
          requestId: `${this.id}-${this.clock.now()}`,
          conferenceSolutionKey: { type: 'hangoutsMeet' },
        },
        conferenceId: null,
        entryPoints: [],
      };
    }
    await this.authorize('connector.gcalendar.createEvent', {
      calendarId: this.config.calendarId,
      summary: input.title.slice(0, 200),
      attendees: attendeeEmails(input.assignees.flatMap((a) => (a.email !== null ? [{ email: a.email, displayName: a.displayName, responseStatus: 'needsAction' as const, optional: false, organizer: false }] : []))),
      allDay: input.timing?.allDay ?? false,
    });
    const inserted = await this.client.insertEvent(this.config.calendarId!, partial, signal);
    const record = mapGcalEvent(inserted, this.config.calendarId!);
    await this.fireRecordChange(record, 'created');
    return record;
  }

  /** updateRecord — patch timing/attendees/summary/reminders via fieldPatch. */
  async updateRecord(kind: RecordKind, id: string, patch: RecordPatch, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.requireActive();
    this.assertKind(kind);
    const gcalPatch = recordToGcalEvent({
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.assignees !== undefined
        ? {
            assignees: patch.assignees.map((a) => ({
              platformUserId: a.email ?? a.platformUserId,
              displayName: a.displayName,
              email: a.email ?? a.platformUserId,
            })),
          }
        : {}),
      ...(patch.timing !== undefined ? { timing: patch.timing } : {}),
    });
    const fp = patch.fieldPatch ?? {};
    if (fp['location'] !== undefined) gcalPatch.location = String(fp['location']);
    if (fp['recurrenceRule'] !== undefined) {
      gcalPatch.recurrence = fp['recurrenceRule'] === null ? [] : [`RRULE:${String(fp['recurrenceRule'])}`];
    }
    if (fp['status'] !== undefined) {
      gcalPatch.status = fp['status'] === 'cancelled' ? 'cancelled' : 'confirmed';
    }
    await this.authorize('connector.gcalendar.updateEvent', { id, fields: Object.keys(gcalPatch) });
    const updated = await this.client.patchEvent(this.config.calendarId!, id, gcalPatch, signal);
    const record = mapGcalEvent(updated, this.config.calendarId!);
    await this.fireRecordChange(record, 'updated');
    return record;
  }

  /** deleteRecord — policy gated. */
  async deleteRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<void> {
    this.requireActive();
    this.assertKind(kind);
    await this.authorize('connector.gcalendar.deleteEvent', { id, calendarId: this.config.calendarId });
    await this.client.deleteEvent(this.config.calendarId!, id, signal);
    await this.fireRecordChange(deletedStub(id, this.config.calendarId!), 'deleted');
  }

  /* ---------------- Calendar-specific surface ---------------- */

  /** List the user's calendars. */
  async listCalendars(signal?: AbortSignal): Promise<GcalCalendar[]> {
    this.requireActive();
    await this.ensureCalendars(signal, true);
    return [...this.calendarById.values()];
  }

  /** Free/busy query across calendars. */
  async freeBusy(opts: { calendarIds?: readonly string[]; timeMin?: number; timeMax?: number }, signal?: AbortSignal): Promise<GcalFreeBusy> {
    this.requireActive();
    const ids = opts.calendarIds ?? [this.config.calendarId!];
    return this.client.freeBusy(
      {
        calendarIds: ids,
        timeMin: opts.timeMin ?? this.clock.now(),
        timeMax: opts.timeMax ?? this.clock.now() + 7 * 24 * 3600_000,
      },
      signal,
    );
  }

  /** Expand a recurring record into occurrences in a window. */
  async expandRecurrence(record: NormalizedRecord, windowStart: number, windowEnd: number): Promise<Occurrence[]> {
    this.requireActive();
    const fields = record.fields as Partial<GcalRecordFields>;
    const ics: IcsEvent = {
      uid: fields.iCalUID ?? record.id,
      summary: record.title,
      description: record.description,
      location: fields.location ?? null,
      start: record.timing?.startAt ?? 0,
      end: record.timing?.endAt ?? record.timing?.startAt ?? 0,
      allDay: record.timing?.allDay ?? false,
      timeZone: record.timing?.timeZone ?? null,
      rrule: fields.recurrenceRule ?? null,
      exdates: [],
      organizer: null,
      attendees: record.assignees.map((a) => a.email ?? a.platformUserId),
      status: record.status === 'cancelled' ? 'CANCELLED' : 'CONFIRMED',
      transparency: null,
      sequence: record.version - 1,
      createdAt: record.createdAt,
      lastModified: record.updatedAt,
      extras: [],
    };
    return expandOccurrences(ics, windowStart, windowEnd);
  }

  /** Export a window of events to an ICS calendar string. */
  async exportIcs(opts: { timeMin?: number; timeMax?: number } = {}, signal?: AbortSignal): Promise<string> {
    this.requireActive();
    const timeMin = opts.timeMin ?? this.clock.now() - 30 * 24 * 3600_000;
    const timeMax = opts.timeMax ?? this.clock.now() + 30 * 24 * 3600_000;
    const page = await this.client.listEvents({ calendarId: this.config.calendarId!, timeMin, timeMax, maxResults: 250 }, signal);
    const calendar: IcsCalendar = {
      version: '2.0',
      prodId: '-//RSIRALS//personal-calendar//EN',
      timeZoneIds: [],
      events: page.events.map((e) => gcalEventToIcs(e, this.config.calendarId!)),
    };
    return serializeIcs(calendar);
  }

  /** Import events from an ICS payload; returns the created records. */
  async importIcs(raw: string, signal?: AbortSignal): Promise<NormalizedRecord[]> {
    this.requireActive();
    const calendar = parseIcs(raw);
    const created: NormalizedRecord[] = [];
    for (const icsEvent of calendar.events) {
      await this.authorize('connector.gcalendar.importEvent', { uid: icsEvent.uid, summary: icsEvent.summary.slice(0, 200) });
      const inserted = await this.client.insertEvent(this.config.calendarId!, icsToGcalEvent(icsEvent), signal);
      const record = mapGcalEvent(inserted, this.config.calendarId!);
      created.push(record);
      await this.fireRecordChange(record, 'created');
    }
    return created;
  }

  /* ---------------- lifecycle + sync ---------------- */

  /** Probe: calendar list fetch. */
  protected async probe(signal?: AbortSignal): Promise<void> {
    await this.client.listCalendars(signal);
  }

  /** Incremental sync via events syncToken (full window when cold). */
  protected async runSync(signal?: AbortSignal): Promise<string | null> {
    const cursor = (await this.tracker.current());
    const page = await this.client.listEvents(
      {
        calendarId: this.config.calendarId!,
        syncToken: cursor,
        timeMin: cursor === null ? this.clock.now() - 7 * 24 * 3600_000 : null,
        timeMax: cursor === null ? this.clock.now() + 7 * 24 * 3600_000 : null,
        maxResults: 100,
        showDeleted: true,
      },
      signal,
    );
    for (const event of page.events) {
      const record = mapGcalEvent(event, this.config.calendarId!);
      if (event.status === 'cancelled') {
        await this.fireRecordChange({ ...record, deletedAt: this.clock.now() }, 'deleted');
      } else {
        await this.fireRecordChange(record, 'updated');
      }
    }
    return page.nextSyncToken;
  }

  /** Load calendars once. */
  private async ensureCalendars(signal?: AbortSignal, force = false): Promise<void> {
    if (this.calendarsLoaded && !force) return;
    const calendars = await this.client.listCalendars(signal);
    this.calendarById = new Map(calendars.map((c) => [c.id, c]));
    this.calendarsLoaded = true;
  }

  /** Reject non-event kinds. */
  private assertKind(kind: RecordKind): void {
    if (kind !== 'event') {
      throw new ConnectorValidationError(
        `gcalendar serves only 'event' records (requested '${kind}')`,
        'gcalendar',
        [{ path: 'kind', message: `expected one of ${GCAL_KINDS.join(', ')}` }],
      );
    }
  }
}

/* ------------------------------------------------------------------ */
/* OAuth2 wiring                                                       */
/* ------------------------------------------------------------------ */

/** Standard Calendar personal scopes. */
export const GCAL_SCOPES: readonly string[] = [
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.settings.readonly',
];

/** Build the OAuth2+PKCE flow for Google Calendar. */
export function calendarOAuthFlow(config: {
  clientId: string;
  redirectUri: string;
  scopes?: readonly string[];
  prompt: (url: string) => void;
  http: OAuthHttpClient;
  now?: () => number;
}): OAuth2PkceFlow {
  const provider: OAuth2ProviderConfig = {
    platformId: 'gcalendar',
    clientId: config.clientId,
    authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenEndpoint: 'https://oauth2.googleapis.com/token',
    redirectUri: config.redirectUri,
    scopes: config.scopes ?? GCAL_SCOPES,
    extraAuthParams: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
  };
  return new OAuth2PkceFlow(provider, ({ url }) => config.prompt(url), config.now ?? Date.now);
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

/** Encode a page/sync cursor payload. */
function encodeCursor(cursor: GcalCursor): string | null {
  if (cursor.pageToken === null && cursor.syncToken === null) return null;
  return JSON.stringify(cursor);
}

/** Decode a cursor payload (null when absent/corrupt). */
function parseCursor(raw: string | null | undefined): GcalCursor | null {
  if (raw === null || raw === undefined || raw.length === 0) return null;
  try {
    const parsed = JSON.parse(raw) as { pageToken?: unknown; syncToken?: unknown };
    return {
      pageToken: typeof parsed.pageToken === 'string' ? parsed.pageToken : null,
      syncToken: typeof parsed.syncToken === 'string' ? parsed.syncToken : null,
    };
  } catch {
    return null;
  }
}

/** Tombstone for deleted events. */
function deletedStub(eventId: string, calendarId: string): NormalizedRecord {
  const at = 0;
  return NormalizedRecordSchema.parse({
    id: eventId,
    platform: 'gcalendar',
    kind: 'event',
    title: '',
    description: '',
    status: 'cancelled',
    priority: 'none',
    assignees: [],
    reporter: null,
    labels: [calendarId],
    parentId: calendarId,
    url: null,
    attachments: [],
    timing: null,
    createdAt: at,
    updatedAt: at,
    deletedAt: at,
    version: 1,
    fields: { calendarId, deleted: true, iCalUID: null, location: null, recurrenceRule: null, reminders: { useDefault: true, overrides: [] }, conference: null, htmlLink: null, organizer: null, attendeeResponse: {}, transparency: null } satisfies Partial<GcalRecordFields>,
  });
}
