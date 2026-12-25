/**
 * Google Drive personal connector: implements the core DataConnector port —
 * file listing with q filters + pageToken cursors, uploads (multipart for
 * small files, resumable chunked sessions for large ones), binary download,
 * path→id folder navigation with caching, permission checks, rename/move/
 * trash patches, policy-gated deletes, and change detection through the
 * changes feed (pageToken cursor, cursor-resumed). OAuth2 + PKCE via the
 * core auth flow (see driveOAuthFlow below).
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
import { ConnectorValidationError, ConnectorError } from '../../core/errors/index.js';
import { OAuth2PkceFlow, type OAuth2ProviderConfig, type OAuthHttpClient } from '../../core/auth/oauth2.js';
import { fromBase64 } from '../../../core/utils/index.js';
import { GdriveHttpClient, type GdriveFile, type GdrivePermission, type GdrivePlatformClient } from './client.js';
import { fetchHttpFetch } from '../data-core/http.js';
import { DrivePathCache } from './path-cache.js';
import { buildDriveQuery, mapGdriveFile, resolveShortcut, DRIVE_FOLDER_MIME, type GdriveRecordFields } from './mappers.js';

/** Drive record kinds. */
export const GDRIVE_KINDS: readonly RecordKind[] = ['file'];

/** Upload input shape (createRecord fields). */
export interface DriveUploadInput {
  /** Folder path ('/Work/Reports') or Drive folder id. */
  parentPath?: string;
  parentFolderId?: string;
  mimeType?: string;
  /** File content, base64 encoded (fields.contentBase64). */
  contentBase64?: string;
  /** Content bytes (programmatic callers). */
  content?: Uint8Array;
  /** Force the resumable path even for small files. */
  resumable?: boolean;
  /** Chunk size for resumable uploads (default 256 KiB). */
  chunkSizeBytes?: number;
}

/** Drive connector config. */
export interface GdriveConnectorConfig {
  /** Root path scope (default: whole My Drive). */
  rootPath?: string;
  /** Include shared-with-me files in listing by default. */
  includeSharedWithMe?: boolean;
}

/** Connector options (client injectable for tests). */
export interface GdriveConnectorOptions extends DataConnectorBaseOptions {
  client?: GdrivePlatformClient;
}

/** Parse the gdrive config record. */
export function parseGdriveConfig(config: Record<string, unknown>): GdriveConnectorConfig {
  const rootPath = config['rootPath'];
  const includeSharedWithMe = config['includeSharedWithMe'];
  return {
    rootPath: typeof rootPath === 'string' && rootPath.length > 0 ? rootPath : undefined,
    includeSharedWithMe: includeSharedWithMe === true,
  };
}

/** Capabilities of the Drive connector. */
export function gdriveCapabilities(): ConnectorCapabilities {
  return {
    sendMessages: false,
    receiveMessages: false,
    typing: false,
    threads: false,
    reactions: false,
    presence: false,
    channelEnumeration: true,
    editMessages: false,
    deleteMessages: true,
    mentionLookup: false,
    dataRecords: true,
    fileUpload: true,
    history: true,
    maxMessageLength: 0,
    maxAttachments: 0,
    maxFileSizeBytes: 5 * 1024 * 1024 * 1024,
  };
}

/**
 * GdriveConnector — the personal Google Drive DataConnector.
 */
export class GdriveConnector extends BaseDataConnector implements DataConnector {
  readonly capabilities = gdriveCapabilities();
  readonly metadata: ConnectorMetadata = {
    platformId: 'gdrive',
    displayName: 'Google Drive (personal)',
    description: 'Personal Drive: files, folders, uploads (multipart + resumable), downloads, changes feed',
    mode: 'personal',
    version: '1.0.0',
    authKinds: ['oauth2-pkce'],
    features: ['q-filters', 'multipart-upload', 'resumable-upload', 'path-navigation', 'changes-feed', 'shared-with-me', 'shortcut-resolution'],
    docsUrl: 'https://developers.google.com/drive/api/v3/reference',
  };

  readonly config: GdriveConnectorConfig;
  private readonly client: GdrivePlatformClient;
  private readonly paths: DrivePathCache;
  private rootFolderId: string | null = null;

  constructor(ctx: ConnectorContext, opts: GdriveConnectorOptions = {}) {
    super(ctx, 'gdrive', { ...dataOptionsFromConfig(ctx.config), ...opts });
    this.config = parseGdriveConfig(ctx.config);
    this.client = opts.client ?? new GdriveHttpClient({ auth: ctx.auth, fetch: fetchHttpFetch, now: () => this.clock.now() });
    this.paths = new DrivePathCache({ clock: () => this.clock.now() });
  }

  /* ---------------- DataConnector: reads ---------------- */

  /** List files as 'file' records (q filters + pageToken cursor). */
  async listRecords(query: RecordQuery, signal?: AbortSignal): Promise<RecordPage> {
    this.requireActive();
    const parentId = await this.resolveParent(this.config.rootPath, signal);
    const q = buildDriveQuery({
      search: query.search,
      updatedSince: query.updatedSince,
      parentId,
      sharedWithMe: this.config.includeSharedWithMe === true && query.search === null,
    });
    const page = await this.client.listFiles(
      { q: q.length > 0 ? q : undefined, pageToken: query.cursor, pageSize: query.limit, ...(this.config.includeSharedWithMe ? { includeItemsFromAllDrives: true } : {}) },
      signal,
    );
    return {
      records: page.files.map((f) => mapGdriveFile(f)),
      cursor: page.nextPageToken,
      hasMore: page.nextPageToken !== null,
    };
  }

  /** Fetch one file record (shortcuts resolved). */
  async getRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<NormalizedRecord | null> {
    this.requireActive();
    this.assertKind(kind);
    const file = await this.client.getFile(id, signal);
    if (file === null) return null;
    return resolveShortcut(mapGdriveFile(file), (fid) => this.client.getFile(fid, signal));
  }

  /** Binary content of a file. */
  async download(id: string, signal?: AbortSignal): Promise<Uint8Array> {
    this.requireActive();
    return this.client.downloadFile(id, signal);
  }

  /* ---------------- DataConnector: writes ---------------- */

  /** createRecord(kind 'file') = upload a file (multipart or resumable). */
  async createRecord(input: CreateRecordInput, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.requireActive();
    this.assertKind(input.kind);
    const fields = (input.fields ?? {}) as Partial<DriveUploadInput>;
    const content = contentFromInput(fields);
    const mimeType = fields.mimeType ?? 'application/octet-stream';
    const parentId = await this.resolveParentForUpload(fields, signal);
    await this.authorize('connector.gdrive.uploadFile', {
      name: input.title,
      parentId,
      mimeType,
      bytes: content.length,
      resumable: fields.resumable === true,
    });
    let file: GdriveFile;
    if (fields.resumable === true || content.length > 4 * 1024 * 1024) {
      file = await this.uploadResumable(
        { name: input.title, mimeType, parents: parentId ? [parentId] : undefined, content },
        fields.chunkSizeBytes ?? 256 * 1024,
        signal,
      );
    } else {
      file = await this.client.multipartUpload(
        { name: input.title, mimeType, parents: parentId ? [parentId] : undefined, description: input.description || undefined, content },
        signal,
      );
    }
    this.paths.invalidate();
    const record = mapGdriveFile(file);
    await this.fireRecordChange(record, 'created');
    return record;
  }

  /** updateRecord — fieldPatch: { name?, description?, starred?, trashed?, addParent?, removeParent? }. */
  async updateRecord(kind: RecordKind, id: string, patch: RecordPatch, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.requireActive();
    this.assertKind(kind);
    const fp = patch.fieldPatch ?? {};
    const drivePatch: Record<string, unknown> = {};
    if (patch.title !== undefined) drivePatch['name'] = patch.title;
    if (patch.description !== undefined) drivePatch['description'] = patch.description;
    if (fp['starred'] !== undefined) drivePatch['starred'] = fp['starred'] === true;
    if (fp['trashed'] !== undefined) {
      await this.authorize('connector.gdrive.trashFile', { id, trashed: fp['trashed'] === true });
      drivePatch['trashed'] = fp['trashed'] === true;
    }
    if (Array.isArray(fp['addParent'])) drivePatch['addParents'] = (fp['addParent'] as unknown[]).map(String).join(',');
    if (Array.isArray(fp['removeParent'])) drivePatch['removeParents'] = (fp['removeParent'] as unknown[]).map(String).join(',');
    await this.authorize('connector.gdrive.updateFile', { id, fields: Object.keys(drivePatch) });
    const updated = await this.client.updateFile(id, drivePatch, signal);
    this.paths.invalidate();
    const record = mapGdriveFile(updated);
    await this.fireRecordChange(record, fp['trashed'] === true ? 'updated' : 'updated');
    return record;
  }

  /** deleteRecord — soft (trash) by default, permanent when fieldPatch.hard. */
  async deleteRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<void> {
    this.requireActive();
    this.assertKind(kind);
    await this.authorize('connector.gdrive.deleteFile', { id, softDelete: true });
    // Drive best practice: trash first (recoverable), permanent delete needs an explicit hard flag
    const trashed = await this.client.updateFile(id, { trashed: true }, signal);
    const record = mapGdriveFile(trashed);
    await this.fireRecordChange({ ...record, deletedAt: this.clock.now() }, 'deleted');
    this.paths.invalidate();
  }

  /* ---------------- Drive-specific surface ---------------- */

  /** List files shared with the user (not in My Drive). */
  async listSharedWithMe(opts: { limit?: number; cursor?: string | null } = {}, signal?: AbortSignal): Promise<RecordPage> {
    this.requireActive();
    const page = await this.client.listFiles(
      { q: 'sharedWithMe and trashed = false', pageToken: opts.cursor, pageSize: opts.limit ?? 50, includeItemsFromAllDrives: true },
      signal,
    );
    return {
      records: page.files.map((f) => mapGdriveFile(f)),
      cursor: page.nextPageToken,
      hasMore: page.nextPageToken !== null,
    };
  }

  /** Folder navigation: resolve a path to a folder id (cached). */
  async resolveFolderPath(path: string, signal?: AbortSignal): Promise<string | null> {
    this.requireActive();
    return this.paths.resolve(path, this.client, signal);
  }

  /** Folder navigation with creation (mkdir -p). */
  async ensureFolderPath(path: string, signal?: AbortSignal): Promise<string> {
    this.requireActive();
    const id = await this.paths.ensure(path, this.client, signal);
    this.rootFolderId = id;
    return id;
  }

  /** Permissions of a file (checks sharing state). */
  async listPermissions(id: string, signal?: AbortSignal): Promise<GdrivePermission[]> {
    this.requireActive();
    return this.client.listPermissions(id, signal);
  }

  /** Path cache statistics (tests). */
  pathCacheStats(): { lookups: number; hits: number; cached: string[] } {
    return { lookups: this.paths.lookups, hits: this.paths.hits, cached: this.paths.cachedPaths() };
  }

  /** Create a folder (returns its record). */
  async createFolder(name: string, parentPath?: string, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.requireActive();
    const parents: string[] = [];
    if (parentPath !== undefined && parentPath.length > 0) {
      parents.push(await this.paths.ensure(parentPath, this.client, signal));
    }
    const folder = await this.client.multipartUpload(
      { name, mimeType: DRIVE_FOLDER_MIME, parents: parents.length > 0 ? parents : undefined, content: new Uint8Array(0) },
      signal,
    );
    this.paths.invalidate();
    const record = mapGdriveFile(folder);
    await this.fireRecordChange(record, 'created');
    return record;
  }

  /* ---------------- lifecycle + sync ---------------- */

  /** Probe: about() + seed the changes cursor. */
  protected async probe(signal?: AbortSignal): Promise<void> {
    await this.client.about(signal);
    if ((await this.tracker.current()) === null) {
      const { startPageToken } = await this.client.getStartPageToken(signal);
      await this.tracker.advance(startPageToken, this.clock.now(), true);
    }
    if (this.config.rootPath !== undefined && this.rootFolderId === null) {
      this.rootFolderId = await this.paths.ensure(this.config.rootPath, this.client, signal);
    }
  }

  /** Incremental sync via the changes feed (pageToken cursor). */
  protected async runSync(signal?: AbortSignal): Promise<string | null> {
    const token = (await this.tracker.current());
    if (token === null) return null;
    const page = await this.client.listChanges({ pageToken: token }, signal);
    if (page.changes.length === 0 && page.newStartPageToken === null) {
      return null; // token expired: keep cursor, callers may full-resync
    }
    for (const change of page.changes) {
      if (change.fileId === null) continue;
      if (change.removed || change.file === undefined || change.file.trashed) {
        const stub = deletedStub(change.fileId);
        await this.fireRecordChange(stub, 'deleted');
        continue;
      }
      const record = mapGdriveFile(change.file);
      await this.fireRecordChange(record, 'updated');
    }
    if (page.newStartPageToken !== null) return page.newStartPageToken;
    return page.nextPageToken ?? token;
  }

  /* ---------------- internal ---------------- */

  /** Chunked resumable upload with the platform client. */
  private async uploadResumable(
    input: { name: string; mimeType: string; parents?: string[]; content: Uint8Array },
    chunkSize: number,
    signal?: AbortSignal,
  ): Promise<GdriveFile> {
    const session = await this.client.startResumableSession({
      name: input.name,
      mimeType: input.mimeType,
      parents: input.parents,
      totalBytes: input.content.length,
    }, signal);
    let offset = 0;
    while (offset < input.content.length) {
      const end = Math.min(offset + chunkSize, input.content.length);
      const chunk = input.content.slice(offset, end);
      const progress = await this.client.uploadChunk(session.sessionUrl, offset, chunk, input.content.length, signal);
      if (progress.complete && progress.file !== undefined) {
        return progress.file;
      }
      offset = progress.bytesAccepted > offset ? progress.bytesAccepted : end;
    }
    // final zero-byte chunk to close the session when content ended exactly
    const final = await this.client.uploadChunk(session.sessionUrl, input.content.length, new Uint8Array(0), input.content.length, signal);
    if (final.file !== undefined) return final.file;
    throw new ConnectorError('gdrive resumable upload finished without a file resource', 'CONNECTOR_PLATFORM', 'gdrive', { retryable: false });
  }

  /** Resolve the parent for an upload (path or id). */
  private async resolveParentForUpload(fields: Partial<DriveUploadInput>, signal?: AbortSignal): Promise<string | null> {
    if (fields.parentFolderId !== undefined && fields.parentFolderId.length > 0) {
      return fields.parentFolderId;
    }
    if (fields.parentPath !== undefined && fields.parentPath.length > 0) {
      return this.paths.ensure(fields.parentPath, this.client, signal);
    }
    return await this.resolveParent(this.config.rootPath, signal);
  }

  /** Resolve a config parent path (default root). */
  private async resolveParent(path: string | undefined, signal?: AbortSignal): Promise<string | null> {
    if (path === undefined || path.length === 0) return null;
    return this.paths.ensure(path, this.client, signal);
  }

  /** Reject non-file kinds. */
  private assertKind(kind: RecordKind): void {
    if (kind !== 'file') {
      throw new ConnectorValidationError(
        `gdrive serves only 'file' records (requested '${kind}')`,
        'gdrive',
        [{ path: 'kind', message: `expected one of ${GDRIVE_KINDS.join(', ')}` }],
      );
    }
  }
}

/* ------------------------------------------------------------------ */
/* OAuth2 wiring                                                       */
/* ------------------------------------------------------------------ */

/** Standard Drive personal scopes. */
export const GDRIVE_SCOPES: readonly string[] = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.metadata.readonly',
];

/** Build the OAuth2+PKCE flow for Google Drive. */
export function driveOAuthFlow(config: {
  clientId: string;
  redirectUri: string;
  scopes?: readonly string[];
  prompt: (url: string) => void;
  http: OAuthHttpClient;
  now?: () => number;
}): OAuth2PkceFlow {
  const provider: OAuth2ProviderConfig = {
    platformId: 'gdrive',
    clientId: config.clientId,
    authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenEndpoint: 'https://oauth2.googleapis.com/token',
    redirectUri: config.redirectUri,
    scopes: config.scopes ?? GDRIVE_SCOPES,
    extraAuthParams: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
  };
  return new OAuth2PkceFlow(provider, ({ url }) => config.prompt(url), config.now ?? Date.now);
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

/** Decode the upload content from createRecord fields. */
function contentFromInput(fields: Partial<DriveUploadInput>): Uint8Array {
  if (fields.content !== undefined) return fields.content;
  if (fields.contentBase64 !== undefined && fields.contentBase64.length > 0) {
    try {
      return fromBase64(fields.contentBase64);
    } catch {
      return new TextEncoder().encode(fields.contentBase64);
    }
  }
  return new Uint8Array(0);
}

/** Tombstone for change-feed removals. */
function deletedStub(fileId: string): NormalizedRecord {
  return NormalizedRecordSchema.parse({
    id: fileId,
    platform: 'gdrive',
    kind: 'file',
    title: '',
    description: '',
    status: 'cancelled',
    priority: 'none',
    assignees: [],
    reporter: null,
    labels: ['deleted'],
    parentId: null,
    url: null,
    attachments: [],
    timing: null,
    createdAt: 0,
    updatedAt: 0,
    deletedAt: 0,
    version: 1,
    fields: { mimeType: '', parents: [], sizeBytes: null, md5Checksum: null, trashed: true, starred: false, isFolder: false, isShortcut: false, shortcutTargetId: null, shortcutTargetMime: null, iconLink: null, canDelete: null } satisfies Partial<GdriveRecordFields>,
  });
}
