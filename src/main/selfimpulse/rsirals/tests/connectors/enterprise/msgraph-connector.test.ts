/**
 * Microsoft Graph connector (REQUIRED coverage — flagship surface): Teams
 * channel sends (team:…:channel:… id encoding → POST bodies with HTML bodies
 * + mentions), channel/team/chat enumeration, webhook routing with the
 * per-tenant clientState (calendar events → record.changed; Teams messages →
 * message.received), Outlook mail send in JSON and MIME modes, calendar
 * event CRUD mapping, and the connector lifecycle (connect acquires + health).
 */
import { describe, expect, it } from 'vitest';
import { MsGraphConnector } from '../../../src/connectors/enterprise/msgraph/connector.js';
import { channelKey, chatKey, decodeChannelId, graphChatMessageToNormalized, htmlToText, textToHtml } from '../../../src/connectors/enterprise/msgraph/mapper.js';
import { clientStateFor } from '../../../src/connectors/enterprise/tenant.js';
import { ConnectorValidationError } from '../../../src/connectors/core/errors/index.js';
import { FakeEnterpriseClient, FakeTokenClient, ManualClock, connectorHarness } from './helpers.js';

const CONFIG = {
  entraTenantId: 'entra-1',
  clientId: 'client-1',
  clientSecret: 'secret-1',
  notificationUrl: 'https://cb.test/hook',
  webhookSecret: 'webhook-secret',
};

function msgraphFixture(opts: { http?: FakeEnterpriseClient; clock?: ManualClock; config?: Record<string, unknown> } = {}) {
  const http = opts.http ?? new FakeEnterpriseClient();
  const clock = opts.clock ?? new ManualClock();
  const tokenClient = new FakeTokenClient();
  const base = connectorHarness('msgraph', { ...CONFIG, ...(opts.config ?? {}) }, { http, clock, safety: undefined });
  // rebuild ctx with the token client injected via transports
  const ctx = {
    ...base.ctx,
    config: { ...base.ctx.config, transports: { http, clock: clock.now, tokenClient } },
  };
  const connector = new MsGraphConnector(ctx);
  return { connector, http, clock, events: base.events, safety: base.safety, tokenClient };
}

/** A Graph chatMessage payload factory. */
function chatMessage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'msg-1',
    channelIdentity: { teamId: 'team-1', channelId: 'chan-1' },
    createdDateTime: new Date(1_700_000_000_000).toISOString(),
    body: { contentType: 'html', content: textToHtml('hello <b>world</b>') },
    from: { user: { id: 'u1', displayName: 'User', userIdentityType: 'aadUser' }, application: null, device: null },
    ...overrides,
  };
}

async function connected(opts: Parameters<typeof msgraphFixture>[0] = {}) {
  const fx = msgraphFixture(opts);
  await fx.connector.connect();
  return fx;
}

describe('MsGraphConnector lifecycle', () => {
  it('connects by acquiring the app token and subscribing configured channels', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/subscriptions', { id: 'sub-1', resource: '/teams/team-1/channels/chan-1/messages', changeType: 'created,updated,deleted', notificationUrl: 'https://cb.test/hook', expirationDateTime: new Date().toISOString(), clientState: 's' });
    const fx = msgraphFixture({ http, config: { teamsSubscribe: [{ teamId: 'team-1', channelId: 'chan-1' }] } });
    await fx.connector.connect();
    expect(fx.connector.connectionState).toBe('connected');
    expect(fx.connector.teams.activeSubscriptions).toEqual(['sub-1']);
    expect(fx.tokenClient.calls.length).toBe(1); // app-only token acquired
    const health = await fx.connector.health();
    expect(health.status).toBe('healthy');
    expect(health.detail).toContain('1 subscriptions');
    await fx.connector.disconnect('test-done');
    expect(fx.connector.connectionState).toBe('disconnected');
  });

  it('health reports unhealthy before connect', async () => {
    const fx = msgraphFixture();
    const health = await fx.connector.health();
    expect(health.status).toBe('unhealthy');
  });
});

describe('MsGraphConnector — Teams messaging', () => {
  it('sends a channel message with the encoded channelId (POST body carries HTML + mentions)', async () => {
    const http = new FakeEnterpriseClient();
    http.route('POST', '/teams/*/channels/*/messages', () => ({ json: chatMessage() }));
    const fx = await connected({ http });
    const result = await fx.connector.sendMessage({
      channelId: channelKey({ teamId: 'team-1', channelId: 'chan-1' }),
      text: 'deploy **done**',
      threadId: null,
      parentId: null,
      attachments: [],
      mentions: [],
      silent: false,
      clientTag: null,
    });
    expect(result.messageId).toBe('msg-1');
    expect(result.chunked).toBe(false);
    const body = http.lastBody('POST', '/teams/team-1/channels/chan-1/messages') as Record<string, unknown>;
    const bodyContent = body['body'] as { content: string };
    expect(bodyContent['content']).toContain('<strong>done</strong>');
    expect(fx.events.some((e) => e.type === 'message.sent')).toBe(true);
  });

  it('throws a typed validation error for unparseable channel ids', async () => {
    const fx = await connected();
    await expect(
      fx.connector.sendMessage({ channelId: 'garbage', text: 'x', threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null }),
    ).rejects.toBeInstanceOf(ConnectorValidationError);
  });

  it('enumerates teams → channels → chats as ChannelInfo entries', async () => {
    const http = new FakeEnterpriseClient();
    http.route('GET', '/teams', () => ({ json: { value: [{ id: 'team-1', displayName: 'Team One', isArchived: false }] } }));
    http.route('GET', '/teams/*/channels', () => ({ json: { value: [{ id: 'chan-1', displayName: 'General', membershipType: 'standard', description: 'desc' }] } }));
    http.route('GET', '/chats', () => ({ json: { value: [{ id: 'chat-1', topic: null, chatType: 'oneOnOne', lastUpdatedDateTime: null }] } }));
    const fx = await connected({ http });
    const channels = await fx.connector.listChannels();
    expect(channels.map((c) => c.id)).toEqual([channelKey({ teamId: 'team-1', channelId: 'chan-1' }), chatKey('chat-1')]);
    expect(channels[0]!.name).toBe('General');
    expect(channels[1]!.type).toBe('dm');
  });

  it('maps chatMessage payloads into the normalized envelope (HTML → text)', () => {
    const message = graphChatMessageToNormalized(chatMessage(), null);
    expect(message.channelId).toBe(channelKey({ teamId: 'team-1', channelId: 'chan-1' }));
    expect(message.author.platformUserId).toBe('u1');
    expect(message.text).toContain('world');
    expect(decodeChannelId(message.channelId)).toEqual({ kind: 'channel', teamId: 'team-1', channelId: 'chan-1' });
  });
});

describe('MsGraphConnector — webhooks (tenant clientState)', () => {
  function calendarEvent(): Record<string, unknown> {
    return {
      id: 'evt-1',
      subject: 'Quarterly review',
      body: { contentType: 'html', content: '<p>agenda</p>' },
      start: { dateTime: '2024-01-01T09:00:00', timeZone: 'UTC' },
      end: { dateTime: '2024-01-01T10:00:00', timeZone: 'UTC' },
      attendees: [{ emailAddress: { name: 'A', address: 'a@corp.test' }, type: 'required' }],
      organizer: { emailAddress: { name: 'Org', address: 'org@corp.test' } },
    };
  }

  it('routes calendar notifications into record.changed events', async () => {
    const http = new FakeEnterpriseClient();
    http.route('GET', '/users/*/events/*', () => ({ json: calendarEvent() }));
    const fx = await connected({ http, config: { calendarUser: 'calendar@corp.test' } });
    const received: string[] = [];
    fx.connector.receive((event) => {
      if (event.type === 'record.changed') received.push(`${event.change}:${event.record.title}`);
    });
    const state = clientStateFor(fx.connector.tenant, 'webhook-secret');
    const out = await fx.connector.handleWebhook({
      value: [
        { changeType: 'created', clientState: state, resource: '/users/calendar@corp.test/events', resourceData: { id: 'evt-1', '@odata.type': '#microsoft.graph.event', '@odata.id': 'e' }, subscriptionId: 'sub-1', tenantId: 'entra', sequenceNumber: 1 },
      ],
    });
    expect(out.records.length).toBe(1);
    expect(out.records[0]!.title).toBe('Quarterly review');
    expect(received).toEqual(['created:Quarterly review']);
  });

  it('rejects forged clientState (fail-closed cross-tenant replay)', async () => {
    const fx = await connected();
    await expect(
      fx.connector.handleWebhook({
        value: [
          { changeType: 'created', clientState: 'forged', resource: '/chats/c1/messages', resourceData: { id: 'm', '@odata.type': '#microsoft.graph.chatMessage', '@odata.id': 'x' }, subscriptionId: 'sub-1', tenantId: 'entra', sequenceNumber: 1 },
        ],
      }),
    ).rejects.toBeInstanceOf(ConnectorValidationError);
  });

  it('answers the subscription validation handshake', () => {
    const fx = msgraphFixture();
    const answer = fx.connector.handleValidationRequest({ validationToken: 'tok-123' });
    expect(answer).toEqual({ status: 200, body: 'tok-123', ok: true });
  });
});

describe('MsGraphConnector — mail + calendar ops', () => {
  it('MailOps.send sends raw MIME with base64 + text/plain content type', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/users/*/sendMail', {});
    const fx = await connected({ http, config: { calendarUser: 'mailbox@corp.test' } });
    await fx.connector.mail.send({
      mailbox: { user: 'mailbox@corp.test' },
      to: [{ email: 'dest@corp.test' }],
      subject: 'Quarterly report',
      body: 'see attachment',
      mime: 'From: mailbox@corp.test\r\nSubject: Quarterly report\r\n\r\nsee attachment',
    });
    const req = http.recorded('POST', '/users/*/sendMail')[0]!;
    expect(req.contentType).toBe('text/plain');
    expect(req.rawBody).toBe(Buffer.from('From: mailbox@corp.test\r\nSubject: Quarterly report\r\n\r\nsee attachment', 'utf8').toString('base64'));
  });

  it('MailOps.send sends JSON with HTML-converted bodies', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/users/*/sendMail', {});
    const fx = await connected({ http, config: { calendarUser: 'mailbox@corp.test' } });
    await fx.connector.mail.send({ mailbox: { user: 'mailbox@corp.test' }, to: [{ email: 'd@corp.test', name: 'D' }], subject: 'hi', body: 'line1\nline2' });
    const body = http.lastBody('POST', '/users/*/sendMail') as { message: { body: { content: string }; toRecipients: Array<{ emailAddress: { address: string } }> } };
    expect(body.message.body.content).toContain('line1<br>line2');
    expect(body.message.toRecipients[0]!.emailAddress.address).toBe('d@corp.test');
  });

  it('calendar events map onto NormalizedRecord with attendees + timing', async () => {
    const http = new FakeEnterpriseClient();
    http.route('GET', '/users/*/calendar/events*', () => ({ json: { value: [calendarEventRaw()] } }));
    const fx = await connected({ http, config: { calendarUser: 'calendar@corp.test' } });
    const page = await fx.connector.listRecords({ kinds: ['event'], updatedSince: null, limit: 10, cursor: null, search: null });
    expect(page.records.length).toBe(1);
    const record = page.records[0]!;
    expect(record.title).toBe('Quarterly review');
    expect(record.kind).toBe('event');
    expect(record.assignees[0]!.email).toBe('a@corp.test');
    expect(record.timing!.startAt).toBe(Date.parse('2024-01-01T09:00:00'));
  });

  it('creates calendar events through the gated write path', async () => {
    const http = new FakeEnterpriseClient();
    http.route('POST', '/users/*/calendar/events', () => ({ json: calendarEventRaw() }));
    const fx = await connected({ http, config: { calendarUser: 'calendar@corp.test' } });
    const record = await fx.connector.createRecord({
      kind: 'event',
      title: 'Quarterly review',
      description: 'agenda',
      status: null,
      priority: 'none',
      assignees: [],
      labels: [],
      parentId: null,
      timing: { startAt: Date.parse('2024-01-01T09:00:00'), endAt: Date.parse('2024-01-01T10:00:00'), allDay: false, timeZone: 'UTC' },
      fields: {},
    });
    expect(record.id).toBe('evt-1');
    const body = http.lastBody('POST', '/users/*/calendar/events') as Record<string, unknown>;
    expect(body['subject']).toBe('Quarterly review');
    expect(fx.events.some((e) => e.type === 'record.changed')).toBe(true);
  });

  it('htmlToText / textToHtml round-trip the Teams body dialect (markdown preserved)', () => {
    const html = textToHtml('**bold** and *italic* and `code`');
    expect(html).toContain('<strong>bold</strong>');
    expect(htmlToText(html)).toBe('**bold** and *italic* and `code`');
    expect(htmlToText('<p>line</p><p>two</p>')).toBe('line\ntwo');
    expect(htmlToText('<a href="https://x.test">label</a>')).toBe('[label](https://x.test)');
  });
});

function calendarEventRaw(): Record<string, unknown> {
  return {
    id: 'evt-1',
    subject: 'Quarterly review',
    body: { contentType: 'html', content: '<p>agenda</p>' },
    start: { dateTime: '2024-01-01T09:00:00', timeZone: 'UTC' },
    end: { dateTime: '2024-01-01T10:00:00', timeZone: 'UTC' },
    attendees: [{ emailAddress: { name: 'A', address: 'a@corp.test' }, type: 'required' }],
    organizer: { emailAddress: { name: 'Org', address: 'org@corp.test' } },
  };
}
