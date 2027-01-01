/**
 * Google Workspace connector (REQUIRED coverage — DWD): service-account
 * assertion sub claim = the delegated user, the admin-consent scope registry
 * validation (fail-closed on unregistered scopes), delegated Gmail (raw
 * MIME send with base64url), shared-drives corpora queries, the admin
 * Directory (user/group resolution), Chat app-auth messaging, and the
 * calendar record surface — with the tenant-stamped audit trail.
 */
import { describe, expect, it } from 'vitest';
import { GoogleWorkspaceConnector, chatMessageToNormalized, googleEventToRecord } from '../../../src/connectors/enterprise/google-workspace/connector.js';
import { GoogleWorkspaceAuthProvider, assertionClaims, delegationAuditRow } from '../../../src/connectors/enterprise/google-workspace/auth.js';
import { GOOGLE_SCOPE_REGISTRY, validateScopes, scopeEntry, GOOGLE_TOKEN_ENDPOINT } from '../../../src/connectors/enterprise/google-workspace/scopes.js';
import { GoogleWorkspaceConfigSchema, type GoogleEvent } from '../../../src/connectors/enterprise/google-workspace/schemas.js';
import { ConnectorValidationError } from '../../../src/connectors/core/errors/index.js';
import { FakeEnterpriseClient, FakeTokenClient, HmacTestSigner, ManualClock, connectorHarness } from './helpers.js';

const BASE_CONFIG = {
  serviceAccountEmail: 'sa@project.iam.gserviceaccount.com',
  defaultDelegatedUser: 'agent@corp.test',
  domain: 'corp.test',
  gmailScopes: ['https://www.googleapis.com/auth/gmail.send'],
  driveScopes: ['https://www.googleapis.com/auth/drive.readonly'],
  calendarScopes: ['https://www.googleapis.com/auth/calendar'],
  chatScopes: ['https://www.googleapis.com/auth/chat.bot'],
  directoryScopes: ['https://www.googleapis.com/auth/admin.directory.user.readonly'],
};

function googleFixture(opts: { http?: FakeEnterpriseClient; clock?: ManualClock } = {}) {
  const http = opts.http ?? new FakeEnterpriseClient();
  const clock = opts.clock ?? new ManualClock();
  const tokenClient = new FakeTokenClient();
  const signer = new HmacTestSigner('sa-key');
  const base = connectorHarness('google-workspace', BASE_CONFIG, { http, clock });
  const ctx = {
    ...base.ctx,
    config: { ...base.ctx.config, signer, transports: { http, clock: clock.now, tokenClient } },
  };
  const connector = new GoogleWorkspaceConnector(ctx);
  return { connector, http, clock, events: base.events, safety: base.safety, tokenClient, signer };
}

describe('Google Workspace — scope registry (admin consent)', () => {
  it('validates configured scopes against the registry', () => {
    const result = validateScopes([
      'https://www.googleapis.com/auth/gmail.send',
      'https://www.googleapis.com/auth/chat.bot',
    ]);
    expect(result.ok).toBe(true);
    expect(result.adminConsent).toEqual(['https://www.googleapis.com/auth/gmail.send']); // chat.bot = app auth, no DWD
  });

  it('fails closed on unregistered scopes (typos never reach the token endpoint)', () => {
    expect(() => validateScopes(['https://www.googleapis.com/auth/gmail.snd'])).toThrow(ConnectorValidationError);
    const lenient = validateScopes(['https://www.googleapis.com/auth/gmail.snd'], false);
    expect(lenient.ok).toBe(false);
    expect(lenient.unknown).toEqual(['https://www.googleapis.com/auth/gmail.snd']);
  });

  it('classifies directory scopes as admin-consent-required', () => {
    expect(scopeEntry('https://www.googleapis.com/auth/admin.directory.user.readonly')!.adminConsentRequired).toBe(true);
    expect(scopeEntry('https://www.googleapis.com/auth/drive.file')!.adminConsentRequired).toBe(false);
    expect(Object.keys(GOOGLE_SCOPE_REGISTRY).length).toBeGreaterThan(10);
  });
});

describe('Google Workspace — DWD auth (sub claim)', () => {
  it('builds assertions with sub = the delegated user + aud = Google token endpoint', () => {
    const signer = new HmacTestSigner('sa-key');
    const provider = new GoogleWorkspaceAuthProvider({
      serviceAccountEmail: 'sa@project.iam.gserviceaccount.com',
      signer,
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
      client: new FakeTokenClient(),
    });
    const jwt = provider.buildDelegationAssertion('alice@corp.test', ['https://www.googleapis.com/auth/gmail.send'], 1_700_000_000);
    const claims = assertionClaims(jwt);
    expect(claims.iss).toBe('sa@project.iam.gserviceaccount.com');
    expect(claims.sub).toBe('alice@corp.test');
    expect(claims.aud).toBe(GOOGLE_TOKEN_ENDPOINT);
    expect(claims.scope).toBe('https://www.googleapis.com/auth/gmail.send');
    expect(claims.exp - claims.iat).toBe(3600);
  });

  it('records delegations for the audit trail (email + scopes only)', () => {
    const row = delegationAuditRow({ tenantId: 't1', workspaceId: 'w1', dataResidency: 'eu', policyProfile: 'standard', displayName: '' }, 'bob@corp.test', ['https://www.googleapis.com/auth/calendar'], 42);
    expect(row).toEqual({ tenantId: 't1', workspaceId: 'w1', delegatedUser: 'bob@corp.test', scopes: ['https://www.googleapis.com/auth/calendar'], at: 42 });
    expect(JSON.stringify(row)).not.toContain('token');
  });
});

describe('GoogleWorkspaceConnector — lifecycle + Chat', () => {
  it('connects via the app-identity token and sends Chat messages', async () => {
    const http = new FakeEnterpriseClient();
    http.route('POST', '/v1/spaces/*/messages', () => ({
      json: {
        name: 'spaces/SPACE1/messages/MSG1',
        sender: { name: 'users/app', type: 'BOT', displayName: 'Agent' },
        text: 'deploy done',
        createTime: new Date(1_700_000_000_000).toISOString(),
        thread: null,
        deletedTime: null,
        lastUpdateTime: null,
      },
    }));
    const fx = googleFixture({ http });
    await fx.connector.connect();
    expect(fx.connector.connectionState).toBe('connected');
    const result = await fx.connector.sendMessage({
      channelId: 'SPACE1',
      text: 'deploy done',
      threadId: null,
      parentId: null,
      attachments: [],
      mentions: [],
      silent: false,
      clientTag: null,
    });
    expect(result.messageId).toBe('MSG1');
    const req = http.recorded('POST', '/v1/spaces/*/messages')[0]!;
    // Chat app-auth: NOT delegated (chat.bot scope, service-account identity)
    expect(req.auth).not.toBe('delegated');
    const body = req.body as { text: string };
    expect(body.text).toBe('deploy done');
    expect(fx.events.some((e) => e.type === 'message.sent')).toBe(true);
  });

  it('maps inbound Chat payloads and threads them through the safety bridge', async () => {
    const http = new FakeEnterpriseClient();
    const fx = googleFixture({ http });
    await fx.connector.connect();
    const message = await fx.connector.handleInboundChatMessage({
      name: 'spaces/SPACE1/messages/MSG9',
      sender: { name: 'users/human', displayName: 'Human', type: 'HUMAN' },
      text: 'hello with sk-SECRET inside',
      createTime: new Date(1_700_000_000_000).toISOString(),
      thread: { name: 'spaces/SPACE1/threads/TH1' },
      deletedTime: null,
      lastUpdateTime: null,
    });
    expect(message.text).toContain('[REDACTED]'); // PII scan redacted the secret
    expect(message.threadId).toBe('TH1');
    expect(fx.events.some((e) => e.type === 'message.received')).toBe(true);
  });

  it('rejects malformed Chat payloads (fail-closed mapping)', async () => {
    const fx = googleFixture();
    await fx.connector.connect();
    await expect(fx.connector.handleInboundChatMessage({ name: 'spaces/S/m' })).rejects.toBeInstanceOf(ConnectorValidationError);
  });
});

describe('GoogleWorkspaceConnector — delegated surfaces', () => {
  it('Gmail sends raw MIME (base64url) as the delegated user', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/gmail/v1/users/*/messages/send', { id: 'msg-1', threadId: 'th-1', labelIds: [] });
    const fx = googleFixture({ http });
    await fx.connector.connect();
    await fx.connector.gmail.sendRaw('agent@corp.test', 'From: agent@corp.test\r\nTo: dest@corp.test\r\nSubject: hi\r\n\r\nbody', 'th-1');
    const req = http.recorded('POST', '/gmail/v1/users/*/messages/send')[0]!;
    expect(req.auth).toBe('delegated');
    expect(req.delegatedUser!.platformUserId).toBe('agent@corp.test');
    const body = req.body as { raw: string; threadId: string };
    expect(body.raw).toBe(Buffer.from('From: agent@corp.test\r\nTo: dest@corp.test\r\nSubject: hi\r\n\r\nbody').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
    expect(body.threadId).toBe('th-1');
  });

  it('Drive queries shared-drive corpora with supportsAllDrives', async () => {
    const http = new FakeEnterpriseClient();
    http.route('GET', '/drive/v3/files', () => ({ json: { files: [{ id: 'f1', name: 'spec.pdf', mimeType: 'application/pdf' }] } }));
    const fx = googleFixture({ http });
    await fx.connector.connect();
    const { files, pageToken, incomplete } = await fx.connector.drive.listFiles('agent@corp.test', { corpora: 'allDrives' });
    expect(files.length).toBe(1);
    expect(files[0]!.name).toBe('spec.pdf');
    expect(pageToken).toBeNull();
    expect(incomplete).toBe(false);
    const req = http.recorded('GET', '/drive/v3/files')[0]!;
    expect(req.query['corpora']).toBe('allDrives');
    expect(req.query['supportsAllDrives']).toBe(true);
    expect(req.auth).toBe('delegated');
  });

  it('Directory resolves users by email (mention lookup)', async () => {
    const http = new FakeEnterpriseClient();
    http.route('GET', '/admin/directory/v1/users', (req) => ({
      // the directory query filters server-side: only alice matches
      json: {
        users: String(req.query?.['query'] ?? '').includes('alice@corp.test')
          ? [{ id: 'u-1', primaryEmail: 'alice@corp.test', name: { fullName: 'Alice' } }]
          : [],
        nextPageToken: null,
      },
    }));
    const fx = googleFixture({ http });
    await fx.connector.connect();
    const mention = await fx.connector.resolveMention({ username: 'alice@corp.test' });
    expect(mention).not.toBeNull();
    expect(mention!.platformUserId).toBe('alice@corp.test');
    expect(mention!.displayName).toBe('Alice');
    const missed = await fx.connector.resolveMention({ username: 'nobody@corp.test' });
    expect(missed).toBeNull();
  });
});

describe('Google Workspace — calendar records + mapping', () => {
  it('lists domain calendar events as event records', async () => {
    const http = new FakeEnterpriseClient();
    http.route('GET', '/calendar/v3/users/*/events', () => ({
      json: { items: [googleEvent()] },
    }));
    const fx = googleFixture({ http });
    await fx.connector.connect();
    const page = await fx.connector.listRecords({ kinds: ['event'], updatedSince: null, limit: 25, cursor: null, search: null });
    expect(page.records.length).toBe(1);
    expect(page.records[0]!.title).toBe('Design review');
    expect(page.records[0]!.assignees[0]!.email).toBe('bob@corp.test');
    expect(page.records[0]!.timing!.allDay).toBe(false);
    expect(page.records[0]!.fields['location']).toBe('Room 4');
  });

  it('rejects unregistered scopes at construction (config fail-closed)', () => {
    const http = new FakeEnterpriseClient();
    const base = connectorHarness('google-workspace', { ...BASE_CONFIG, gmailScopes: ['https://www.googleapis.com/auth/gmail.not-a-scope'] }, { http });
    expect(() => new GoogleWorkspaceConnector(base.ctx)).toThrow(ConnectorValidationError);
  });

  it('chatMessageToNormalized + googleEventToRecord map platform payloads', () => {
    const message = chatMessageToNormalized(
      {
        name: 'spaces/S1/messages/M1',
        text: 'hi',
        formattedText: null,
        thread: null,
        sender: { name: 'users/u1', displayName: 'U', type: 'HUMAN' },
        createTime: new Date(1_700_000_000_000).toISOString(),
        lastUpdateTime: null,
        deletedTime: null,
      },
      1_700_000_000_000,
    );
    expect(message.channelId).toBe('S1');
    expect(message.author.isBot).toBe(false);
    const record = googleEventToRecord(googleEvent() as GoogleEvent, 'corp.test', 1);
    expect(record.kind).toBe('event');
    expect(record.reporter!.email).toBe('alice@corp.test');
  });

  it('validates the config schema defaults', () => {
    const parsed = GoogleWorkspaceConfigSchema.parse({ serviceAccountEmail: 'sa@x.iam.gserviceaccount.com', defaultDelegatedUser: 'a@x.test' });
    expect(parsed.domain).toBe('example.com');
    expect(parsed.gmailScopes.length).toBeGreaterThan(0);
  });
});

function googleEvent(): Record<string, unknown> {
  return {
    id: 'evt-1',
    summary: 'Design review',
    description: 'quarterly',
    status: 'confirmed',
    start: { dateTime: '2024-03-01T10:00:00', timeZone: 'UTC', date: null },
    end: { dateTime: '2024-03-01T11:00:00', timeZone: 'UTC', date: null },
    attendees: [{ email: 'bob@corp.test', displayName: 'Bob', responseStatus: 'accepted', organizer: false, self: false }],
    organizer: { email: 'alice@corp.test', displayName: 'Alice', self: true, responseStatus: 'accepted' },
    location: 'Room 4',
    htmlLink: 'https://calendar.test/evt-1',
    created: '2024-01-01T00:00:00Z',
    updated: '2024-01-02T00:00:00Z',
    hangoutLink: null,
  };
}
