/**
 * Microsoft Graph orchestration (REQUIRED coverage — delta/batch): $batch
 * chunking with 429 sub-request retries honoring Retry-After, delta queries
 * (nextLink pagination → deltaLink resume cursor), the change-notification
 * subscription lifecycle + the validationToken handshake, and the webhook
 * clientState verification (cross-tenant replay rejected, fail-closed).
 */
import { describe, expect, it } from 'vitest';
import { GraphApiClient } from '../../../src/connectors/enterprise/msgraph/graph-client.js';
import { TeamsOps } from '../../../src/connectors/enterprise/msgraph/teams.js';
import { buildEnterpriseSafetyBridge } from '../../../src/connectors/enterprise/safety.js';
import { clientStateFor } from '../../../src/connectors/enterprise/tenant.js';
import { ConnectorValidationError } from '../../../src/connectors/core/errors/index.js';
import { FakeEnterpriseClient, ManualClock, safetyHarness, testTenant } from './helpers.js';

function graphClient(http: FakeEnterpriseClient) {
  const clock = new ManualClock();
  return new GraphApiClient({ http, tenant: testTenant(), clock: { now: clock.now, sleep: clock.sleep }, batchSize: 2 });
}

describe('GraphApiClient.$batch', () => {
  it('chunks >20-equivalent batches to the configured size', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/$batch', { responses: [] });
    const client = graphClient(http);
    const requests = Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, method: 'GET' as const, url: `/me/thing${i}` }));
    await client.batch(requests);
    expect(http.callCount('POST', '/$batch')).toBe(3); // chunks of 2,2,1
    const bodies = http.bodies('POST', '/$batch') as Array<{ requests: Array<{ id: string; url: string }> }>;
    expect(bodies[0]!.requests.map((r) => r.id)).toEqual(['r0', 'r1']);
    expect(bodies[2]!.requests.length).toBe(1);
  });

  it('retries 429 sub-requests after Retry-After (final pass succeeds)', async () => {
    const http = new FakeEnterpriseClient();
    const clock = new ManualClock();
    http
      .route('POST', '/$batch', (_req, nth) =>
        nth === 1
          ? { json: { responses: [{ id: 'throttled', status: 429, headers: { 'Retry-After': '2' }, body: null }] } }
          : { json: { responses: [{ id: 'throttled', status: 200, headers: null, body: { recovered: true } }] } },
      );
    const client = new GraphApiClient({ http, tenant: testTenant(), clock: { now: clock.now, sleep: clock.sleep }, batchSize: 20 });
    const outcomes = await client.batch([{ id: 'throttled', method: 'GET', url: '/b' }], { maxRetries: 1 });
    expect(outcomes.size).toBe(1);
    expect(outcomes.get('throttled')!.status).toBe(200); // retried sub-request succeeded
    expect(outcomes.get('throttled')!.body).toEqual({ recovered: true });
    expect(http.callCount('POST', '/$batch')).toBe(2);
    // the retry honored the 2-second Retry-After via the manual clock
    expect(clock.now()).toBe(1_700_000_000_000 + 2_000);
  });

  it('fails closed on an empty $batch body', async () => {
    const http = new FakeEnterpriseClient();
    http.route('POST', '/$batch', () => ({ json: null, status: 200 }));
    const client = graphClient(http);
    await expect(client.batch([{ id: 'x', method: 'GET', url: '/a' }])).rejects.toBeInstanceOf(ConnectorValidationError);
  });
});

describe('GraphApiClient.delta', () => {
  it('follows nextLinks until the deltaLink and returns it as the resume cursor', async () => {
    const http = new FakeEnterpriseClient();
    http.route('GET', '/me/messages*', (req) => {
      const secondPage = req.path.includes('skiptoken');
      if (secondPage) {
        return { json: { value: [{ id: 'm2' }], '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/messages/delta(token=abc)' } };
      }
      return { json: { value: [{ id: 'm1' }], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/messages?$skiptoken=page2' } };
    });
    const client = graphClient(http);
    const result = await client.delta<Record<string, unknown>>('/me/messages', {});
    expect(result.items.map((i) => i['id'])).toEqual(['m1', 'm2']);
    expect(result.pages).toBe(2);
    expect(result.deltaLink).toContain('delta(token=abc)');
    expect(result.nextLink).toBeNull();
  });

  it('resumes from a saved deltaLink and honors the page budget', async () => {
    const http = new FakeEnterpriseClient();
    // the resume page is /me/messages/delta(token=…) — its own route (the
    // segment wildcard does not cross the slash); follow-ups hit ?$skiptoken
    http.route('GET', '/me/messages/delta*', () => ({ json: { value: [{ id: 'x' }], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/messages?$skiptoken=more' } }));
    http.route('GET', '/me/messages*', () => ({ json: { value: [{ id: 'x' }], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/messages?$skiptoken=more' } }));
    const client = graphClient(http);
    const result = await client.delta('/me/messages', { resumeDeltaLink: 'https://graph.microsoft.com/v1.0/me/messages/delta(token=resume)', maxPages: 3 });
    expect(result.pages).toBe(3);
    expect(result.nextLink).not.toBeNull(); // budget exhausted → cursor surfaced
    expect(result.items.length).toBe(3);
    const firstPath = http.requests.find((r) => r.method === 'GET')!.path;
    expect(firstPath).toContain('delta(token=resume)');
  });
});

describe('Graph change-notification subscriptions', () => {
  it('creates subscriptions with expiry + tenant clientState', async () => {
    const http = new FakeEnterpriseClient();
    const clock = new ManualClock();
    http.stub('POST', '/subscriptions', { id: 'sub-1', resource: '/teams/t/channels/c/messages', changeType: 'created,updated,deleted', notificationUrl: 'https://cb.test/hook', expirationDateTime: new Date(clock.now() + 4230 * 60_000).toISOString(), clientState: 'state' });
    const client = new GraphApiClient({ http, tenant: testTenant(), clock: { now: clock.now, sleep: clock.sleep } });
    const sub = await client.createSubscription({
      resource: '/teams/t/channels/c/messages',
      notificationUrl: 'https://cb.test/hook',
      clientState: clientStateFor(testTenant(), 'secret'),
      ttlMinutes: 4230,
    });
    expect(sub.id).toBe('sub-1');
    const body = http.lastBody('POST', '/subscriptions') as Record<string, unknown>;
    expect(body['changeType']).toBe('created,updated,deleted');
    expect(body['resource']).toBe('/teams/t/channels/c/messages');
    expect(String(body['expirationDateTime'])).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('answers the validationToken handshake with the raw token body', () => {
    const client = graphClient(new FakeEnterpriseClient());
    const ok = client.handleValidationRequest({ validationToken: 'Validation%20Token%20xyz' });
    expect(ok).toEqual({ status: 200, body: 'Validation%20Token%20xyz', ok: true });
    expect(client.handleValidationRequest({})).toEqual({ status: 400, body: 'missing validationToken', ok: false });
  });

  it('renews near-expiry subscriptions and tears down on unsubscribe', async () => {
    const http = new FakeEnterpriseClient();
    const clock = new ManualClock();
    const harness = safetyHarness({ clock });
    const bridge = buildEnterpriseSafetyBridge({ platform: 'msgraph', config: { safety: harness.ports }, tenant: testTenant(), endpoints: { default: 'https://graph.test' }, now: clock.now });
    http.stub('POST', '/subscriptions', { id: 'sub-9', resource: '/chats/c1/messages', changeType: 'created,updated,deleted', notificationUrl: 'https://cb.test/hook', expirationDateTime: new Date(clock.now() + 60 * 60_000).toISOString(), clientState: 's' });
    http.route('PATCH', '/subscriptions/*', () => ({ json: { id: 'sub-9', resource: '/chats/c1/messages', changeType: 'created,updated,deleted', notificationUrl: 'https://cb.test/hook', expirationDateTime: new Date(clock.now() + 4230 * 60_000).toISOString(), clientState: 's' } }));
    const client = new GraphApiClient({ http, tenant: testTenant(), clock: { now: clock.now, sleep: clock.sleep } });
    const teams = new TeamsOps({ graph: client, bridge, tenant: testTenant(), webhookSecret: 'sec', notificationUrl: 'https://cb.test/hook', subscriptionTtlMinutes: 4230, selfUserId: null });
    await teams.subscribeChatMessages('c1');
    expect(teams.activeSubscriptions).toEqual(['sub-9']);
    clock.advance(4_180 * 60_000); // inside the renew threshold
    const renewed = await teams.renewExpiring(clock.now(), 120);
    expect(renewed).toEqual(['sub-9']);
    await teams.unsubscribeAll();
    expect(teams.activeSubscriptions).toEqual([]);
  });
});

describe('TeamsOps webhook processing (clientState fail-closed)', () => {
  function teamsFixture(http: FakeEnterpriseClient, webhookSecret = 'sec') {
    const clock = new ManualClock();
    const harness = safetyHarness({ clock });
    const bridge = buildEnterpriseSafetyBridge({ platform: 'msgraph', config: { safety: harness.ports }, tenant: testTenant(), endpoints: { default: 'https://graph.test' }, now: clock.now });
    const teams = new TeamsOps({ graph: new GraphApiClient({ http, tenant: testTenant(), clock: { now: clock.now, sleep: clock.sleep } }), bridge, tenant: testTenant(), webhookSecret, notificationUrl: 'https://cb.test/hook', subscriptionTtlMinutes: 4230, selfUserId: null });
    return { teams, http, clock };
  }

  it('rejects notifications whose clientState does not match the tenant secret', async () => {
    const { teams } = teamsFixture(new FakeEnterpriseClient());
    const body = {
      value: [
        { changeType: 'created', clientState: 'forged-state', resource: '/chats/c1/messages', resourceData: { id: 'm1', '@odata.type': '#microsoft.graph.chatMessage', '@odata.id': 'x' }, subscriptionId: 'sub-1', tenantId: 'entra', sequenceNumber: 1 },
      ],
    };
    await expect(teams.processWebhookBody(body)).rejects.toBeInstanceOf(ConnectorValidationError);
  });

  it('fetches back + bridges valid notifications and dedupes redeliveries', async () => {
    const http = new FakeEnterpriseClient();
    const state = clientStateFor(testTenant(), 'sec');
    http.route('GET', '/chats/c1/messages/m1', () => ({
      json: {
        id: 'm1',
        chatId: 'c1',
        createdDateTime: new Date(1_700_000_000_000).toISOString(),
        body: { contentType: 'text', content: 'hello from teams' },
        from: { user: { id: 'u1', displayName: 'User One', userIdentityType: 'aadUser' }, application: null, device: null },
      },
    }));
    const { teams } = teamsFixture(http);
    const notification = {
      changeType: 'created' as const,
      clientState: state,
      resource: '/chats/c1/messages',
      resourceData: { id: 'm1', '@odata.type': '#microsoft.graph.chatMessage', '@odata.id': 'chats/c1/messages/m1' },
      subscriptionId: 'sub-1',
      tenantId: 'entra',
      sequenceNumber: 1,
    };
    const first = await teams.processWebhookBody({ value: [notification] });
    expect(first.length).toBe(1);
    expect(first[0]!.text).toBe('hello from teams');
    expect(first[0]!.channelId).toBe('chat:c1');
    // redelivery of the same notification is deduped
    const second = await teams.processWebhookBody({ value: [notification] });
    expect(second.length).toBe(0);
  });
});
