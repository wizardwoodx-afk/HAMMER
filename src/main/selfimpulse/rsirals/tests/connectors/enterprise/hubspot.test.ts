/**
 * HubSpot connector (REQUIRED coverage): the OAuth2 app refresh grant, the
 * typed search body builder (filter groups with operator-specific value
 * shapes), CRM object CRUD + batches (cap enforcement), pipelines/deal-stages,
 * webhook signature v3 verification (hex HMAC over
 * `${method}${uri}${body}${timestamp}` with the 5-minute freshness window +
 * legacy v2 fallback), webhook event fan-out, and the 409/429 typed error
 * ladder surfaced by the enterprise client.
 */
import { describe, expect, it } from 'vitest';
import { HubSpotConnector } from '../../../src/connectors/enterprise/hubspot/connector.js';
import { HubSpotAuthProvider } from '../../../src/connectors/enterprise/hubspot/auth.js';
import { HubSpotApi } from '../../../src/connectors/enterprise/hubspot/api.js';
import { ConnectorAuthFailedError, ConnectorRateLimitError, ConnectorValidationError } from '../../../src/connectors/core/errors/index.js';
import { sha256 } from '../../../src/core/utils/index.js';
import { FakeEnterpriseClient, FakeTokenClient, ManualClock, connectorHarness } from './helpers.js';

const CONFIG = {
  clientId: 'hub-app-client',
  clientSecret: 'hub-app-secret',
  refreshToken: 'hub-refresh-token',
  webhookSecret: 'hub-webhook-secret',
  portalId: '424242',
};

const NOW = 1_700_000_000_000;

function hubspotFixture(opts: { http?: FakeEnterpriseClient; clock?: ManualClock; config?: Record<string, unknown> } = {}) {
  const http = opts.http ?? new FakeEnterpriseClient();
  const clock = opts.clock ?? new ManualClock(NOW);
  const tokenClient = new FakeTokenClient().onGrant('refresh_token', () => ({
    access_token: 'pat-token-1',
    token_type: 'Bearer',
    expires_in: 1800,
    refresh_token: 'hub-refresh-token',
  }));
  const base = connectorHarness('hubspot', { ...CONFIG, ...(opts.config ?? {}) }, { http, clock });
  const ctx = {
    ...base.ctx,
    config: { ...base.ctx.config, transports: { http, clock: clock.now, tokenClient } },
  };
  const connector = new HubSpotConnector(ctx);
  return { connector, http, clock, events: base.events, safety: base.safety, tokenClient };
}

describe('HubSpot auth — OAuth2 app refresh grant', () => {
  it('exchanges the refresh token (form body) and caches until near expiry', async () => {
    const clock = new ManualClock(NOW);
    const tokenClient = new FakeTokenClient().onGrant('refresh_token', (_body, call) => ({
      access_token: `pat-${call}`,
      token_type: 'Bearer',
      expires_in: 1800,
    }));
    const provider = new HubSpotAuthProvider({
      clientId: CONFIG.clientId,
      clientSecret: CONFIG.clientSecret,
      refreshToken: CONFIG.refreshToken,
      tokenUrl: 'https://api.hubapi.com/oauth/v1/token',
      client: tokenClient,
      clock: clock.now,
    });
    const first = await provider.acquire();
    expect(first.accessToken).toBe('pat-1');
    expect(first.expiresAt).toBe(NOW + 1_800_000);
    const call = tokenClient.callsFor('refresh_token')[0]!;
    expect(call.url).toBe('https://api.hubapi.com/oauth/v1/token');
    expect(call.body).toEqual({
      grant_type: 'refresh_token',
      client_id: CONFIG.clientId,
      client_secret: CONFIG.clientSecret,
      refresh_token: CONFIG.refreshToken,
    });
    // cached: no second exchange until 60s before expiry
    await provider.acquire();
    expect(tokenClient.calls.length).toBe(1);
    clock.advance(1_800_000 - 30_000); // past the 60s-early-refresh boundary
    const refreshed = await provider.acquire();
    expect(refreshed.accessToken).toBe('pat-2');
    expect(tokenClient.calls.length).toBe(2);
  });

  it('maps token-endpoint failures to ConnectorAuthFailedError (no token leaked)', async () => {
    const tokenClient = new FakeTokenClient().onGrant('refresh_token', () => ({ status: 'error', error: 'INVALID_TOKEN' }));
    const provider = new HubSpotAuthProvider({
      clientId: 'c',
      clientSecret: 's',
      refreshToken: 'r',
      tokenUrl: 'https://api.hubapi.com/oauth/v1/token',
      client: tokenClient,
    });
    await expect(provider.acquire()).rejects.toBeInstanceOf(ConnectorAuthFailedError);
  });
});

describe('HubSpotApi — search body builder', () => {
  const api = new HubSpotApi({ http: new FakeEnterpriseClient(), apiBase: 'https://api.hubapi.com' });

  it('renders filter groups with operator-specific shapes (value/values/highValue)', () => {
    const body = api.buildSearchBody({
      filterGroups: [
        { filters: [{ propertyName: 'dealstage', operator: 'EQ', value: 'appointmentscheduled' }, { propertyName: 'pipeline', operator: 'IN', values: ['default', 'sales'] }] },
        { filters: [{ propertyName: 'amount', operator: 'BETWEEN', value: 100, highValue: 1000 }] },
      ],
      sorts: [{ propertyName: 'createdate', direction: 'DESCENDING' }],
      properties: ['dealname', 'amount'],
      limit: 25,
      after: 'cursor-1',
    });
    expect(body).toEqual({
      filterGroups: [
        { filters: [{ propertyName: 'dealstage', operator: 'EQ', value: 'appointmentscheduled' }, { propertyName: 'pipeline', operator: 'IN', values: ['default', 'sales'] }] },
        { filters: [{ propertyName: 'amount', operator: 'BETWEEN', value: 100, highValue: 1000 }] },
      ],
      sorts: [{ propertyName: 'createdate', direction: 'DESCENDING' }],
      query: null,
      properties: ['dealname', 'amount'],
      limit: 25,
      after: 'cursor-1',
    });
  });

  it('fails closed on empty searches and malformed operators', () => {
    expect(() => api.buildSearchBody({ filterGroups: [] })).toThrow(ConnectorValidationError);
    expect(() => api.buildSearchBody({ filterGroups: [{ filters: [{ propertyName: 'x', operator: 'IN' }] }] })).toThrow(ConnectorValidationError);
    expect(() => api.buildSearchBody({ filterGroups: [{ filters: [{ propertyName: 'x', operator: 'BETWEEN', value: 1 }] }] })).toThrow(ConnectorValidationError);
    expect(() => api.buildSearchBody({ filterGroups: [{ filters: [{ propertyName: 'x', operator: 'EQ' }] }] })).toThrow(ConnectorValidationError);
    // HAS_PROPERTY needs no value
    expect(() => api.buildSearchBody({ filterGroups: [{ filters: [{ propertyName: 'x', operator: 'HAS_PROPERTY' }] }] })).not.toThrow();
  });
});

describe('HubSpotConnector — DataConnector surface', () => {
  it('searches tickets with typed filters and maps results into records', async () => {
    const http = new FakeEnterpriseClient();
    http.route('POST', '/crm/v3/objects/tickets/search', () => ({
      json: {
        total: 1,
        results: [{ id: 't-1', properties: { subject: 'Printer on fire', content: 'sev1', hs_pipeline_stage: '1' }, createdAt: '2024-03-01T10:00:00Z', updatedAt: '2024-03-02T10:00:00Z', archived: false }],
        paging: { next: { after: 'page-2', link: 'https://api.hubapi.com/crm/v3/objects/tickets/search' } },
      },
    }));
    const fx = hubspotFixture({ http });
    await fx.connector.connect();
    expect(fx.connector.connectionState).toBe('connected');

    const page = await fx.connector.listRecords({ kinds: ['ticket'], updatedSince: NOW - 3_600_000, limit: 25, cursor: null, search: null });
    expect(page.records.length).toBe(1);
    expect(page.records[0]!.title).toBe('Printer on fire');
    expect(page.records[0]!.labels).toEqual(['1']); // pipeline stage as label
    const body = http.lastBody('POST', '/crm/v3/objects/tickets/search') as { filterGroups: Array<{ filters: Array<Record<string, unknown>> }> };
    expect(body.filterGroups[0]!.filters[0]).toMatchObject({ propertyName: 'hs_lastmodifieddate', operator: 'GTE' });
  });

  it('creates + updates + archives tickets through the gated write paths', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/crm/v3/objects/tickets', { id: 't-9', properties: { subject: 'New ticket' }, createdAt: '2024-03-01T10:00:00Z', updatedAt: '2024-03-01T10:00:00Z', archived: false });
    http.stub('PATCH', '/crm/v3/objects/tickets/t-9', { id: 't-9', properties: { subject: 'Renamed', hs_pipeline_stage: 'IN_PROGRESS' }, createdAt: '2024-03-01T10:00:00Z', updatedAt: '2024-03-02T10:00:00Z', archived: false });
    http.stub('DELETE', '/crm/v3/objects/tickets/t-9', {});
    const fx = hubspotFixture({ http });
    await fx.connector.connect();

    const created = await fx.connector.createRecord({ kind: 'ticket', title: 'New ticket', description: 'body', status: 'open', priority: 'none', assignees: [], labels: [], parentId: null, timing: null, fields: {} });
    expect(created.id).toBe('t-9');
    const createBody = http.lastBody('POST', '/crm/v3/objects/tickets') as Record<string, unknown>;
    expect(createBody['properties']).toMatchObject({ subject: 'New ticket', content: 'body', hs_pipeline_stage: 'NEW' });

    const updated = await fx.connector.updateRecord('ticket', 't-9', { title: 'Renamed', status: 'in-progress' });
    expect(updated.title).toBe('Renamed');
    const patchBody = http.lastBody('PATCH', '/crm/v3/objects/tickets/t-9') as Record<string, unknown>;
    expect(patchBody['properties']).toMatchObject({ subject: 'Renamed', hs_pipeline_stage: 'IN_PROGRESS' });

    await expect(fx.connector.deleteRecord('ticket', 't-9')).resolves.toBeUndefined();
    expect(http.callCount('DELETE', '/crm/v3/objects/tickets/t-9')).toBe(1);
    expect(fx.events.filter((e) => e.type === 'record.changed').map((e) => (e.type === 'record.changed' ? e.change : null))).toEqual(['created', 'updated']);
  });

  it('batch create enforces the platform cap before any traffic', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/crm/v3/objects/tickets/batch/create', { status: 'COMPLETE', results: [], numErrors: 0 });
    const fx = hubspotFixture({ http, config: { maxBatchSize: 2 } });
    await fx.connector.connect();
    const records = [{ subject: 'a' }, { subject: 'b' }, { subject: 'c' }];
    await expect(fx.connector.batchCreate('ticket', records)).rejects.toBeInstanceOf(ConnectorValidationError);
    expect(http.callCount('POST', '/crm/v3/objects/tickets/batch/create')).toBe(0);
    const two = await fx.connector.batchCreate('ticket', records.slice(0, 2));
    expect(two).toMatchObject({ status: 'COMPLETE' });
    const body = http.lastBody('POST', '/crm/v3/objects/tickets/batch/create') as { inputs: unknown[] };
    expect(body.inputs).toEqual([{ properties: { subject: 'a' } }, { properties: { subject: 'b' } }]);
  });

  it('lists pipelines with their deal stages', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('GET', '/crm/v3/pipelines/deals', {
      results: [
        { id: 'default', label: 'Sales pipeline', displayOrder: 1, active: true, default: true, archived: false, stages: [{ id: 'contractsent', label: 'Contract sent', displayOrder: 4, archived: false, metadata: null }] },
      ],
    });
    const fx = hubspotFixture({ http });
    await fx.connector.connect();
    const pipelines = await fx.connector.listPipelines('deals');
    expect(pipelines[0]!.label).toBe('Sales pipeline');
    expect(pipelines[0]!.stages[0]!.label).toBe('Contract sent');
  });
});

describe('HubSpot webhooks — signature v3 + events', () => {
  function ticketEvent(subscriptionType: string): Record<string, unknown> {
    return {
      subscriptionType,
      eventId: 99001,
      portalId: 424242,
      appId: 1234,
      occurredAt: Math.floor(NOW / 1000),
      subscriptionId: 55,
      attemptNumber: 1,
      objectId: 42,
      changeSource: 'CRM',
      propertyName: null,
      changeFlag: null,
      from: null,
      to: null,
    };
  }

  function signedDelivery(uri: string, rawBody: string, timestampSeconds: number, secret = CONFIG.webhookSecret): { uri: string; rawBody: string; signatureV3: string; timestamp: string } {
    const timestamp = String(timestampSeconds);
    const signature = new HubSpotApi({ http: new FakeEnterpriseClient(), apiBase: '' }).webhookSignatureV3(secret, { method: 'POST', uri, rawBody, timestamp });
    return { uri, rawBody, signatureV3: signature, timestamp };
  }

  it('verifies v3 signatures over method+uri+body+timestamp and rejects stale/rotated ones', async () => {
    const http = new FakeEnterpriseClient();
    const fx = hubspotFixture({ http });
    await fx.connector.connect();
    const rawBody = JSON.stringify([ticketEvent('ticket.creation')]);
    const ok = await fx.connector.handleWebhook(signedDelivery('/webhooks/hubspot', rawBody, NOW / 1000));
    expect(ok).toEqual({ ok: true, dispatched: 1 });
    expect(fx.events.some((e) => e.type === 'record.changed')).toBe(true);

    const stale = await fx.connector.handleWebhook(signedDelivery('/webhooks/hubspot', rawBody, NOW / 1000 - 400));
    expect(stale.ok).toBe(false);
    expect(stale.reason).toContain('too old');

    const forged = await fx.connector.handleWebhook(signedDelivery('/webhooks/hubspot', rawBody, NOW / 1000, 'wrong-secret'));
    expect(forged).toEqual({ ok: false, reason: 'v3 signature mismatch', dispatched: 0 });
  });

  it('falls back to the legacy v2 sha256(secret+body) signature when v3 is absent', () => {
    const api = new HubSpotApi({ http: new FakeEnterpriseClient(), apiBase: '' });
    const rawBody = '[{"subscriptionType":"contact.creation"}]';
    const v2 = sha256(`${CONFIG.webhookSecret}${rawBody}`);
    const now = NOW;
    // signatureV3 undefined → the legacy v2 path applies
    expect(api.verifyWebhook(CONFIG.webhookSecret, { method: 'POST', uri: '/hook', rawBody, signatureV2: v2, timestamp: String(now / 1000) }, { now })).toEqual({ ok: true });
    expect(api.verifyWebhook(CONFIG.webhookSecret, { method: 'POST', uri: '/hook', rawBody, signatureV2: 'deadbeef', timestamp: String(now / 1000) }, { now }).ok).toBe(false);
    expect(api.verifyWebhook(CONFIG.webhookSecret, { method: 'POST', uri: '/hook', rawBody, signatureV3: 'x'.repeat(64), timestamp: 'not-a-number' }, { now }).reason).toBe('bad timestamp');
  });

  it('dispatches ticket lifecycle events and ignores unmapped object types', async () => {
    const http = new FakeEnterpriseClient();
    const fx = hubspotFixture({ http });
    await fx.connector.connect();
    const raw = JSON.stringify([ticketEvent('ticket.propertyChange'), ticketEvent('contact.creation')]);
    const result = await fx.connector.handleWebhook(signedDelivery('/webhooks/hubspot', raw, NOW / 1000));
    expect(result.dispatched).toBe(2); // both events consumed + dispatched
    const changes = fx.events.filter((e) => e.type === 'record.changed');
    expect(changes.length).toBe(1); // only the ticket event maps to a record
    if (changes[0]?.type === 'record.changed') {
      expect(changes[0].change).toBe('updated');
      expect(changes[0].record.id).toBe('42');
      expect(changes[0].record.kind).toBe('ticket');
    }
  });

  it('parseWebhook fails closed on non-JSON and non-array bodies', () => {
    const api = new HubSpotApi({ http: new FakeEnterpriseClient(), apiBase: '' });
    expect(() => api.parseWebhook('not json')).toThrow(ConnectorValidationError);
    expect(() => api.parseWebhook('{"a":1}')).toThrow(ConnectorValidationError);
  });
});

describe('HubSpot error ladder — 429/409 surfacing', () => {
  it('maps 429 responses onto ConnectorRateLimitError honoring Retry-After', async () => {
    const http = new FakeEnterpriseClient();
    http.route('POST', '/crm/v3/objects/tickets/search', () => ({ status: 429, headers: { 'retry-after': '7' }, json: { message: 'rate limited' } }));
    const fx = hubspotFixture({ http });
    await fx.connector.connect();
    const error = await fx.connector.listRecords({ kinds: ['ticket'], updatedSince: null, limit: 10, cursor: null, search: 'incident' }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ConnectorRateLimitError);
    expect((error as ConnectorRateLimitError).retryAfterMs).toBe(7_000);
  });

  it('carries 409 conflict statuses on the typed platform error', async () => {
    const http = new FakeEnterpriseClient();
    http.route('POST', '/crm/v3/objects/tickets', () => ({ status: 409, json: { message: 'CONFLICT', error_description: 'ticket exists' } }));
    const fx = hubspotFixture({ http });
    await fx.connector.connect();
    const error = await fx.connector.createRecord({ kind: 'ticket', title: 'dup', description: '', status: null, priority: 'none', assignees: [], labels: [], parentId: null, timing: null, fields: {} }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ status: 409, platformCode: 'CONFLICT' });
  });
});
