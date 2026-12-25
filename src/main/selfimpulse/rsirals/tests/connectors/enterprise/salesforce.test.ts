/**
 * Salesforce connector (REQUIRED coverage): OAuth2 JWT-bearer assertions
 * (iss = consumer key, sub = integration user, aud = instance base, 5-min
 * lifetime) with the refresh-token fallback, the SOQL builder (operators,
 * IN-lists, LIKE, null checks, ORDER/LIMIT/OFFSET + string escaping), the
 * query executor with nextRecordsUrl pagination, sobject CRUD + describe,
 * Bulk API 2.0 ingest orchestration (job create → CSV upload → close →
 * poll → failedResults) and bulk query jobs, CDC channel mapping + the
 * ReplayId cursor resume, and DailyApiRequests limits monitoring.
 */
import { describe, expect, it } from 'vitest';
import { SalesforceConnector } from '../../../src/connectors/enterprise/salesforce/connector.js';
import { SalesforceAuthProvider } from '../../../src/connectors/enterprise/salesforce/auth.js';
import { SalesforceApi, recordsToCsv, csvCell } from '../../../src/connectors/enterprise/salesforce/api.js';
import { SoqlBuilder, buildSoql, escapeSoqlString } from '../../../src/connectors/enterprise/salesforce/soql.js';
import { PlatformEventSubscriber, cdcChannelFor, cdcChangeOf } from '../../../src/connectors/enterprise/salesforce/events.js';
import { decodeJwtShape } from '../../../src/connectors/core/auth/enterprise.js';
import { ConnectorAuthFailedError, ConnectorValidationError } from '../../../src/connectors/core/errors/index.js';
import { FakeEnterpriseClient, FakeTokenClient, HmacTestSigner, ManualClock, connectorHarness } from './helpers.js';

const CONFIG = {
  instanceBase: 'https://acme.my.salesforce.com',
  consumerKey: 'consumer-key-1',
  apiUser: 'integration@acme.test',
  apiVersion: 'v60.0',
};

/** Register the default DailyApiRequests limits route on a custom fake client. */
function withLimits(http: FakeEnterpriseClient): FakeEnterpriseClient {
  http.route('GET', `/services/data/${CONFIG.apiVersion}/limits`, () => ({
    json: { DailyApiRequests: { Max: 100_000, Remaining: 95_000 }, ConcurrentApiRequests: { Max: 20, Remaining: 20 } },
  }));
  return http;
}

function salesforceFixture(opts: { http?: FakeEnterpriseClient; clock?: ManualClock; config?: Record<string, unknown> } = {}) {
  const http = opts.http ?? withLimits(new FakeEnterpriseClient());
  const clock = opts.clock ?? new ManualClock();
  const tokenClient = new FakeTokenClient().onGrant('urn:ietf:params:oauth:grant-type:jwt-bearer', () => ({
    access_token: 'sf-access-token',
    instance_url: CONFIG.instanceBase,
  }));
  const base = connectorHarness('salesforce', { ...CONFIG, ...(opts.config ?? {}) }, { http, clock });
  const ctx = {
    ...base.ctx,
    config: {
      ...base.ctx.config,
      signer: new HmacTestSigner('sf-private-key'),
      transports: { http, clock: { now: clock.now, sleep: clock.sleep }, tokenClient },
    },
  };
  const connector = new SalesforceConnector(ctx);
  return { connector, http, clock, events: base.events, safety: base.safety, tokenClient };
}

/** A Case-shaped sobject record. */
function caseRecord(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    Id: id,
    Subject: 'Portal login broken',
    Status: 'New',
    Priority: 'P2',
    Description: 'user cannot log in',
    OwnerId: '005xx000001',
    CreatedDate: '2024-03-01T10:00:00.000+0000',
    LastModifiedDate: '2024-03-02T11:00:00.000+0000',
    IsDeleted: false,
    ...overrides,
  };
}

describe('Salesforce auth — JWT bearer + refresh fallback', () => {
  it('builds 5-minute JWT assertions: iss = consumer key, sub = integration user, aud = instance', () => {
    const provider = new SalesforceAuthProvider({
      instanceBase: CONFIG.instanceBase,
      consumerKey: CONFIG.consumerKey,
      apiUser: CONFIG.apiUser,
      signer: new HmacTestSigner('key'),
      client: new FakeTokenClient(),
      clock: () => 1_700_000_000_000,
    });
    const jwt = provider.buildAssertion(1_700_000_000);
    const { header, claims } = decodeJwtShape(jwt);
    expect(header.alg).toBe('HS256');
    expect(claims.iss).toBe(CONFIG.consumerKey);
    expect(claims.sub).toBe(CONFIG.apiUser);
    expect(claims.aud).toBe(CONFIG.instanceBase);
    expect(claims.exp - claims.iat).toBe(300); // Salesforce caps assertion lifetime at 5 min
    expect(claims.scope).toBe('api refresh_token offline_access');
  });

  it('exchanges the assertion on the jwt-bearer grant and adopts the instance_url', async () => {
    const clock = new ManualClock();
    const tokenClient = new FakeTokenClient().onGrant('urn:ietf:params:oauth:grant-type:jwt-bearer', () => ({
      access_token: 'sf-token-1',
      instance_url: 'https://acme.my.salesforce.com',
    }));
    const provider = new SalesforceAuthProvider({
      instanceBase: CONFIG.instanceBase,
      consumerKey: CONFIG.consumerKey,
      apiUser: CONFIG.apiUser,
      signer: new HmacTestSigner('key'),
      client: tokenClient,
      clock: clock.now,
    });
    const bundle = await provider.acquire();
    expect(bundle.accessToken).toBe('sf-token-1');
    expect(provider.instanceUrl).toBe('https://acme.my.salesforce.com');
    const call = tokenClient.callsFor('urn:ietf:params:oauth:grant-type:jwt-bearer')[0]!;
    expect(call.url).toBe('https://acme.my.salesforce.com/services/oauth2/token');
    expect(call.body['grant_type']).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    // no expires_in → 60-minute session TTL is assumed
    expect(bundle.expiresAt).toBe(clock.now() + 3_600_000);
  });

  it('falls back to the refresh-token grant without a signer and fails without either', async () => {
    const tokenClient = new FakeTokenClient().onGrant('refresh_token', () => ({ access_token: 'sf-refreshed', expires_in: 1800 }));
    const provider = new SalesforceAuthProvider({
      instanceBase: CONFIG.instanceBase,
      consumerKey: CONFIG.consumerKey,
      apiUser: CONFIG.apiUser,
      refreshToken: 'refresh-1',
      clientSecret: 'secret-1',
      client: tokenClient,
    });
    const bundle = await provider.acquire();
    expect(bundle.accessToken).toBe('sf-refreshed');
    const call = tokenClient.callsFor('refresh_token')[0]!;
    expect(call.body).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'refresh-1', client_id: CONFIG.consumerKey, client_secret: 'secret-1' });
    const bare = new SalesforceAuthProvider({ instanceBase: CONFIG.instanceBase, consumerKey: 'k', apiUser: 'u', client: new FakeTokenClient() });
    await expect(bare.acquire()).rejects.toBeInstanceOf(ConnectorAuthFailedError);
  });
});

describe('SOQL builder', () => {
  it('renders SELECT/WHERE/ORDER/LIMIT/OFFSET with escaping and aggregates', () => {
    const soql = new SoqlBuilder('Case')
      .select('Id', 'Subject', 'Account.Name')
      .aggregate('COUNT', 'Id', 'total')
      .where('Status', '=', 'New')
      .where('Priority', 'IN', ['P1', 'P2'])
      .whereLike('Subject', '%login%')
      .whereNull('ClosedDate')
      .orderBy('LastModifiedDate', 'DESC', 'LAST')
      .limit(50)
      .offset(100)
      .build();
    expect(soql).toBe(
      "SELECT Id, Subject, Account.Name, COUNT(Id) total FROM Case WHERE Status = 'New' AND Priority IN ('P1', 'P2') AND Subject LIKE '%login%' AND ClosedDate = null ORDER BY LastModifiedDate DESC NULLS LAST LIMIT 50 OFFSET 100",
    );
    expect(escapeSoqlString("O'Brien \\ Co")).toBe("O''Brien \\\\ Co");
  });

  it('fails closed on invalid query shapes (null ops, non-array IN, bad limits)', () => {
    expect(() => buildSoql({ fields: [], object: 'Case' })).toThrow(ConnectorValidationError);
    expect(() => buildSoql({ fields: ['Id'], object: 'Case', where: [{ field: 'A', op: 'LIKE', value: null }] })).toThrow(ConnectorValidationError);
    expect(() => buildSoql({ fields: ['Id'], object: 'Case', where: [{ field: 'A', op: 'IN', value: 'x' }] })).toThrow(ConnectorValidationError);
    expect(() => buildSoql({ fields: ['Id'], object: 'Case', limit: -1 })).toThrow(ConnectorValidationError);
    expect(() => buildSoql({ fields: ['Id'], object: 'Case', offset: -5 })).toThrow(ConnectorValidationError);
  });
});

describe('SalesforceApi — queries + sobjects + limits', () => {
  function api(http: FakeEnterpriseClient): SalesforceApi {
    return new SalesforceApi({ http, apiVersion: CONFIG.apiVersion });
  }

  it('executes SOQL (URL-encoded) and follows nextRecordsUrl pagination', async () => {
    const http = new FakeEnterpriseClient();
    http.route('GET', `/services/data/${CONFIG.apiVersion}/query`, () => ({
      json: { totalSize: 2, done: false, records: [caseRecord('500a')], nextRecordsUrl: `/services/data/${CONFIG.apiVersion}/query/next-1` },
    }));
    http.route('GET', `/services/data/${CONFIG.apiVersion}/query/next-1`, () => ({ json: { totalSize: 2, done: true, records: [caseRecord('500b')], nextRecordsUrl: null } }));
    const client = api(http);
    const first = await client.query("SELECT Id FROM Case WHERE Status = 'New'");
    expect(first.done).toBe(false);
    expect(first.records.length).toBe(1);
    const all = await client.queryAll('SELECT Id FROM Case');
    expect(all.map((r) => r['Id'])).toEqual(['500a', '500b']);
    const request = http.recorded('GET', `/services/data/${CONFIG.apiVersion}/query`)[0]!;
    expect(request.query['q']).toBe(encodeURIComponent("SELECT Id FROM Case WHERE Status = 'New'"));
  });

  it('runs sobject CRUD (create/update/upsert/delete/get) and describe', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', `/services/data/${CONFIG.apiVersion}/sobjects/Case`, { id: '500new', success: true, errors: [] });
    http.stub('PATCH', `/services/data/${CONFIG.apiVersion}/sobjects/Case/500new`, {});
    http.stub('PATCH', `/services/data/${CONFIG.apiVersion}/sobjects/Case/ExternalId__c/EXT-1`, { id: '500up', success: true, created: false });
    http.stub('DELETE', `/services/data/${CONFIG.apiVersion}/sobjects/Case/500gone`, {});
    http.route('GET', `/services/data/${CONFIG.apiVersion}/sobjects/Case/500new`, () => ({ json: caseRecord('500new') }));
    http.route('GET', `/services/data/${CONFIG.apiVersion}/sobjects/Case/describe`, () => ({
      json: { name: 'Case', label: 'Case', keyPrefix: '500', fields: [{ name: 'Status', label: 'Status', type: 'picklist', picklistValues: [{ value: 'New', label: 'New', defaultValue: true }] }] },
    }));
    const client = api(http);
    expect(await client.create('Case', { Subject: 'x' })).toMatchObject({ id: '500new', success: true });
    await client.update('Case', '500new', { Status: 'Working' });
    expect(http.lastBody('PATCH', `/services/data/${CONFIG.apiVersion}/sobjects/Case/500new`)).toEqual({ Status: 'Working' });
    expect(await client.upsert('Case', 'ExternalId__c', 'EXT-1', { Status: 'Working' })).toMatchObject({ id: '500up', created: false });
    await client.remove('Case', '500gone');
    expect(await client.get('Case', '500new')).toMatchObject({ Id: '500new' });
    const described = await client.describe('Case');
    expect(described.fields[0]!.name).toBe('Status');
    expect(described.fields[0]!.picklistValues[0]!.value).toBe('New');
  });

  it('monitors DailyApiRequests consumption and degrades health at ≥90%', async () => {
    const http = new FakeEnterpriseClient();
    http.route('GET', `/services/data/${CONFIG.apiVersion}/limits`, () => ({ json: { DailyApiRequests: { Max: 1_000, Remaining: 50 } } }));
    const fx = salesforceFixture({ http });
    await fx.connector.connect(); // picks up the 95% usage snapshot
    const usage = await fx.connector.limits();
    expect(usage).toMatchObject({ used: 950, max: 1_000, remaining: 50, ratio: 0.95 });
    expect((await fx.connector.health()).status).toBe('degraded');
  });
});

describe('Bulk API 2.0 — ingest orchestration + query jobs', () => {
  it('bulkIngest: create job → upload CSV → close → poll to JobComplete with failedResults', async () => {
    const http = withLimits(new FakeEnterpriseClient());
    const clock = new ManualClock();
    http.stub('POST', `/services/data/${CONFIG.apiVersion}/jobs/ingest`, { id: 'job-1', object: 'Case', operation: 'insert', state: 'Open', contentType: 'CSV' });
    http.stub('PUT', `/services/data/${CONFIG.apiVersion}/jobs/ingest/job-1/batches`, {});
    http.stub('PATCH', `/services/data/${CONFIG.apiVersion}/jobs/ingest/job-1`, { id: 'job-1', state: 'UploadComplete' });
    http.route('GET', `/services/data/${CONFIG.apiVersion}/jobs/ingest/job-1`, (_req, nth) =>
      nth === 1
        ? { json: { id: 'job-1', state: 'InProgress' } }
        : { json: { id: 'job-1', state: 'JobComplete', numberRecordsProcessed: 3, numberRecordsFailed: 1 } },
    );
    http.route('GET', `/services/data/${CONFIG.apiVersion}/jobs/ingest/job-1/failedResults`, () => ({
      json: null,
      text: '"Id","Success","Error"\n"500bad","false","INVALID_FIELD: Bad value"',
    }));
    const fx = salesforceFixture({ http, clock });
    await fx.connector.connect();

    const outcome = await fx.connector.bulkIngest('ticket', [
      { Subject: 'a', Status: 'New' },
      { Subject: 'b', Status: 'New' },
      { Subject: 'bad, "quoted"', Status: 'New' },
    ], { pollIntervalMs: 10, maxPolls: 5 });
    expect(outcome).toMatchObject({ jobId: 'job-1', state: 'JobComplete', processed: 3, failed: 1 });
    expect(outcome.failedResultsCsv).toContain('INVALID_FIELD');

    const upload = http.recorded('PUT', `/services/data/${CONFIG.apiVersion}/jobs/ingest/job-1/batches`)[0]!;
    expect(upload.contentType).toBe('text/csv');
    expect(upload.rawBody).toBe('Subject,Status\na,New\nb,New\n"bad, ""quoted""",New');
    const create = http.lastBody('POST', `/services/data/${CONFIG.apiVersion}/jobs/ingest`) as Record<string, unknown>;
    expect(create['operation']).toBe('insert');
    expect(create['contentType']).toBe('CSV');
  });

  it('CSV encoding quotes RFC 4180 style (commas, quotes, newlines)', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('with,comma')).toBe('"with,comma"');
    expect(csvCell('with "quotes"')).toBe('"with ""quotes"""');
    expect(csvCell(null)).toBe('');
    expect(recordsToCsv([{ A: 1, B: 'x' }, { A: 2, B: 'y,z' }])).toBe('A,B\n1,x\n2,"y,z"');
    expect(recordsToCsv([])).toBe('');
  });

  it('bulkQuery: create job → poll → download CSV results', async () => {
    const http = withLimits(new FakeEnterpriseClient());
    const clock = new ManualClock();
    http.stub('POST', `/services/data/${CONFIG.apiVersion}/jobs/query`, { id: 'qjob-1', operation: 'query', query: 'SELECT Id FROM Case', state: 'UploadComplete' });
    http.route('GET', `/services/data/${CONFIG.apiVersion}/jobs/query/qjob-1`, (_req, nth) =>
      nth === 1 ? { json: { id: 'qjob-1', operation: 'query', query: 'SELECT Id FROM Case', state: 'InProgress' } } : { json: { id: 'qjob-1', operation: 'query', query: 'SELECT Id FROM Case', state: 'JobComplete' } },
    );
    http.route('GET', `/services/data/${CONFIG.apiVersion}/jobs/query/qjob-1/results`, () => ({ json: null, text: '"Id"\n"500a"\n"500b"' }));
    const fx = salesforceFixture({ http, clock });
    await fx.connector.connect();
    const csv = await fx.connector.bulkQuery('SELECT Id FROM Case', { pollIntervalMs: 10, maxPolls: 5 });
    expect(csv).toBe('"Id"\n"500a"\n"500b"');
    const job = http.lastBody('POST', `/services/data/${CONFIG.apiVersion}/jobs/query`) as Record<string, unknown>;
    expect(job['operation']).toBe('query');
  });
});

describe('Platform events / CDC — ReplayId cursor resume', () => {
  it('maps CDC channels and change types', () => {
    expect(cdcChannelFor('Account')).toBe('AccountChangeEvent');
    expect(cdcChannelFor('AccountChangeEvent')).toBe('AccountChangeEvent');
    expect(cdcChangeOf({ event: { replayId: 3, createdDate: null, type: 'created' }, payload: { Id: 'a1' } })).toMatchObject({ changeType: 'created', recordId: 'a1' });
    expect(cdcChangeOf({ event: { replayId: 4, createdDate: null, type: null }, payload: { ChangeEventHeader: { changeType: 'DELETE', recordIds: ['a2'] } } })).toMatchObject({ changeType: 'deleted', recordId: 'a2' });
    expect(cdcChangeOf({ event: { replayId: 5, createdDate: null, type: 'AccountChangeEvent' }, payload: {} })).toMatchObject({ changeType: 'updated', recordId: null });
  });

  it('long-polls the event channel and advances the ReplayId cursor (stop from onMessage)', async () => {
    const http = new FakeEnterpriseClient();
    const clock = new ManualClock();
    const api = new SalesforceApi({ http, apiVersion: CONFIG.apiVersion });
    http.route('GET', `/services/data/${CONFIG.apiVersion}/event/CaseChangeEvent`, (req) => ({
      json: {
        schema: null,
        message: [
          { event: { replayId: 11, createdDate: '2024-03-01T10:00:00Z', type: 'create' }, payload: { Id: '500c' } },
          { event: { replayId: 12, createdDate: '2024-03-01T10:01:00Z', type: 'update' }, payload: { Id: '500c' } },
        ].slice(req.query?.['-ReplayId'] === undefined ? 0 : 1),
      },
    }));
    const seen: Array<{ replayId: number; payloadId: string }> = [];
    const subscriber = new PlatformEventSubscriber({
      api,
      channel: 'CaseChangeEvent',
      clock: { now: clock.now, sleep: clock.sleep },
      onMessage: (message) => {
        seen.push({ replayId: message.event.replayId ?? -1, payloadId: String(message.payload['Id']) });
        subscriber.stop(); // deterministic end of the loop
      },
    });
    await subscriber.start();
    // the whole batch is dispatched before the loop observes stop()
    expect(seen).toEqual([
      { replayId: 11, payloadId: '500c' },
      { replayId: 12, payloadId: '500c' },
    ]);
    expect(subscriber.resumeCursor).toBe('12'); // batch cursor advanced to the last replayId
    expect(subscriber.consumed).toBe(2);
    expect(subscriber.error()).toBeNull();
  });
});

describe('SalesforceConnector — DataConnector surface', () => {
  it('connects via JWT-bearer, lists and creates Case records through SOQL + sobjects', async () => {
    const http = withLimits(new FakeEnterpriseClient());
    http.route('GET', `/services/data/${CONFIG.apiVersion}/query`, () => ({
      json: { totalSize: 1, done: true, records: [caseRecord('500a', { Status: 'Working' })], nextRecordsUrl: null },
    }));
    http.stub('POST', `/services/data/${CONFIG.apiVersion}/sobjects/Case`, { id: '500new', success: true, errors: [] });
    const fx = salesforceFixture({ http });
    await fx.connector.connect();
    expect(fx.connector.connectionState).toBe('connected');
    expect(fx.tokenClient.calls.length).toBe(1); // JWT-bearer exchange

    const page = await fx.connector.listRecords({ kinds: ['ticket'], updatedSince: null, limit: 25, cursor: null, search: null });
    expect(page.records.length).toBe(1);
    const record = page.records[0]!;
    expect(record.title).toBe('Portal login broken');
    expect(record.status).toBe('in-progress'); // Case 'Working' → in-progress
    expect(record.priority).toBe('high'); // P2 → high
    const queryRequest = http.recorded('GET', `/services/data/${CONFIG.apiVersion}/query`)[0]!;
    const soql = decodeURIComponent(String(queryRequest.query['q']));
    expect(soql).toContain('FROM Case');
    expect(soql).toContain('ORDER BY LastModifiedDate DESC');
    expect(soql).toContain('LIMIT 25');

    const created = await fx.connector.createRecord({
      kind: 'ticket',
      title: 'Escalation',
      description: 'sev1',
      status: 'blocked',
      priority: 'urgent',
      assignees: [],
      labels: ['sev1'],
      parentId: null,
      timing: null,
      fields: {},
    });
    expect(created.id).toBe('500new');
    const body = http.lastBody('POST', `/services/data/${CONFIG.apiVersion}/sobjects/Case`) as Record<string, unknown>;
    expect(body['Subject']).toBe('Escalation');
    expect(body['Status']).toBe('Escalated'); // blocked → Escalated
    expect(body['Priority']).toBe('P1');
    expect(fx.events.some((e) => e.type === 'record.changed')).toBe(true);
  });

  it('maps update patches onto Case fields and re-reads the record', async () => {
    const http = withLimits(new FakeEnterpriseClient());
    http.route('GET', `/services/data/${CONFIG.apiVersion}/sobjects/Case/500a`, () => ({ json: caseRecord('500a', { Status: 'Closed' }) }));
    http.stub('PATCH', `/services/data/${CONFIG.apiVersion}/sobjects/Case/500a`, {});
    const fx = salesforceFixture({ http });
    await fx.connector.connect();
    const updated = await fx.connector.updateRecord('ticket', '500a', { status: 'done', title: 'Resolved' });
    expect(updated.status).toBe('done'); // 'Closed' → done
    const patch = http.lastBody('PATCH', `/services/data/${CONFIG.apiVersion}/sobjects/Case/500a`) as Record<string, unknown>;
    expect(patch['Status']).toBe('Closed');
    expect(patch['Subject']).toBe('Resolved');
  });

  it('rejects writes for kinds without an sobject binding (fail-closed)', async () => {
    const fx = salesforceFixture();
    await fx.connector.connect();
    await expect(
      fx.connector.createRecord({ kind: 'file', title: 'x', description: '', status: null, priority: 'none', assignees: [], labels: [], parentId: null, timing: null, fields: {} }),
    ).rejects.toBeInstanceOf(ConnectorValidationError);
  });
});
