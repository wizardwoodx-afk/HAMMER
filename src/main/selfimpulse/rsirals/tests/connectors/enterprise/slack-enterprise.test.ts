/**
 * Slack Enterprise Grid connector (REQUIRED coverage): Events API signature
 * verification (v0 HMAC + 5-minute replay window), the url_verification
 * challenge handshake, retry dedupe for Slack's ≤3 redeliveries, the DLP
 * content-scanning hook on every inbound event (quarantine vs redacted
 * forward), Block Kit posting with mrkdwn conversion, and the org admin
 * surface (grid workspaces, org users, audit logs read — ok:false mapping).
 */
import { describe, expect, it } from 'vitest';
import { SlackEnterpriseConnector } from '../../../src/connectors/enterprise/slack-enterprise/connector.js';
import { slackSignature, slackSignatureBase, verifySlackSignature } from '../../../src/connectors/enterprise/slack-enterprise/events.js';
import { markdownToSlackBlocks } from '../../../src/connectors/enterprise/slack-enterprise/api.js';
import { ConnectorPlatformError } from '../../../src/connectors/core/errors/index.js';
import { FakeEnterpriseClient, ManualClock, connectorHarness } from './helpers.js';

const CONFIG = {
  orgId: 'T-GRID-ORG',
  signingSecret: 'slack-signing-secret',
};

const NOW_SECONDS = 1_700_000_000;

function slackFixture(opts: { http?: FakeEnterpriseClient; clock?: ManualClock; config?: Record<string, unknown> } = {}) {
  const http = opts.http ?? new FakeEnterpriseClient();
  http.stub('POST', '/auth.test', { ok: true, user_id: 'U-BOT', team: 'ACME', team_id: 'T-ACME', enterprise_id: 'E-GRID' });
  const clock = opts.clock ?? new ManualClock(NOW_SECONDS * 1000);
  const base = connectorHarness('slack-enterprise', { ...CONFIG, ...(opts.config ?? {}) }, { http, clock });
  const connector = new SlackEnterpriseConnector(base.ctx);
  return { connector, http, clock, events: base.events, safety: base.safety };
}

/** A signed Events API delivery over a JSON-serializable payload. */
function signedDelivery(secret: string, payload: unknown, clock: ManualClock, overrides: { timestamp?: string; mutate?: string } = {}) {
  const body = overrides.mutate ?? JSON.stringify(payload);
  const timestamp = overrides.timestamp ?? String(Math.floor(clock.now() / 1000));
  return { body, timestamp, signature: slackSignature(secret, timestamp, body) };
}

function messageCallback(eventId: string, text: string, user = 'U-HUMAN'): Record<string, unknown> {
  return {
    token: 'legacy-verification-token',
    team_id: 'T-ACME',
    enterprise_id: 'E-GRID',
    api_app_id: 'A-APP',
    event: { type: 'message', channel: 'C-CHAN', channel_type: 'im', user, text, ts: '1700000000.0001', thread_ts: null, subtype: null, files: [], edited: null, bot_id: null },
    event_id: eventId,
    event_time: NOW_SECONDS,
    retry_num: null,
    retry_context: null,
  };
}

describe('Slack Events API — signature verification', () => {
  it('computes the v0 HMAC over `v0:<timestamp>:<body>` and accepts a valid delivery', () => {
    const clock = new ManualClock(NOW_SECONDS * 1000);
    const body = '{"type":"url_verification","challenge":"echo-me"}';
    const timestamp = String(NOW_SECONDS);
    expect(slackSignatureBase(timestamp, body)).toBe(`v0:${timestamp}:${body}`);
    const signature = slackSignature(CONFIG.signingSecret, timestamp, body);
    expect(signature).toMatch(/^v0=[0-9a-f]{64}$/);
    const check = verifySlackSignature(CONFIG.signingSecret, { body, timestamp, signature }, 5 * 60_000, clock.now());
    expect(check).toEqual({ ok: true });
  });

  it('rejects tampered bodies, stale and future timestamps (replay window)', () => {
    const clock = new ManualClock(NOW_SECONDS * 1000);
    const timestamp = String(NOW_SECONDS);
    const signature = slackSignature(CONFIG.signingSecret, timestamp, '{"x":1}');
    expect(verifySlackSignature(CONFIG.signingSecret, { body: '{"x":2}', timestamp, signature }, 5 * 60_000, clock.now())).toMatchObject({ ok: false, reason: 'signature mismatch' });
    const stale = verifySlackSignature(CONFIG.signingSecret, { body: '{"x":1}', timestamp: String(NOW_SECONDS - 400), signature }, 5 * 60_000, clock.now());
    expect(stale.ok).toBe(false);
    expect(stale.reason).toContain('too old');
    const future = verifySlackSignature(CONFIG.signingSecret, { body: '{"x":1}', timestamp: String(NOW_SECONDS + 400), signature }, 5 * 60_000, clock.now());
    expect(future.ok).toBe(false);
    expect(future.reason).toContain('future');
    expect(verifySlackSignature(CONFIG.signingSecret, { body: '{"x":1}', timestamp, signature: '' }, 5 * 60_000, clock.now()).reason).toBe('missing signature');
  });
});

describe('SlackEnterpriseConnector — Events API surface', () => {
  it('answers the url_verification challenge handshake', async () => {
    const fx = slackFixture();
    await fx.connector.connect();
    const delivery = signedDelivery(CONFIG.signingSecret, { type: 'url_verification', challenge: 'echo-42' }, fx.clock);
    const result = await fx.connector.handleDelivery(delivery);
    expect(result).toEqual({ kind: 'challenge', challenge: 'echo-42' });
  });

  it('drops deliveries with a forged signature (fail-closed, nothing dispatched)', async () => {
    const fx = slackFixture();
    await fx.connector.connect();
    const result = await fx.connector.handleDelivery({ ...signedDelivery(CONFIG.signingSecret, messageCallback('evt-1', 'hello'), fx.clock), signature: 'v0=' + '0'.repeat(64) });
    expect(result.kind).toBe('dropped');
    expect(result.reason).toContain('signature');
    expect(fx.events.filter((e) => e.type === 'message.received').length).toBe(0);
  });

  it('dispatches a valid message event through the safety bridge', async () => {
    const fx = slackFixture();
    await fx.connector.connect();
    const result = await fx.connector.handleDelivery(signedDelivery(CONFIG.signingSecret, messageCallback('evt-2', 'hello from slack'), fx.clock));
    expect(result.kind).toBe('event');
    const received = fx.events.find((e) => e.type === 'message.received');
    expect(received).toBeDefined();
    if (received?.type !== 'message.received') return;
    expect(received.message.text).toBe('hello from slack');
    expect(received.message.channelId).toBe('C-CHAN');
    expect(received.message.channelType).toBe('dm'); // channel_type 'im' → dm
    expect(received.message.author.platformUserId).toBe('U-HUMAN');
  });

  it('dedupes Slack retry redeliveries of the same event_id', async () => {
    const fx = slackFixture();
    await fx.connector.connect();
    const delivery = signedDelivery(CONFIG.signingSecret, messageCallback('evt-3', 'retry me'), fx.clock);
    const first = await fx.connector.handleDelivery(delivery);
    const second = await fx.connector.handleDelivery(signedDelivery(CONFIG.signingSecret, messageCallback('evt-3', 'retry me'), fx.clock));
    expect(first.kind).toBe('event');
    expect(second.kind).toBe('dropped');
    expect(second.reason).toContain('retry of event evt-3');
    expect(fx.connector.events.stats().deduped).toBe(1);
  });

  it('quarantines DLP-flagged inbound content (drop + audit) when configured', async () => {
    const fx = slackFixture({ config: { dlpQuarantine: true } });
    await fx.connector.connect();
    const result = await fx.connector.handleDelivery(signedDelivery(CONFIG.signingSecret, messageCallback('evt-4', 'api key sk-SECRET here'), fx.clock));
    expect(result.kind).toBe('dropped');
    expect(result.quarantined).toBe(true);
    expect(result.reason).toBe('dlp quarantine');
    const stats = fx.connector.events.stats();
    expect(stats.quarantined).toBe(1);
    // nothing was dispatched to subscribers — the content never fans out
    expect(fx.events.some((e) => e.type === 'message.received')).toBe(false);
    const health = await fx.connector.health();
    expect(health.status).toBe('degraded'); // quarantined events degrade health
  });

  it('forwards the redacted variant when dlpQuarantine is off', async () => {
    const fx = slackFixture({ config: { dlpQuarantine: false } });
    await fx.connector.connect();
    const result = await fx.connector.handleDelivery(signedDelivery(CONFIG.signingSecret, messageCallback('evt-5', 'card 4111-1111 leaked'), fx.clock));
    expect(result.kind).toBe('event');
    const received = fx.events.find((e) => e.type === 'message.received');
    expect(received?.type === 'message.received' && received.message.text).toContain('[REDACTED]');
  });

  it('rejects legacy verification-token mismatch when configured', async () => {
    const fx = slackFixture({ config: { verificationToken: 'different-token' } });
    await fx.connector.connect();
    const result = await fx.connector.handleDelivery(signedDelivery(CONFIG.signingSecret, messageCallback('evt-6', 'hello'), fx.clock));
    expect(result.kind).toBe('dropped');
    expect(result.reason).toBe('verification token mismatch');
  });
});

describe('SlackEnterpriseConnector — outbound posting', () => {
  it('posts with Block Kit blocks (header + divider + section) built from markdown', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/chat.postMessage', { ok: true, channel: 'C-CHAN', ts: '1700000001.0002' });
    const fx = slackFixture({ http });
    await fx.connector.connect();
    const result = await fx.connector.sendMessage({
      channelId: 'C-CHAN',
      text: '# Deploy done\n\nall checks green',
      threadId: null,
      parentId: null,
      attachments: [],
      mentions: [],
      silent: false,
      clientTag: 'tag-1',
    });
    expect(result.messageId).toBe('1700000001.0002');
    const body = http.lastBody('POST', '/chat.postMessage') as Record<string, unknown>;
    expect(body['channel']).toBe('C-CHAN');
    const blocks = body['blocks'] as Array<Record<string, unknown>>;
    expect(blocks[0]!.type).toBe('header');
    expect(blocks[1]!.type).toBe('divider');
    expect(blocks[2]!.type).toBe('section');
    expect(body['metadata']).toEqual({ event_type: 'rsirals_enterprise_send', event_payload: { tag: 'tag-1' } });
    expect(fx.events.some((e) => e.type === 'message.sent')).toBe(true);
  });

  it('threads replies via thread_ts and converts emoji reactions to slack names', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/chat.postMessage', { ok: true, channel: 'C-CHAN', ts: '1700000002.0003' });
    http.stub('POST', '/reactions.add', { ok: true });
    const fx = slackFixture({ http });
    await fx.connector.connect();
    await fx.connector.sendMessage({
      channelId: 'C-CHAN',
      text: 'reply',
      threadId: '1700000000.0001',
      parentId: null,
      attachments: [],
      mentions: [],
      silent: false,
      clientTag: null,
    });
    const post = http.lastBody('POST', '/chat.postMessage') as Record<string, unknown>;
    expect(post['thread_ts']).toBe('1700000000.0001');
    await fx.connector.addReaction({ channelId: 'C-CHAN', messageId: '1700000002.0003', emoji: '🎉' });
    const reaction = http.lastBody('POST', '/reactions.add') as Record<string, unknown>;
    expect(reaction['name']).toBe('tada');
    expect(fx.events.some((e) => e.type === 'reaction.changed')).toBe(true);
  });

  it('maps Slack ok:false payloads onto the typed platform error (HTTP 200 with error)', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/chat.postMessage', { ok: false, error: 'channel_not_found' });
    const fx = slackFixture({ http });
    await fx.connector.connect();
    await expect(
      fx.connector.sendMessage({ channelId: 'C-MISSING', text: 'x', threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null }),
    ).rejects.toMatchObject({ platformCode: 'channel_not_found' });
  });
});

describe('SlackEnterpriseConnector — org admin surface', () => {
  it('enumerates grid workspaces, org users, conversations and audit logs', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/admin.teams.list', { ok: true, teams: [{ id: 'T-ACME', name: 'Acme', email_domain: 'acme.test', is_verified: true }], response_metadata: { next_cursor: '' } });
    http.stub('POST', '/admin.users.list', { ok: true, users: [{ id: 'U-1', email: 'a@acme.test', name: 'a', real_name: 'Alice', is_admin: true, is_owner: false, deleted: false, team_id: 'T-ACME' }], response_metadata: { next_cursor: '' } });
    http.route('POST', '/conversations.list', (_req, nth) =>
      nth === 1
        ? { json: { ok: true, channels: [{ id: 'C-1', name: 'general', is_private: false, is_im: false, num_members: 42, topic: { value: 'town square' }, shared_team_ids: ['T-ACME'] }], response_metadata: { next_cursor: 'cursor-2' } } }
        : { json: { ok: true, channels: [{ id: 'D-2', name: '', is_private: true, is_im: true, num_members: 2, topic: { value: '' }, shared_team_ids: [] }], response_metadata: { next_cursor: '' } } },
    );
    http.stub('GET', '/logs', { ok: true, logs: [{ id: 'log-1', date_create: NOW_SECONDS, action: 'workspace_created', actor: { type: 'user', id: 'U-9', name: 'ops' }, entity: { type: 'workspace', id: 'T-ACME', name: 'Acme' }, context: null, details: null }], response_metadata: { next_cursor: 'next-page' } });
    const fx = slackFixture({ http });
    await fx.connector.connect();

    const workspaces = await fx.connector.listGridWorkspaces();
    expect(workspaces).toEqual([{ id: 'T-ACME', name: 'Acme', emailDomain: 'acme.test' }]);

    const users = await fx.connector.listOrgUsers({ teamId: 'T-ACME' });
    expect(users[0]!.id).toBe('U-1');
    expect(http.lastBody('POST', '/admin.users.list')).toMatchObject({ team_id: 'T-ACME' });

    const channels = await fx.connector.listChannels();
    expect(channels.map((c) => c.id)).toEqual(['C-1', 'D-2']); // cursor pagination followed
    expect(channels[0]!.memberCount).toBe(42);
    expect(channels[1]!.type).toBe('dm');

    const logs = await fx.connector.readAuditLogs({ limit: 50, latest: NOW_SECONDS * 1000, action: 'workspace_created' });
    expect(logs.entries[0]!.action).toBe('workspace_created');
    expect(logs.cursor).toBe('next-page');
    const logsRequest = http.recorded('GET', '/logs')[0]!;
    expect(logsRequest.query['limit']).toBe(50);
    expect(logsRequest.query['action']).toBe('workspace_created');
    expect(logsRequest.query['latest']).toBe(NOW_SECONDS); // ms → s
  });

  it('maps ok:false admin responses to ConnectorPlatformError', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/auth.test', { ok: true, user_id: 'U-BOT', team: 'ACME', team_id: 'T-ACME', enterprise_id: 'E-GRID' });
    http.stub('POST', '/admin.teams.list', { ok: false, error: 'not_an_admin' });
    const fx = slackFixture({ http });
    await fx.connector.connect();
    await expect(fx.connector.listGridWorkspaces()).rejects.toBeInstanceOf(ConnectorPlatformError);
  });

  it('builds Block Kit payloads from markdown (header capped, sections trimmed)', () => {
    const blocks = markdownToSlackBlocks('# Release 1.2\n\nfirst paragraph\n\nsecond paragraph');
    expect(blocks.map((b) => b['type'])).toEqual(['header', 'divider', 'section', 'section']);
    const header = blocks[0]!['text'] as Record<string, unknown>;
    expect(header['text']).toBe('Release 1.2');
    expect(markdownToSlackBlocks('plain only')).toEqual([{ type: 'section', text: { type: 'mrkdwn', text: 'plain only' } }]);
    expect(markdownToSlackBlocks('')).toEqual([]);
  });
});
