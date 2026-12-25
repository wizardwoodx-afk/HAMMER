/**
 * Google Calendar connector specs (offline, scripted HttpFetch): calendar list,
 * event listing inside timeMin/timeMax windows with pageToken cursors, event
 * CRUD (attendees, reminders, conference data, recurrence), free/busy, ICS
 * import/export surface, and syncToken incremental sync with cursor resume.
 */
import { describe, expect, it } from 'vitest';
import { GcalendarConnector, gcalendarCapabilities, GCAL_SCOPES, calendarOAuthFlow } from '../../../src/connectors/personal/gcalendar/index.js';
import { GcalendarHttpClient } from '../../../src/connectors/personal/gcalendar/client.js';
import { dataHarness, dataSafetyHarness, denyPolicy, FakeDataHttp, expectRejection, freezeSyncLoop, waitFor } from './helpers.js';
import { ConnectorPolicyDeniedError, ConnectorValidationError } from '../../../src/connectors/core/errors/index.js';
import { ScriptedOAuthHttpClient, tokenResponsePayload } from '../../../src/connectors/core/mock-kit/fake-auth.js';

/** A Google Calendar event resource fixture. */
function gcalEventJson(id: string, summary: string, opts: {
  start?: string;
  end?: string;
  allDay?: boolean;
  attendees?: Array<{ email: string; responseStatus?: string }>;
  recurrence?: string[];
  status?: string;
} = {}): Record<string, unknown> {
  const allDay = opts.allDay === true;
  return {
    id,
    iCalUID: `${id}@rsirals.local`,
    summary,
    description: `Description of ${summary}`,
    location: 'Berlin HQ',
    start: allDay ? { date: '2026-03-02' } : { dateTime: opts.start ?? '2026-03-02T09:00:00Z', timeZone: 'Europe/Berlin' },
    end: allDay ? { date: '2026-03-03' } : { dateTime: opts.end ?? '2026-03-02T10:00:00Z', timeZone: 'Europe/Berlin' },
    attendees: (opts.attendees ?? [{ email: 'alice@example.com', responseStatus: 'accepted' }]).map((a) => ({
      email: a.email,
      displayName: a.email.split('@')[0],
      responseStatus: a.responseStatus ?? 'needsAction',
      optional: false,
      organizer: false,
    })),
    recurrence: opts.recurrence ?? null,
    reminders: { useDefault: true, overrides: [{ method: 'popup', minutes: 10 }] },
    conferenceData: null,
    status: opts.status ?? 'confirmed',
    created: '2026-02-01T08:00:00Z',
    updated: '2026-02-05T08:00:00Z',
    htmlLink: `https://calendar.google.com/event?id=${id}`,
    sequence: 0,
    organizer: { email: 'me@example.com', displayName: 'Me' },
    transparency: null,
    visibility: null,
  };
}

/** The calendar list fixture. */
const CALENDARS_JSON = {
  items: [
    { id: 'primary', summary: 'Personal', primary: true, timeZone: 'Europe/Berlin', accessRole: 'owner' },
    { id: 'work@group.calendar.google.com', summary: 'Work', primary: false, timeZone: 'Europe/Berlin', accessRole: 'reader' },
  ],
};

/** Wire the standard Calendar route set. */
function wireCalRoutes(http: FakeDataHttp): void {
  http
    .stub('GET', '/calendar/v3/users/me/calendarList', CALENDARS_JSON)
    .stub('GET', '/calendar/v3/calendars/primary/events/ev-1', gcalEventJson('ev-1', 'Standup'))
    .stub('GET', '/calendar/v3/calendars/primary/events/ev-2', gcalEventJson('ev-2', 'Design review'))
    .stub('GET', '/calendar/v3/calendars/primary/events/ev-3', gcalEventJson('ev-3', 'Quarterly', { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO'] }))
    .route('GET', '/calendar/v3/calendars/primary/events', (call) => {
      const pageToken = call.url.searchParams.get('pageToken');
      // exportIcs fetches a large window page (maxResults 250) — all events at once
      if (call.url.searchParams.get('maxResults') === '250') {
        return {
          json: {
            items: [
              gcalEventJson('ev-1', 'Standup'),
              gcalEventJson('ev-2', 'Design review'),
              gcalEventJson('ev-3', 'Quarterly', { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO'] }),
            ],
          },
        };
      }
      if (pageToken === 'page-2') {
        return { json: { items: [gcalEventJson('ev-3', 'Quarterly', { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO'] })] } };
      }
      return { json: { items: [gcalEventJson('ev-1', 'Standup'), gcalEventJson('ev-2', 'Design review')], nextPageToken: 'page-2' } };
    });
}

describe('Google Calendar personal connector', () => {
  function makeCal(http: FakeDataHttp, opts: { safety?: ReturnType<typeof dataSafetyHarness>; config?: Record<string, unknown> } = {}): {
    connector: GcalendarConnector;
    harness: ReturnType<typeof dataHarness>;
  } {
    const harness = dataHarness('gcalendar', opts.config ?? {}, { safety: opts.safety });
    freezeSyncLoop(harness);
    const connector = new GcalendarConnector(harness.ctx, {
      client: new GcalendarHttpClient({ auth: harness.auth, fetch: (call) => http.call(call) }),
    });
    return { connector, harness };
  }

  it('exposes capabilities, metadata and the OAuth2 scopes', () => {
    const caps = gcalendarCapabilities();
    expect(caps.dataRecords).toBe(true);
    expect(caps.editMessages).toBe(true);
    expect(GCAL_SCOPES).toContain('https://www.googleapis.com/auth/calendar');
    const { connector } = makeCal(new FakeDataHttp());
    expect(connector.metadata.platformId).toBe('gcalendar');
    expect(connector.metadata.features).toContain('rrule-expansion');
  });

  it('lists calendars and events with windows + pageToken cursors', async () => {
    const http = new FakeDataHttp();
    wireCalRoutes(http);
    const { connector } = makeCal(http);
    await connector.connect();

    const calendars = await connector.listCalendars();
    expect(calendars.map((c) => c.id)).toEqual(['primary', 'work@group.calendar.google.com']);
    expect(calendars[0]!.primary).toBe(true);

    const page1 = await connector.listRecords({ kinds: ['event'], limit: 2, cursor: null, updatedSince: null, search: null });
    expect(page1.records.map((r) => r.id)).toEqual(['ev-1', 'ev-2']);
    expect(page1.hasMore).toBe(true);
    // the window query carried timeMin/timeMax (30-day default around now)
    const listCall = http.recorded('GET', '/calendar/v3/calendars/primary/events')[0]!;
    expect(listCall.url.searchParams.get('timeMin')).not.toBeNull();
    expect(listCall.url.searchParams.get('timeMax')).not.toBeNull();
    // record mapping: timing + attendees + fields
    const record = page1.records[0]!;
    expect(record.kind).toBe('event');
    expect(record.timing?.startAt).toBe(Date.parse('2026-03-02T09:00:00Z'));
    expect(record.timing?.timeZone).toBe('Europe/Berlin');
    expect(record.assignees.map((a) => a.email)).toEqual(['alice@example.com']);
    expect((record.fields as { calendarId: string }).calendarId).toBe('primary');

    const page2 = await connector.listRecords({ kinds: ['event'], limit: 2, cursor: page1.cursor, updatedSince: null, search: null });
    expect(page2.records.map((r) => r.id)).toEqual(['ev-3']);
    expect(page2.cursor).toBeNull();
  });

  it('fetches one event and rejects non-event kinds', async () => {
    const http = new FakeDataHttp();
    wireCalRoutes(http);
    const { connector } = makeCal(http);
    await connector.connect();
    const record = await connector.getRecord('event', 'ev-1');
    expect(record!.title).toBe('Standup');
    expect((record!.fields as { recurrenceRule: string | null }).recurrenceRule).toBeNull();
    expect(await connector.getRecord('event', 'missing')).toBeNull();
    await expectRejection(connector.getRecord('task', 'ev-1'), ConnectorValidationError);
  });

  it('creates events with attendees, reminders, recurrence and conference requests', async () => {
    const http = new FakeDataHttp();
    wireCalRoutes(http);
    http.route('POST', '/calendar/v3/calendars/primary/events', (call) => {
      const body = call.body as { summary: string; attendees: Array<{ email: string }> };
      return { json: gcalEventJson('ev-new', body.summary, { attendees: body.attendees.map((a) => ({ email: a.email })) }) };
    });
    const { connector } = makeCal(http);
    await connector.connect();

    const created = await connector.createRecord({
      kind: 'event',
      title: 'Roadmap sync',
      description: 'Quarterly roadmap',
      status: null,
      priority: 'none',
      assignees: [{ platformUserId: 'bob@example.com', displayName: null, email: 'bob@example.com' }],
      labels: [],
      parentId: null,
      timing: { startAt: Date.parse('2026-03-09T13:00:00Z'), endAt: Date.parse('2026-03-09T14:00:00Z'), allDay: false, timeZone: 'Europe/Berlin' },
      fields: {
        location: 'Room 42',
        recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO',
        reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] },
        createConference: true,
      },
    });
    expect(created.id).toBe('ev-new');
    const body = http.bodies('POST', '/calendar/v3/calendars/primary/events')[0] as Record<string, unknown>;
    expect(body['summary']).toBe('Roadmap sync');
    expect(body['location']).toBe('Room 42');
    expect(body['start']).toEqual({ dateTime: '2026-03-09T13:00:00.000Z', timeZone: 'Europe/Berlin' });
    expect((body['attendees'] as Array<{ email: string }>)[0]!.email).toBe('bob@example.com');
    expect(body['recurrence']).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO']);
    expect(body['reminders']).toEqual({ useDefault: false, overrides: [{ method: 'popup', minutes: 15 }] });
    expect((body['conferenceData'] as { createRequest?: unknown }).createRequest).toBeDefined();
  });

  it('patches events through updateRecord (location, recurrence, status)', async () => {
    const http = new FakeDataHttp();
    wireCalRoutes(http);
    http.route('PATCH', '/calendar/v3/calendars/primary/events/ev-1', (call) => {
      const body = call.body as { summary?: string; location?: string };
      return { json: gcalEventJson('ev-1', body.summary ?? 'Standup', { start: '2026-03-02T10:30:00Z' }) };
    });
    const { connector } = makeCal(http);
    await connector.connect();

    const updated = await connector.updateRecord('event', 'ev-1', {
      title: 'Standup (moved)',
      fieldPatch: { location: 'Room 5', recurrenceRule: 'FREQ=DAILY;COUNT=5' },
    });
    expect(updated.id).toBe('ev-1');
    const body = http.bodies('PATCH', '/calendar/v3/calendars/primary/events/ev-1')[0] as Record<string, unknown>;
    expect(body['summary']).toBe('Standup (moved)');
    expect(body['location']).toBe('Room 5');
    expect(body['recurrence']).toEqual(['RRULE:FREQ=DAILY;COUNT=5']);
  });

  it('deletes events behind the policy gate and blocks when denied', async () => {
    const http = new FakeDataHttp();
    wireCalRoutes(http);
    http.stub('DELETE', '/calendar/v3/calendars/primary/events/ev-1', {});
    const { connector } = makeCal(http);
    await connector.connect();
    await connector.deleteRecord('event', 'ev-1');
    expect(http.recorded('DELETE', '/calendar/v3/calendars/primary/events/ev-1')).toHaveLength(1);

    const deniedSafety = dataSafetyHarness(denyPolicy('connector.gcalendar.deleteEvent'));
    const deniedHttp = new FakeDataHttp();
    wireCalRoutes(deniedHttp);
    deniedHttp.stub('DELETE', '/calendar/v3/calendars/primary/events/ev-1', {});
    const denied = makeCal(deniedHttp, { safety: deniedSafety });
    await denied.connector.connect();
    await expectRejection(denied.connector.deleteRecord('event', 'ev-1'), ConnectorPolicyDeniedError, 'policy denied');
    expect(deniedHttp.recorded('DELETE', '/calendar/v3/calendars/primary/events/ev-1')).toHaveLength(0);
  });

  it('queries free/busy windows', async () => {
    const http = new FakeDataHttp();
    wireCalRoutes(http);
    http.stub('POST', '/calendar/v3/freeBusy', {
      calendars: {
        primary: { busy: [{ start: '2026-03-02T09:00:00Z', end: '2026-03-02T10:00:00Z' }] },
        'work@group.calendar.google.com': { errors: [{ reason: 'notAccessible' }] },
      },
    });
    const { connector } = makeCal(http);
    await connector.connect();

    const busy = await connector.freeBusy({
      calendarIds: ['primary', 'work@group.calendar.google.com'],
      timeMin: Date.parse('2026-03-02T00:00:00Z'),
      timeMax: Date.parse('2026-03-03T00:00:00Z'),
    });
    expect(busy.calendars['primary']!.busy).toHaveLength(1);
    expect(busy.calendars['work@group.calendar.google.com']!.errors).toContain('notAccessible');
    const body = http.bodies('POST', '/calendar/v3/freeBusy')[0] as { timeMin: string; timeMax: string; items: Array<{ id: string }> };
    expect(body.timeMin).toBe('2026-03-02T00:00:00.000Z');
    expect(body.items.map((i) => i.id)).toEqual(['primary', 'work@group.calendar.google.com']);
  });

  it('exports events to ICS and imports them back through insertEvent', async () => {
    const http = new FakeDataHttp();
    wireCalRoutes(http);
    const imported: string[] = [];
    http.route('POST', '/calendar/v3/calendars/primary/events', (call) => {
      const body = call.body as { summary: string };
      imported.push(body.summary);
      return { json: gcalEventJson(`ev-imp-${imported.length}`, body.summary) };
    });
    const { connector } = makeCal(http);
    await connector.connect();

    const ics = await connector.exportIcs({ timeMin: 0, timeMax: Date.parse('2027-01-01T00:00:00Z') });
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('BEGIN:VEVENT');
    expect(ics).toContain('SUMMARY:Standup');
    expect(ics).toContain('RRULE:FREQ=WEEKLY;BYDAY=MO');

    const importPayload = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//RSIRALS//spec//EN',
      'BEGIN:VEVENT',
      'UID:spec-import-1@rsirals.local',
      'DTSTART:20260401T090000Z',
      'DTEND:20260401T100000Z',
      'SUMMARY:Imported standup',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:spec-import-2@rsirals.local',
      'DTSTART;VALUE=DATE:20260402',
      'DTEND;VALUE=DATE:20260403',
      'SUMMARY:Imported all-day',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    const records = await connector.importIcs(importPayload);
    expect(records.map((r) => r.title)).toEqual(['Imported standup', 'Imported all-day']);
    expect(imported).toEqual(['Imported standup', 'Imported all-day']);
    const insertBodies = http.bodies('POST', '/calendar/v3/calendars/primary/events');
    expect((insertBodies[0] as { start: { dateTime: string } }).start).toEqual({ dateTime: '2026-04-01T09:00:00.000Z' });
    expect((insertBodies[1] as { start: { date: string } }).start).toEqual({ date: '2026-04-02' });
  });

  it('expands a recurring record into windowed occurrences', async () => {
    const http = new FakeDataHttp();
    wireCalRoutes(http);
    const { connector } = makeCal(http);
    await connector.connect();
    const record = (await connector.getRecord('event', 'ev-3'))!;
    const windowStart = Date.parse('2026-03-01T00:00:00Z');
    const windowEnd = Date.parse('2026-03-31T00:00:00Z');
    const occurrences = await connector.expandRecurrence(record, windowStart, windowEnd);
    // FREQ=WEEKLY;BYDAY=MO over March 2026 → every Monday (incl. the 2nd)
    const days = occurrences.map((o) => new Date(o.start).getUTCDay());
    expect(occurrences.length).toBeGreaterThanOrEqual(4);
    expect(days.every((d) => d === 1)).toBe(true);
    expect(occurrences[0]!.end - occurrences[0]!.start).toBe(3600_000);
  });

  it('syncs incrementally via syncToken with cursor resume', async () => {
    const http = new FakeDataHttp();
    wireCalRoutes(http);
    let phase = 0;
    http.route('GET', '/calendar/v3/calendars/primary/events', (call) => {
      const syncToken = call.url.searchParams.get('syncToken');
      if (syncToken === null) {
        return { json: { items: phase === 0 ? [] : [gcalEventJson('ev-1', 'Standup')], nextSyncToken: 'sync-1' } };
      }
      if (syncToken === 'sync-1' && phase === 1) {
        return { json: { items: [gcalEventJson('ev-2', 'Design review'), gcalEventJson('ev-gone', 'Cancelled', { status: 'cancelled' })], nextSyncToken: 'sync-2' } };
      }
      return { json: { items: [], nextSyncToken: syncToken === 'sync-2' ? 'sync-2' : 'sync-1' } };
    });
    const { connector } = makeCal(http);
    await connector.connect();
    // cold sync: full window request (timeMin present) → empty page → sync-1 cursor
    await waitFor(async () => (await connector.currentCursor()) === 'sync-1');
    const cold = http.recorded('GET', '/calendar/v3/calendars/primary/events')[0]!;
    expect(cold.url.searchParams.get('syncToken')).toBeNull();
    expect(cold.url.searchParams.get('timeMin')).not.toBeNull();

    const received: Array<{ change: string; id: string }> = [];
    connector.watchRecords(({ record, change }) => {
      received.push({ change, id: record.id });
    });
    phase = 1;
    await connector.syncOnce();
    // syncToken request (no timeMin), ev-2 updated + ev-gone deleted
    const warm = http.recorded('GET', '/calendar/v3/calendars/primary/events').at(-1)!;
    expect(warm.url.searchParams.get('syncToken')).toBe('sync-1');
    expect(warm.url.searchParams.get('timeMin')).toBeNull();
    expect(received).toContainEqual({ change: 'updated', id: 'ev-2' });
    expect(received).toContainEqual({ change: 'deleted', id: 'ev-gone' });
    expect(await connector.currentCursor()).toBe('sync-2');

    // third sync resumes from sync-2 with no changes
    await connector.syncOnce();
    const tokens = http.recorded('GET', '/calendar/v3/calendars/primary/events').map((c) => c.url.searchParams.get('syncToken'));
    expect(tokens).toEqual([null, 'sync-1', 'sync-2']);
  });

  it('exposes the OAuth2 PKCE flow wiring with Calendar scopes', async () => {
    const prompts: string[] = [];
    const http = new ScriptedOAuthHttpClient([
      { status: 200, json: tokenResponsePayload({ accessToken: 'at-cal', refreshToken: 'rt-cal', expiresInS: 3600, scope: 'https://www.googleapis.com/auth/calendar' }) },
    ]);
    const flow = calendarOAuthFlow({ clientId: 'cid', redirectUri: 'http://localhost/cb', prompt: (url) => prompts.push(url), http });
    const { url, state, pkce } = flow.start();
    expect(url).toContain('accounts.google.com');
    expect(url).toContain('code_challenge_method=S256');
    expect(pkce.codeChallenge).toHaveLength(43);
    const bundle = await flow.complete('the-code', state, http);
    expect(bundle.accessToken).toBe('at-cal');
  });
});
