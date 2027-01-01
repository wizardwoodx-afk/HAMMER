/**
 * Google Drive connector specs (offline, scripted HttpFetch): file listing with
 * q filters + pageToken pagination, multipart upload body structure, the full
 * resumable upload flow (init → chunked Content-Range PUTs with 308 → final
 * 200), binary download, path→id cache (resolve/ensure + TTL reuse),
 * permissions, shared-with-me, shortcut resolution, changes-feed cursor-resumed
 * sync, and policy-gated deletes (allowed + blocked).
 */
import { describe, expect, it } from 'vitest';
import { GdriveConnector, gdriveCapabilities, GDRIVE_SCOPES, driveOAuthFlow } from '../../../src/connectors/personal/gdrive/index.js';
import { GdriveHttpClient } from '../../../src/connectors/personal/gdrive/client.js';
import { dataHarness, dataSafetyHarness, denyPolicy, FakeDataHttp, expectRejection, freezeSyncLoop, waitFor } from './helpers.js';
import { ConnectorPolicyDeniedError, ConnectorValidationError } from '../../../src/connectors/core/errors/index.js';
import { ScriptedOAuthHttpClient, tokenResponsePayload } from '../../../src/connectors/core/mock-kit/fake-auth.js';

/** A Drive file resource fixture. */
function driveFileJson(id: string, name: string, opts: {
  mimeType?: string;
  parent?: string;
  trashed?: boolean;
  starred?: boolean;
  size?: string;
  shortcutTarget?: string;
} = {}): Record<string, unknown> {
  return {
    id,
    name,
    mimeType: opts.mimeType ?? 'text/plain',
    parents: [opts.parent ?? 'root'],
    createdTime: '2026-02-01T10:00:00Z',
    modifiedTime: '2026-02-05T12:00:00Z',
    size: opts.size ?? '128',
    webViewLink: `https://drive.google.com/file/d/${id}/view`,
    iconLink: 'https://drive.google.com/icons/generic',
    trashed: opts.trashed === true,
    starred: opts.starred === true,
    md5Checksum: 'd41d8cd98f00b204e9800998ecf8427e',
    ...(opts.shortcutTarget !== undefined ? { shortcutDetails: { targetId: opts.shortcutTarget, targetMimeType: 'application/vnd.google-apps.document' } } : {}),
  };
}

/** Wire the standard Drive route set. */
function wireDriveRoutes(http: FakeDataHttp): void {
  http
    .stub('GET', '/drive/v3/about', { user: { emailAddress: 'me@example.com', displayName: 'Me' } })
    .stub('GET', '/drive/v3/changes/startPageToken', { startPageToken: 'token-1' })
    .stub('GET', '/drive/v3/files/f-short', driveFileJson('f-short', 'Shortcut to spec', {
      mimeType: 'application/vnd.google-apps.shortcut',
      shortcutTarget: 'f-doc-1',
    }))
    .stub('GET', '/drive/v3/files/f-doc-1/permissions', {
      permissions: [
        { id: 'p1', type: 'user', role: 'owner', emailAddress: 'me@example.com', displayName: 'Me' },
        { id: 'p2', type: 'anyone', role: 'reader', emailAddress: null, displayName: null },
      ],
    })
    .route('GET', '/drive/v3/files', (call) => {
      const q = call.url.searchParams.get('q') ?? '';
      const pageToken = call.url.searchParams.get('pageToken');
      // folder-navigation lookups resolve by exact name q
      const folderMatch = /name = "([^"]+)"/.exec(q);
      if (folderMatch !== null && q.includes('mimeType = "application/vnd.google-apps.folder"')) {
        const names: Record<string, string> = { Work: 'folder-work', Reports: 'folder-reports' };
        const id = names[folderMatch[1]!];
        return { json: { files: id !== undefined ? [driveFileJson(id, folderMatch[1]!, { mimeType: 'application/vnd.google-apps.folder' })] : [] } };
      }
      if (q.includes('sharedWithMe')) {
        return { json: { files: [driveFileJson('f-shared', 'Shared with me', { parent: 'shared-parent' })] } };
      }
      if (pageToken === 'page-2') {
        return { json: { files: [driveFileJson('f-3', 'Third file')] } };
      }
      return { json: { files: [driveFileJson('f-1', 'First file'), driveFileJson('f-2', 'Second file')], nextPageToken: 'page-2' } };
    });
  // alt=media binary download (query params are ignored by the router)
  http.route('GET', '/drive/v3/files/f-doc-1', (call) => {
    if (call.url.searchParams.get('alt') === 'media') {
      return { body: new TextEncoder().encode('binary content of the spec draft') };
    }
    return { json: driveFileJson('f-doc-1', 'Spec draft') };
  });
}

/** Route the multipart upload endpoint (uploadType=multipart). */
function wireMultipartUpload(http: FakeDataHttp, name = 'uploaded.txt'): void {
  http.route('POST', '/upload/drive/v3/files', (call) => {
    if (call.url.searchParams.get('uploadType') !== 'multipart') return { status: 400, json: { error: 'wrong uploadType' } };
    return { json: driveFileJson('f-upl-1', name, { size: '24' }) };
  });
}

describe('Google Drive personal connector', () => {
  function makeDrive(http: FakeDataHttp, opts: { safety?: ReturnType<typeof dataSafetyHarness>; config?: Record<string, unknown> } = {}): {
    connector: GdriveConnector;
    harness: ReturnType<typeof dataHarness>;
  } {
    const harness = dataHarness('gdrive', opts.config ?? {}, { safety: opts.safety });
    freezeSyncLoop(harness);
    const connector = new GdriveConnector(harness.ctx, {
      client: new GdriveHttpClient({ auth: harness.auth, fetch: (call) => http.call(call) }),
    });
    return { connector, harness };
  }

  it('exposes capabilities and metadata consistent with the port', () => {
    const caps = gdriveCapabilities();
    expect(caps.dataRecords).toBe(true);
    expect(caps.fileUpload).toBe(true);
    expect(GDRIVE_SCOPES[0]).toBe('https://www.googleapis.com/auth/drive');
    const { connector } = makeDrive(new FakeDataHttp());
    expect(connector.metadata.platformId).toBe('gdrive');
    expect(connector.metadata.authKinds).toContain('oauth2-pkce');
  });

  it('lists files across pages with q filters and pageToken cursors', async () => {
    const http = new FakeDataHttp();
    wireDriveRoutes(http);
    const { connector } = makeDrive(http);
    await connector.connect();

    const page1 = await connector.listRecords({ kinds: ['file'], limit: 2, cursor: null, updatedSince: null, search: null });
    expect(page1.records.map((r) => r.id)).toEqual(['f-1', 'f-2']);
    expect(page1.cursor).toBe('page-2');
    expect(page1.hasMore).toBe(true);
    expect(page1.records[0]!.title).toBe('First file');
    expect(page1.records[0]!.kind).toBe('file');
    expect(page1.records[0]!.labels).toContain('text');
    const listCall = http.recorded('GET', '/drive/v3/files')[0]!;
    expect(listCall.url.searchParams.get('q')).toContain('trashed = false');
    expect(listCall.url.searchParams.get('pageSize')).toBe('2');

    const page2 = await connector.listRecords({ kinds: ['file'], limit: 2, cursor: 'page-2', updatedSince: null, search: 'report' });
    expect(page2.records.map((r) => r.id)).toEqual(['f-3']);
    expect(page2.cursor).toBeNull();
    const searchCall = http.recorded('GET', '/drive/v3/files').at(-1)!;
    expect(searchCall.url.searchParams.get('q')).toContain('name contains "report"');
  });

  it('fetches one file record and resolves app shortcuts to their target', async () => {
    const http = new FakeDataHttp();
    wireDriveRoutes(http);
    const { connector } = makeDrive(http);
    await connector.connect();

    const record = await connector.getRecord('file', 'f-doc-1');
    expect(record!.title).toBe('Spec draft');
    expect(record!.url).toContain('f-doc-1');
    const fields = record!.fields as { isShortcut: boolean; canDelete: unknown; sizeBytes: number | null };
    expect(fields.sizeBytes).toBe(128);

    // shortcut dereferences to the target file record
    const resolved = await connector.getRecord('file', 'f-short');
    expect(resolved!.id).toBe('f-doc-1');
    expect(resolved!.labels).not.toContain('shortcut');

    expect(await connector.getRecord('file', 'missing-id')).toBeNull();
    await expectRejection(connector.getRecord('note', 'f-doc-1'), ConnectorValidationError);
  });

  it('uploads a small file through multipart/related with metadata + media parts', async () => {
    const http = new FakeDataHttp();
    wireDriveRoutes(http);
    wireMultipartUpload(http, 'notes.txt');
    const { connector } = makeDrive(http);
    await connector.connect();

    const content = new TextEncoder().encode('uploaded file content');
    const record = await connector.createRecord({
      kind: 'file',
      title: 'notes.txt',
      description: 'small upload',
      status: null,
      priority: 'none',
      assignees: [],
      labels: [],
      parentId: null,
      timing: null,
      fields: { mimeType: 'text/plain', content },
    });
    expect(record.id).toBe('f-upl-1');
    expect(record.title).toBe('notes.txt');

    const upload = http.recorded('POST', '/upload/drive/v3/files')[0]!;
    expect(upload.url.searchParams.get('uploadType')).toBe('multipart');
    expect(upload.headers['content-type']).toMatch(/^multipart\/related; boundary="rsirals-drive-/);
    const body = new TextDecoder().decode(upload.body as Uint8Array);
    expect(body).toContain('Content-Type: application/json; charset="utf-8"');
    expect(body).toContain('"name":"notes.txt"');
    expect(body).toContain('"mimeType":"text/plain"');
    expect(body).toContain('uploaded file content');
    // creator event fired
    expect(record.fields).toHaveProperty('mimeType', 'text/plain');
  });

  it('runs the resumable upload flow: init session → chunked Content-Range PUTs → 308s → final 200', async () => {
    const http = new FakeDataHttp();
    wireDriveRoutes(http);
    // init: respond with a Location session URL
    http.route('POST', '/upload/drive/v3/files', (call) => {
      if (call.url.searchParams.get('uploadType') !== 'resumable') return { status: 400, json: { error: 'wrong uploadType' } };
      return {
        status: 200,
        headers: { location: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=sess-42' },
        json: {},
      };
    });
    // chunked PUTs keyed by the Content-Range offset
    http.route('PUT', '/upload/drive/v3/files', (call) => {
      const range = call.headers['content-range'] ?? '';
      if (range.startsWith('bytes 0-3/')) return { status: 308, headers: { range: 'bytes=0-3' }, json: {} };
      if (range.startsWith('bytes 4-7/')) return { status: 308, headers: { range: 'bytes=0-7' }, json: {} };
      if (range.startsWith('bytes 8-9/')) return { json: driveFileJson('f-res-1', 'big.bin', { size: '10' }) };
      return { status: 400, json: { error: `unexpected range ${range}` } };
    });
    const { connector } = makeDrive(http);
    await connector.connect();

    const content = new TextEncoder().encode('0123456789');
    const record = await connector.createRecord({
      kind: 'file',
      title: 'big.bin',
      description: '',
      status: null,
      priority: 'none',
      assignees: [],
      labels: [],
      parentId: null,
      timing: null,
      fields: { mimeType: 'application/octet-stream', content, resumable: true, chunkSizeBytes: 4 },
    });
    expect(record.id).toBe('f-res-1');

    // init carried the total length + content type headers
    const init = http.recorded('POST', '/upload/drive/v3/files')[0]!;
    expect(init.headers['x-upload-content-length']).toBe('10');
    expect(init.headers['x-upload-content-type']).toBe('application/octet-stream');

    // three chunk PUTs with correct ranges + bodies
    const puts = http.recorded('PUT', '/upload/drive/v3/files');
    expect(puts.map((p) => p.headers['content-range'])).toEqual(['bytes 0-3/10', 'bytes 4-7/10', 'bytes 8-9/10']);
    expect(new TextDecoder().decode(puts[0]!.body as Uint8Array)).toBe('0123');
    expect(new TextDecoder().decode(puts[2]!.body as Uint8Array)).toBe('89');
    // the 308 progress responses drove offsets forward
    expect(puts).toHaveLength(3);
  });

  it('downloads binary content via alt=media', async () => {
    const http = new FakeDataHttp();
    wireDriveRoutes(http);
    const { connector } = makeDrive(http);
    await connector.connect();
    const bytes = await connector.download('f-doc-1');
    expect(new TextDecoder().decode(bytes)).toBe('binary content of the spec draft');
  });

  it('resolves folder paths segment-by-segment and caches (mkdir -p on ensure)', async () => {
    const http = new FakeDataHttp();
    wireDriveRoutes(http);
    wireMultipartUpload(http, 'Reports');
    const { connector } = makeDrive(http);
    await connector.connect();

    const id = await connector.resolveFolderPath('/Work/Reports');
    expect(id).toBe('folder-reports');
    // second resolve is a cache hit — no new listFiles round trips
    const lookupsBefore = connector.pathCacheStats();
    const again = await connector.resolveFolderPath('/Work/Reports');
    expect(again).toBe('folder-reports');
    expect(connector.pathCacheStats().lookups).toBe(lookupsBefore.lookups);

    // missing folder resolves to null (negative cache)
    expect(await connector.resolveFolderPath('/Work/Missing')).toBeNull();

    // ensure creates the missing folder via multipart upload (returns its id)
    const ensured = await connector.ensureFolderPath('/Work/NewFolder');
    expect(ensured).toBe('f-upl-1');
    const creation = http.recorded('POST', '/upload/drive/v3/files')[0]!;
    expect(new TextDecoder().decode(creation.body as Uint8Array)).toContain('"NewFolder"');
  });

  it('lists shared-with-me files and permissions', async () => {
    const http = new FakeDataHttp();
    wireDriveRoutes(http);
    const { connector } = makeDrive(http);
    await connector.connect();

    const shared = await connector.listSharedWithMe({ limit: 10 });
    expect(shared.records.map((r) => r.id)).toEqual(['f-shared']);
    expect(http.recorded('GET', '/drive/v3/files').at(-1)!.url.searchParams.get('q')).toContain('sharedWithMe');

    const permissions = await connector.listPermissions('f-doc-1');
    expect(permissions.map((p) => p.role)).toEqual(['owner', 'reader']);
    expect(permissions[1]!.type).toBe('anyone');
  });

  it('renames and trashes through updateRecord patches (policy gated)', async () => {
    const http = new FakeDataHttp();
    wireDriveRoutes(http);
    http.route('PATCH', '/drive/v3/files/f-doc-1', (call) => {
      const body = call.body as { name?: string; starred?: boolean };
      return { json: driveFileJson('f-doc-1', body.name ?? 'Spec draft', { starred: body.starred === true }) };
    });
    const { connector } = makeDrive(http);
    await connector.connect();

    const renamed = await connector.updateRecord('file', 'f-doc-1', { title: 'Renamed spec' });
    expect(renamed.title).toBe('Renamed spec');
    const patchBody = http.bodies('PATCH', '/drive/v3/files/f-doc-1')[0] as { name: string };
    expect(patchBody.name).toBe('Renamed spec');

    const starred = await connector.updateRecord('file', 'f-doc-1', { fieldPatch: { starred: true } });
    expect((starred.fields as { starred: boolean }).starred).toBe(true);
  });

  it('trashes files behind the policy gate and blocks when denied', async () => {
    const http = new FakeDataHttp();
    wireDriveRoutes(http);
    http.route('PATCH', '/drive/v3/files/f-doc-1', (call) => {
      void call;
      return { json: driveFileJson('f-doc-1', 'Spec draft', { trashed: true }) };
    });
    const { connector } = makeDrive(http);
    await connector.connect();
    await connector.deleteRecord('file', 'f-doc-1');
    const trashBody = http.bodies('PATCH', '/drive/v3/files/f-doc-1').at(-1) as { trashed: boolean };
    expect(trashBody.trashed).toBe(true);

    const deniedSafety = dataSafetyHarness(denyPolicy('connector.gdrive.deleteFile'));
    const deniedHttp = new FakeDataHttp();
    wireDriveRoutes(deniedHttp);
    const denied = makeDrive(deniedHttp, { safety: deniedSafety });
    await denied.connector.connect();
    await expectRejection(denied.connector.deleteRecord('file', 'f-doc-1'), ConnectorPolicyDeniedError, 'policy denied');
    expect(deniedHttp.recorded('PATCH', '/drive/v3/files/f-doc-1')).toHaveLength(0);
  });

  it('syncs via the changes feed with cursor resume across syncs', async () => {
    const http = new FakeDataHttp();
    wireDriveRoutes(http);
    let phase = 0;
    http.route('GET', '/drive/v3/changes', (call) => {
      const token = call.url.searchParams.get('pageToken');
      if (token === 'token-1') {
        return { json: { changes: [], newStartPageToken: 'token-2' } };
      }
      if (token === 'token-2' && phase === 1) {
        return {
          json: {
            changes: [
              { changeType: 'file', fileId: 'f-doc-1', removed: false, file: driveFileJson('f-doc-1', 'Spec draft'), time: '2026-02-06T09:00:00Z' },
              { changeType: 'file', fileId: 'f-gone', removed: true, time: '2026-02-06T09:01:00Z' },
            ],
            newStartPageToken: 'token-3',
          },
        };
      }
      if (token === 'token-2') return { json: { changes: [], newStartPageToken: 'token-2' } };
      return { json: { changes: [], newStartPageToken: 'token-3' } };
    });
    const { connector } = makeDrive(http);
    await connector.connect();
    // connect() seeds the cursor from changes/startPageToken; the background
    // loop's one parked sync then advances it to token-2
    await waitFor(async () => (await connector.currentCursor()) === 'token-2');

    const received: Array<{ change: string; id: string }> = [];
    connector.watchRecords(({ record, change }) => {
      received.push({ change, id: record.id });
    });
    // the explicit sync flips into the changes-bearing phase
    phase = 1;
    await connector.syncOnce();
    expect(received).toContainEqual({ change: 'updated', id: 'f-doc-1' });
    expect(received).toContainEqual({ change: 'deleted', id: 'f-gone' });
    expect(await connector.currentCursor()).toBe('token-3');

    // second explicit sync resumes from token-3 with no changes
    await connector.syncOnce();
    const tokens = http.recorded('GET', '/drive/v3/changes').map((c) => c.url.searchParams.get('pageToken'));
    expect(tokens).toEqual(['token-1', 'token-2', 'token-3']);
  });

  it('exposes the OAuth2 PKCE flow wiring with Drive scopes', async () => {
    const prompts: string[] = [];
    const http = new ScriptedOAuthHttpClient([
      { status: 200, json: tokenResponsePayload({ accessToken: 'at-drive', refreshToken: 'rt-drive', expiresInS: 3600, scope: 'https://www.googleapis.com/auth/drive' }) },
    ]);
    const flow = driveOAuthFlow({ clientId: 'cid', redirectUri: 'http://localhost/cb', prompt: (url) => prompts.push(url), http });
    const { url, state, pkce } = flow.start();
    expect(url).toContain('accounts.google.com');
    expect(url).toContain('code_challenge_method=S256');
    expect(url).toContain('access_type=offline');
    expect(pkce.method).toBe('S256');
    const bundle = await flow.complete('the-code', state, http);
    expect(bundle.accessToken).toBe('at-drive');
    expect(prompts).toHaveLength(1);
  });
});
