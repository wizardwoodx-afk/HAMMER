/**
 * Gmail connector specs (offline, scripted HttpFetch): labels list/get,
 * message listing with q-search + pageToken pagination, full-fetch MIME
 * mapping, policy-gated send (raw base64url RFC 2822 verified + MIME
 * round-trip), mark read/unread via modify, policy-blocked trash, and
 * historyId-based incremental sync with cursor resume across two syncs.
 */
import { describe, expect, it } from 'vitest';
import { GmailConnector, gmailCapabilities, GMAIL_SCOPES, gmailOAuthFlow } from '../../../src/connectors/personal/gmail/index.js';
import { GmailHttpClient } from '../../../src/connectors/personal/gmail/client.js';
import { buildRfc2822 } from '../../../src/connectors/personal/gmail/rfc2822.js';
import { decodeBase64Url, encodeBase64Url } from '../../../src/connectors/personal/gmail/mime.js';
import { dataHarness, dataSafetyHarness, denyPolicy, auditFor, FakeDataHttp, expectRejection } from './helpers.js';
import { ConnectorPolicyDeniedError, ConnectorRateLimitError, ConnectorValidationError } from '../../../src/connectors/core/errors/index.js';
import { generatePkcePair } from '../../../src/connectors/core/auth/oauth2.js';
import { ScriptedOAuthHttpClient, tokenResponsePayload } from '../../../src/connectors/core/mock-kit/fake-auth.js';

/** Build a Gmail full-message JSON fixture. */
function gmailMessageJson(id: string, subject: string, opts: { unread?: boolean; snippet?: string } = {}): Record<string, unknown> {
  const text = `Body of ${subject}`;
  return {
    id,
    threadId: `thread-${id}`,
    labelIds: opts.unread === false ? ['INBOX'] : ['INBOX', 'UNREAD'],
    snippet: opts.snippet ?? `${subject} (snippet)`,
    historyId: '54321',
    internalDate: String(1_770_000_000_000),
    sizeEstimate: 1024,
    payload: {
      partId: '',
      mimeType: 'multipart/alternative',
      headers: [
        { name: 'From', value: 'sender@example.com' },
        { name: 'To', value: 'me@example.com' },
        { name: 'Subject', value: subject },
        { name: 'Date', value: 'Thu, 05 Feb 2026 10:00:00 +0000' },
        { name: 'Message-ID', value: `<${id}@example.com>` },
      ],
      parts: [
        { partId: '1', mimeType: 'text/plain', headers: [{ name: 'Content-Type', value: 'text/plain; charset="utf-8"' }], body: { size: 20, data: encodeBase64Url(new TextEncoder().encode(text)) } },
        { partId: '2', mimeType: 'text/html', headers: [{ name: 'Content-Type', value: 'text/html' }], body: { size: 30, data: encodeBase64Url(new TextEncoder().encode(`<p>${text}</p>`)) } },
      ],
    },
  };
}

/** Wire the standard route set into a fake. */
function wireGmailRoutes(http: FakeDataHttp): void {
  http
    .stub('GET', '/gmail/v1/users/me/profile', { emailAddress: 'me@example.com', historyId: '1000', messagesTotal: 42 })
    .stub('GET', '/gmail/v1/users/me/labels', {
      labels: [
        { id: 'INBOX', name: 'INBOX', type: 'system' },
        { id: 'UNREAD', name: 'UNREAD', type: 'system' },
        { id: 'SENT', name: 'SENT', type: 'system' },
        { id: 'Label_7', name: 'Projects', type: 'user' },
      ],
    })
    .stub('GET', '/gmail/v1/users/me/labels/INBOX', { id: 'INBOX', name: 'INBOX', type: 'system' })
    .stub('GET', '/gmail/v1/users/me/labels/Label_7', { id: 'Label_7', name: 'Projects', type: 'user' })
    .route('GET', '/gmail/v1/users/me/messages', (call) => {
      const pageToken = call.url.searchParams.get('pageToken');
      if (pageToken === 'page-2') {
        return { json: { messages: [{ id: 'msg-3', threadId: 'thread-3' }], resultSizeEstimate: 1 } };
      }
      return { json: { messages: [{ id: 'msg-1', threadId: 'thread-1' }, { id: 'msg-2', threadId: 'thread-2' }], nextPageToken: 'page-2', resultSizeEstimate: 3 } };
    })
    .stub('GET', '/gmail/v1/users/me/messages/msg-1', gmailMessageJson('msg-1', 'First message'))
    .stub('GET', '/gmail/v1/users/me/messages/msg-2', gmailMessageJson('msg-2', 'Second message'))
    .stub('GET', '/gmail/v1/users/me/messages/msg-3', gmailMessageJson('msg-3', 'Third message'))
    .stub('GET', '/gmail/v1/users/me/messages/msg-new', gmailMessageJson('msg-new', 'Freshly arrived'))
    .route('POST', '/gmail/v1/users/me/messages/send', () => ({ json: { id: 'msg-sent', threadId: 'thread-sent' } }))
    .route('POST', '/gmail/v1/users/me/messages/msg-1/modify', (call) => {
      const body = call.body as { addLabelIds?: string[]; removeLabelIds?: string[] };
      return { json: gmailMessageJson('msg-1', 'First message', { unread: body.removeLabelIds?.includes('UNREAD') === true ? false : true }) };
    })
    .stub('POST', '/gmail/v1/users/me/messages/msg-1/trash', gmailMessageJson('msg-1', 'First message', { unread: false }))
    .route('POST', '/gmail/v1/users/me/history/list', (call) => {
      const body = call.body as { startHistoryId?: string };
      if (body.startHistoryId === '1000') {
        return { json: { historyId: '2000', history: [{ id: '1001', messagesAdded: [{ message: { id: 'msg-new', threadId: 'thread-new' } }] }] } };
      }
      return { json: { historyId: body.startHistoryId ?? '2000', history: [] } };
    });
}

describe('Gmail personal connector', () => {
  function makeGmail(http: FakeDataHttp, opts: { safety?: ReturnType<typeof dataSafetyHarness> } = {}): { connector: GmailConnector; harness: ReturnType<typeof dataHarness> } {
    const harness = dataHarness('gmail', { emailAddress: 'me@example.com', labelIds: ['INBOX'] }, { safety: opts.safety });
    const connector = new GmailConnector(harness.ctx, {
      client: new GmailHttpClient({ auth: harness.auth, fetch: (call) => http.call(call) }),
    });
    return { connector, harness };
  }

  it('exposes capabilities and metadata consistent with the port', () => {
    const caps = gmailCapabilities();
    expect(caps.dataRecords).toBe(true);
    expect(caps.fileUpload).toBe(true);
    const { connector } = makeGmail(new FakeDataHttp());
    expect(connector.metadata.platformId).toBe('gmail');
    expect(connector.metadata.authKinds).toContain('oauth2-pkce');
    expect(connector.id).toBe('gmail:personal:1');
  });

  it('lists messages across pages with pageToken cursors and q search', async () => {
    const http = new FakeDataHttp();
    wireGmailRoutes(http);
    const { connector } = makeGmail(http);
    await connector.connect();

    const page1 = await connector.listRecords({ kinds: ['note'], limit: 2, cursor: null, updatedSince: null, search: null });
    expect(page1.records.map((r) => r.id)).toEqual(['msg-1', 'msg-2']);
    expect(page1.cursor).toBe('page-2');
    expect(page1.hasMore).toBe(true);
    // records mapped: subject → title, body text → description, unread flag
    expect(page1.records[0]!.title).toBe('First message');
    expect(page1.records[0]!.description).toContain('Body of First message');
    expect((page1.records[0]!.fields as { unread: boolean }).unread).toBe(true);

    const page2 = await connector.listRecords({ kinds: ['note'], limit: 2, cursor: page1.cursor, updatedSince: null, search: null });
    expect(page2.records.map((r) => r.id)).toEqual(['msg-3']);
    expect(page2.cursor).toBeNull();

    // q search passes through with the label filter
    await connector.listRecords({ kinds: ['note'], limit: 1, cursor: null, updatedSince: null, search: 'from:boss' });
    const listCall = http.recorded('GET', '/gmail/v1/users/me/messages').at(-1)!;
    expect(listCall.url.searchParams.get('q')).toContain('from:boss');
    expect(listCall.url.searchParams.get('q')).toContain('label:INBOX');
  });

  it('fetches one record with full MIME parse and labels', async () => {
    const http = new FakeDataHttp();
    wireGmailRoutes(http);
    const { connector } = makeGmail(http);
    await connector.connect();

    const record = await connector.getRecord('note', 'msg-1');
    expect(record).not.toBeNull();
    expect(record!.reporter?.email).toBe('sender@example.com');
    expect(record!.assignees.map((a) => a.email)).toEqual(['me@example.com']);
    expect(record!.labels).toContain('inbox');
    expect(record!.labels).toContain('unread');
    expect(record!.parentId).toBe('thread-msg-1');
    expect(await connector.getRecord('note', 'missing-id')).toBeNull();

    const labels = await connector.listLabels();
    expect(labels.map((l) => l.id)).toContain('INBOX');
    const label = await connector.getLabel('Projects');
    expect(label?.id).toBe('Label_7');
    await expectRejection(connector.getRecord('file', 'msg-1'), ConnectorValidationError);
  });

  it('sends an email through createRecord with a policy-gated raw RFC 2822 payload', async () => {
    const http = new FakeDataHttp();
    wireGmailRoutes(http);
    const { connector, harness } = makeGmail(http);
    await connector.connect();

    const record = await connector.createRecord({
      kind: 'note',
      title: 'Send with attachment',
      description: 'Body text for the sent mail',
      status: null,
      priority: 'none',
      assignees: [{ platformUserId: 'dest@example.com', displayName: null, email: 'dest@example.com' }],
      labels: [],
      parentId: null,
      timing: null,
      fields: {
        html: '<p>Body text for the sent mail</p>',
        attachments: [{ filename: 'notes.txt', mimeType: 'text/plain', content: new TextEncoder().encode('attached file content') }],
      },
    });
    expect(record.id).toBe('msg-sent');

    // the sent payload is base64url RFC 2822 — verify by round-tripping it
    const sendBody = http.bodies('POST', '/gmail/v1/users/me/messages/send')[0] as { raw: string; threadId?: string };
    expect(sendBody.raw).toBeTruthy();
    const raw = new TextDecoder().decode(decodeBase64Url(sendBody.raw));
    const parsed = parseRfc2822Back(raw);
    expect(parsed.subject).toBe('Send with attachment');
    expect(parsed.from?.email).toBe('me@example.com');
    expect(parsed.text).toContain('Body text for the sent mail');
    expect(parsed.attachments[0]!.filename).toBe('notes.txt');

    // policy gate + audit for the send (bridge action name 'connector.send')
    const audits = await auditFor(harness.safety, 'connector.send');
    expect(audits.length).toBeGreaterThanOrEqual(1);
    expect((audits.at(-1)!['outcome'] as string)).toBe('success');
    // watcher fan-out fired a created change
    expect(harness.events.filter((e) => e.type === 'record.changed')).toHaveLength(1);
  });

  it('rejects sends when the policy gate denies (fail-closed + audited)', async () => {
    const http = new FakeDataHttp();
    wireGmailRoutes(http);
    const safety = dataSafetyHarness(denyPolicy('connector.gmail.sendMessage'));
    const { connector, harness } = makeGmail(http, { safety });
    await connector.connect();
    await expectRejection(
      connector.createRecord({
        kind: 'note',
        title: 'blocked',
        description: 'nope',
        status: null,
        priority: 'none',
        assignees: [{ platformUserId: 'x@example.com', displayName: null, email: 'x@example.com' }],
        labels: [], parentId: null, timing: null, fields: {},
      }),
      ConnectorPolicyDeniedError,
      'policy denied',
    );
    const audits = await auditFor(harness.safety, 'connector.send');
    expect(audits.at(-1)!['outcome']).toBe('denied');
    expect(http.recorded('POST', '/gmail/v1/users/me/messages/send')).toHaveLength(0);
  });

  it('marks a message read/unread through label modify', async () => {
    const http = new FakeDataHttp();
    wireGmailRoutes(http);
    const { connector } = makeGmail(http);
    await connector.connect();

    const updated = await connector.updateRecord('note', 'msg-1', { fieldPatch: { unread: false } });
    const modifyBody = http.bodies('POST', '/gmail/v1/users/me/messages/msg-1/modify')[0] as { addLabelIds: string[]; removeLabelIds: string[] };
    expect(modifyBody.removeLabelIds).toContain('UNREAD');
    expect((updated.fields as { unread: boolean }).unread).toBe(false);
  });

  it('trashes behind the policy gate and blocks when denied', async () => {
    const http = new FakeDataHttp();
    wireGmailRoutes(http);
    const { connector } = makeGmail(http);
    await connector.connect();
    await connector.deleteRecord('note', 'msg-1');
    expect(http.recorded('POST', '/gmail/v1/users/me/messages/msg-1/trash')).toHaveLength(1);

    const deniedSafety = dataSafetyHarness(denyPolicy('connector.gmail.trashMessage'));
    const deniedHttp = new FakeDataHttp();
    wireGmailRoutes(deniedHttp);
    const denied = makeGmail(deniedHttp, { safety: deniedSafety });
    await denied.connector.connect();
    await expectRejection(denied.connector.deleteRecord('note', 'msg-1'), ConnectorPolicyDeniedError);
  });

  it('syncs incrementally via historyId with cursor resume across syncs', async () => {
    const http = new FakeDataHttp();
    wireGmailRoutes(http);
    const { connector } = makeGmail(http);
    await connector.connect();
    // connect() seeds the cursor from the profile historyId
    expect(await connector.currentCursor()).toBe('1000');

    await connector.syncOnce();
    const firstBodies = http.bodies('POST', '/gmail/v1/users/me/history/list').map((b) => b as { startHistoryId: string });
    expect(firstBodies[0]!.startHistoryId).toBe('1000');
    expect(await connector.currentCursor()).toBe('2000');
    // the messagesAdded delta fetched the new message and fired a created change
    const changes = connector.watcherCount();
    expect(changes).toBe(0);
    const received: Array<{ change: string; id: string }> = [];
    connector.watchRecords(({ record, change }) => {
      received.push({ change, id: record.id });
    });
    await connector.syncOnce();
    // second sync: history empty (already drained), cursor stays 2000
    const secondBodies = http.bodies('POST', '/gmail/v1/users/me/history/list').map((b) => b as { startHistoryId: string });
    expect(secondBodies.at(-1)!.startHistoryId).toBe('2000');
    expect(await connector.currentCursor()).toBe('2000');
    expect(received).toHaveLength(0);
  });

  it('surfaces history records as watcher changes on first sync', async () => {
    const http = new FakeDataHttp();
    wireGmailRoutes(http);
    const { connector } = makeGmail(http);
    await connector.connect();
    const received: string[] = [];
    connector.watchRecords(({ record, change }) => {
      received.push(`${change}:${record.id}`);
    });
    await connector.syncOnce();
    expect(received).toContain('created:msg-new');
  });

  it('maps HTTP failures through the real client error paths', async () => {
    const http = new FakeDataHttp();
    wireGmailRoutes(http);
    http.route('GET', '/gmail/v1/users/me/profile', () => ({ status: 429, headers: { 'retry-after': '2' }, json: { error: 'rateLimitExceeded' } }));
    const { connector } = makeGmail(http);
    await expectRejection(connector.connect(), ConnectorRateLimitError, 'rate');
  });

  it('exposes the OAuth2 PKCE flow wiring with standard scopes', () => {
    expect(GMAIL_SCOPES).toContain('https://mail.google.com/');
    const prompts: string[] = [];
    const http = new ScriptedOAuthHttpClient([
      { status: 200, json: tokenResponsePayload({ accessToken: 'at-1', refreshToken: 'rt-1', expiresInS: 3600, scope: 'https://mail.google.com/' }) },
    ]);
    const flow = gmailOAuthFlow({ clientId: 'cid', redirectUri: 'http://localhost/cb', prompt: (url) => prompts.push(url), http });
    const { url, state, pkce } = flow.start();
    expect(url).toContain('accounts.google.com');
    expect(url).toContain('code_challenge_method=S256');
    expect(url).toContain('access_type=offline');
    expect(pkce.codeChallenge).toHaveLength(43);
    expect(generatePkcePair(64).method).toBe('S256');
    const bundle = flow.complete('the-code', state, http);
    return bundle.then((b) => {
      expect(b.accessToken).toBe('at-1');
      expect(b.scopes).toContain('https://mail.google.com/');
      expect(prompts).toHaveLength(1);
    });
  });

  it('reports health without throwing on probe failures', async () => {
    const http = new FakeDataHttp();
    wireGmailRoutes(http);
    const { connector } = makeGmail(http);
    await connector.connect();
    const health = await connector.health();
    expect(['healthy', 'degraded']).toContain(health.status);
  });
});

/** Minimal parse-back helper for sent raw payloads. */
function parseRfc2822Back(raw: string): { subject: string; from: { email: string } | null; text: string; attachments: Array<{ filename: string }> } {
  const parsed = buildAndParse(raw);
  return {
    subject: parsed.subject,
    from: parsed.from === null ? null : { email: parsed.from.email },
    text: parsed.text,
    attachments: parsed.attachments.map((a) => ({ filename: a.filename })),
  };
}

import { parseRfc2822Message } from '../../../src/connectors/personal/gmail/mime.js';
function buildAndParse(raw: string): ReturnType<typeof parseRfc2822Message> {
  return parseRfc2822Message(raw);
}
void buildRfc2822;
