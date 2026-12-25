/**
 * Google Drive personal platform client: files list/get (q filters), multipart
 * upload, resumable upload sessions (init + chunked PUT with Content-Range),
 * binary download (alt=media), permissions, the changes feed (changes.list
 * with pageToken cursors), shared-with-me listing and app-shortcut metadata —
 * behind the `GdrivePlatformClient` port so tests script a fake. The fetch
 * implementation rides data-core's authenticated RestJsonClient plus a raw
 * fetch path for media bytes.
 */
import { RestJsonClient, requireJson, fetchHttpFetch, type HttpFetch } from '../data-core/http.js';
import type { AuthProvider } from '../../core/ports.js';

/** A Drive file resource (subset the connector consumes). */
export interface GdriveFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  createdTime: string;
  modifiedTime: string;
  size: string | null;
  webViewLink: string | null;
  iconLink: string | null;
  trashed: boolean;
  starred: boolean;
  md5Checksum: string | null;
  /** Present for app shortcuts: the pointed-to file id + mime. */
  shortcutDetails?: { targetId: string; targetMimeType: string };
  /** Whether the current user can delete this file. */
  capabilities?: { canDelete?: boolean; canRename?: boolean; canEdit?: boolean };
}

/** One page of files.list. */
export interface GdriveFilePage {
  files: GdriveFile[];
  nextPageToken: string | null;
  incompleteSearch?: boolean;
}

/** One record of the changes feed. */
export interface GdriveChange {
  changeType: 'file' | 'drive';
  fileId: string | null;
  removed: boolean;
  file?: GdriveFile;
  time: string;
}

/** One page of changes.list. */
export interface GdriveChangePage {
  changes: GdriveChange[];
  newStartPageToken: string | null;
  nextPageToken: string | null;
}

/** A permission entry. */
export interface GdrivePermission {
  id: string;
  type: string;
  role: string;
  emailAddress: string | null;
  displayName: string | null;
  deleted: boolean;
}

/** Multipart upload input (metadata + content in one request). */
export interface GdriveMultipartInput {
  name: string;
  mimeType: string;
  parents?: string[];
  description?: string;
  content: Uint8Array;
}

/** Resumable upload session descriptor. */
export interface GdriveResumableSession {
  /** The session upload URL (Location header). */
  sessionUrl: string;
  /** Total bytes to upload. */
  totalBytes: number;
}

/** Progress of a chunked upload. */
export interface GdriveUploadProgress {
  bytesAccepted: number;
  totalBytes: number;
  complete: boolean;
  file?: GdriveFile;
}

/**
 * The Google Drive platform port. Uploads come in two shapes: multipart for
 * small files (one request) and resumable sessions for large ones
 * (init + chunked PUT with Content-Range, 308 Continue until done).
 */
export interface GdrivePlatformClient {
  /** GET /drive/v3/about — liveness probe. */
  about(signal?: AbortSignal): Promise<{ user: { emailAddress: string; displayName: string } }>;
  /** GET /drive/v3/files with q + pageToken. */
  listFiles(opts: { q?: string; pageToken?: string | null; pageSize?: number; fields?: string; orderBy?: string; includeItemsFromAllDrives?: boolean }, signal?: AbortSignal): Promise<GdriveFilePage>;
  /** GET /drive/v3/files/{id}. */
  getFile(id: string, signal?: AbortSignal): Promise<GdriveFile | null>;
  /** GET /drive/v3/files/{id}?alt=media — binary content. */
  downloadFile(id: string, signal?: AbortSignal): Promise<Uint8Array>;
  /** POST multipart/related upload (metadata + media, ≤ ~5MB sane). */
  multipartUpload(input: GdriveMultipartInput, signal?: AbortSignal): Promise<GdriveFile>;
  /** POST upload session init; returns the session URL for chunked PUTs. */
  startResumableSession(input: { name: string; mimeType: string; parents?: string[]; totalBytes: number }, signal?: AbortSignal): Promise<GdriveResumableSession>;
  /** PUT one chunk (Content-Range bytes a-b/total); 308 → more expected. */
  uploadChunk(sessionUrl: string, offset: number, chunk: Uint8Array, totalBytes: number, signal?: AbortSignal): Promise<GdriveUploadProgress>;
  /** PATCH files/{id} metadata (rename, move, description, trashed). */
  updateFile(id: string, patch: Record<string, unknown>, signal?: AbortSignal): Promise<GdriveFile>;
  /** DELETE files/{id} (permanent; trash first for soft delete). */
  deleteFile(id: string, signal?: AbortSignal): Promise<void>;
  /** GET files/{id}/permissions. */
  listPermissions(id: string, signal?: AbortSignal): Promise<GdrivePermission[]>;
  /** GET /drive/v3/changes/startPageToken. */
  getStartPageToken(signal?: AbortSignal): Promise<{ startPageToken: string }>;
  /** GET /drive/v3/changes with pageToken. */
  listChanges(opts: { pageToken: string; pageSize?: number; includeRemoved?: boolean }, signal?: AbortSignal): Promise<GdriveChangePage>;
}

/** Client options. */
export interface GdriveClientOptions {
  auth: AuthProvider;
  fetch?: HttpFetch;
  baseUrl?: string;
  uploadUrl?: string;
  now?: () => number;
}

/** Fetch-based Google Drive client. */
export class GdriveHttpClient implements GdrivePlatformClient {
  private readonly rest: RestJsonClient;
  private readonly upload: RestJsonClient;
  private readonly fetch: HttpFetch;
  private readonly auth: AuthProvider;

  constructor(opts: GdriveClientOptions) {
    const baseUrl = opts.baseUrl ?? 'https://www.googleapis.com';
    const uploadUrl = opts.uploadUrl ?? 'https://www.googleapis.com';
    this.fetch = opts.fetch ?? fetchHttpFetch;
    this.auth = opts.auth;
    this.rest = new RestJsonClient({ platform: 'gdrive', baseUrl, auth: opts.auth, fetch: this.fetch, now: opts.now });
    this.upload = new RestJsonClient({ platform: 'gdrive', baseUrl: uploadUrl, auth: opts.auth, fetch: this.fetch, now: opts.now });
  }

  /** Rate-limit model. */
  get limits(): RestJsonClient['limits'] {
    return this.rest.limits;
  }

  async about(signal?: AbortSignal): Promise<{ user: { emailAddress: string; displayName: string } }> {
    const res = await this.rest.req({ path: '/drive/v3/about', query: { fields: 'user' }, signal }, signal);
    const json = requireJson(res, 'gdrive', 'about');
    const user = (json['user'] ?? {}) as Record<string, unknown>;
    return { user: { emailAddress: String(user['emailAddress'] ?? ''), displayName: String(user['displayName'] ?? '') } };
  }

  async listFiles(opts: { q?: string; pageToken?: string | null; pageSize?: number; fields?: string; orderBy?: string; includeItemsFromAllDrives?: boolean }, signal?: AbortSignal): Promise<GdriveFilePage> {
    const res = await this.rest.req({
      path: '/drive/v3/files',
      query: {
        q: opts.q,
        pageToken: opts.pageToken ?? undefined,
        pageSize: opts.pageSize ?? 50,
        orderBy: opts.orderBy,
        fields: opts.fields ?? 'files(id,name,mimeType,parents,createdTime,modifiedTime,size,webViewLink,trashed,starred,md5Checksum,shortcutDetails,capabilities),nextPageToken',
        includeItemsFromAllDrives: opts.includeItemsFromAllDrives ?? undefined,
        supportsAllDrives: true,
      },
      signal,
    }, signal);
    const json = requireJson(res, 'gdrive', 'listFiles');
    const files = Array.isArray(json['files']) ? (json['files'] as Array<Record<string, unknown>>) : [];
    return {
      files: files.map(parseGdriveFile),
      nextPageToken: typeof json['nextPageToken'] === 'string' ? (json['nextPageToken'] as string) : null,
      incompleteSearch: json['incompleteSearch'] === true,
    };
  }

  async getFile(id: string, signal?: AbortSignal): Promise<GdriveFile | null> {
    const res = await this.rest.req({ path: `/drive/v3/files/${encodeURIComponent(id)}`, query: { supportsAllDrives: true }, signal, allowStatuses: [404] }, signal);
    if (res.status === 404) return null;
    const json = requireJson(res, 'gdrive', 'getFile');
    return parseGdriveFile(json);
  }

  async downloadFile(id: string, signal?: AbortSignal): Promise<Uint8Array> {
    const res = await this.rest.reqRaw({
      path: `/drive/v3/files/${encodeURIComponent(id)}`,
      query: { alt: 'media' },
      headers: { accept: '*/*' },
      signal,
    }, signal);
    return res.body;
  }

  async multipartUpload(input: GdriveMultipartInput, signal?: AbortSignal): Promise<GdriveFile> {
    const boundary = `rsirals-drive-${Math.random().toString(36).slice(2, 12)}`;
    const metadata: Record<string, unknown> = { name: input.name, mimeType: input.mimeType };
    if (input.parents !== undefined) metadata['parents'] = input.parents;
    if (input.description !== undefined) metadata['description'] = input.description;
    const encoder = new TextEncoder();
    const head = [
      `--${boundary}`,
      'Content-Type: application/json; charset="utf-8"',
      '',
      JSON.stringify(metadata),
      `--${boundary}`,
      `Content-Type: ${input.mimeType}`,
      '',
    ].join('\r\n');
    const tail = `\r\n--${boundary}--`;
    const body = concatBytes(encoder.encode(head), input.content, encoder.encode(tail));
    const res = await this.upload.req(
      {
        method: 'POST',
        path: '/upload/drive/v3/files',
        query: { uploadType: 'multipart', supportsAllDrives: true },
        rawBody: body,
        headers: { 'content-type': `multipart/related; boundary="${boundary}"` },
        signal,
      },
      signal,
    );
    const json = requireJson(res, 'gdrive', 'multipartUpload');
    return parseGdriveFile(json);
  }

  async startResumableSession(input: { name: string; mimeType: string; parents?: string[]; totalBytes: number }, signal?: AbortSignal): Promise<GdriveResumableSession> {
    const metadata: Record<string, unknown> = { name: input.name, mimeType: input.mimeType };
    if (input.parents !== undefined) metadata['parents'] = input.parents;
    const res = await this.upload.req(
      {
        method: 'POST',
        path: '/upload/drive/v3/files',
        query: { uploadType: 'resumable' },
        json: metadata,
        headers: { 'x-upload-content-length': String(input.totalBytes), 'x-upload-content-type': input.mimeType },
        signal,
      },
      signal,
    );
    if (res.status !== 200) {
      throw new Error(`gdrive resumable init failed: ${res.status}`);
    }
    const sessionUrl = res.headers['location'] ?? '';
    if (sessionUrl.length === 0) {
      throw new Error('gdrive resumable init returned no Location header');
    }
    return { sessionUrl, totalBytes: input.totalBytes };
  }

  async uploadChunk(sessionUrl: string, offset: number, chunk: Uint8Array, totalBytes: number, signal?: AbortSignal): Promise<GdriveUploadProgress> {
    const end = offset + chunk.length - 1;
    const bundle = await this.auth.acquire(signal);
    const res = await this.fetch({
      method: 'PUT',
      url: sessionUrl,
      headers: {
        authorization: `${bundle.tokenType} ${bundle.accessToken}`,
        'content-length': String(chunk.length),
        'content-range': `bytes ${offset}-${end}/${totalBytes}`,
      },
      body: chunk,
      signal,
    });
    if (res.status === 308) {
      const range = res.headers['range'] ?? '';
      const accepted = /bytes=0-(\d+)/.exec(range);
      return {
        bytesAccepted: accepted ? Number(accepted[1]) + 1 : offset + chunk.length,
        totalBytes,
        complete: false,
      };
    }
    if (res.status >= 200 && res.status < 300) {
      const text = new TextDecoder().decode(res.body);
      let file: GdriveFile | undefined;
      try {
        file = parseGdriveFile(JSON.parse(text) as Record<string, unknown>);
      } catch {
        file = undefined;
      }
      return { bytesAccepted: totalBytes, totalBytes, complete: true, file };
    }
    throw new Error(`gdrive chunk upload failed: ${res.status}`);
  }

  async updateFile(id: string, patch: Record<string, unknown>, signal?: AbortSignal): Promise<GdriveFile> {
    const res = await this.rest.req({
      method: 'PATCH',
      path: `/drive/v3/files/${encodeURIComponent(id)}`,
      query: { supportsAllDrives: true },
      json: patch,
      signal,
    }, signal);
    const json = requireJson(res, 'gdrive', 'updateFile');
    return parseGdriveFile(json);
  }

  async deleteFile(id: string, signal?: AbortSignal): Promise<void> {
    await this.rest.req({
      method: 'DELETE',
      path: `/drive/v3/files/${encodeURIComponent(id)}`,
      query: { supportsAllDrives: true },
      signal,
    }, signal);
  }

  async listPermissions(id: string, signal?: AbortSignal): Promise<GdrivePermission[]> {
    const res = await this.rest.req({
      path: `/drive/v3/files/${encodeURIComponent(id)}/permissions`,
      query: { supportsAllDrives: true },
      signal,
    }, signal);
    const json = requireJson(res, 'gdrive', 'listPermissions');
    const perms = Array.isArray(json['permissions']) ? (json['permissions'] as Array<Record<string, unknown>>) : [];
    return perms.map((p) => ({
      id: String(p['id'] ?? ''),
      type: String(p['type'] ?? ''),
      role: String(p['role'] ?? ''),
      emailAddress: typeof p['emailAddress'] === 'string' ? (p['emailAddress'] as string) : null,
      displayName: typeof p['displayName'] === 'string' ? (p['displayName'] as string) : null,
      deleted: p['deleted'] === true,
    }));
  }

  async getStartPageToken(signal?: AbortSignal): Promise<{ startPageToken: string }> {
    const res = await this.rest.req({ path: '/drive/v3/changes/startPageToken', signal }, signal);
    const json = requireJson(res, 'gdrive', 'getStartPageToken');
    return { startPageToken: String(json['startPageToken'] ?? '1') };
  }

  async listChanges(opts: { pageToken: string; pageSize?: number; includeRemoved?: boolean }, signal?: AbortSignal): Promise<GdriveChangePage> {
    const res = await this.rest.req({
      path: '/drive/v3/changes',
      query: {
        pageToken: opts.pageToken,
        pageSize: opts.pageSize ?? 100,
        includeRemoved: opts.includeRemoved ?? true,
        supportsAllDrives: true,
        fields: 'changes(changeType,fileId,removed,file,time),newStartPageToken,nextPageToken',
      },
      signal,
      allowStatuses: [404],
    }, signal);
    if (res.status === 404) {
      // page token expired: caller must resync from the current start token
      return { changes: [], newStartPageToken: null, nextPageToken: null };
    }
    const json = requireJson(res, 'gdrive', 'listChanges');
    const changes = Array.isArray(json['changes']) ? (json['changes'] as Array<Record<string, unknown>>) : [];
    return {
      changes: changes.map((c) => {
        const file = c['file'];
        return {
          changeType: c['changeType'] === 'drive' ? 'drive' : 'file',
          fileId: typeof c['fileId'] === 'string' ? (c['fileId'] as string) : null,
          removed: c['removed'] === true,
          ...(file !== null && typeof file === 'object' ? { file: parseGdriveFile(file as Record<string, unknown>) } : {}),
          time: String(c['time'] ?? ''),
        };
      }),
      newStartPageToken: typeof json['newStartPageToken'] === 'string' ? (json['newStartPageToken'] as string) : null,
      nextPageToken: typeof json['nextPageToken'] === 'string' ? (json['nextPageToken'] as string) : null,
    };
  }
}

/** Parse a raw Drive file resource record. */
export function parseGdriveFile(raw: Record<string, unknown>): GdriveFile {
  const shortcut = raw['shortcutDetails'];
  const caps = raw['capabilities'];
  return {
    id: String(raw['id'] ?? ''),
    name: String(raw['name'] ?? ''),
    mimeType: String(raw['mimeType'] ?? ''),
    parents: Array.isArray(raw['parents']) ? (raw['parents'] as unknown[]).map(String) : [],
    createdTime: String(raw['createdTime'] ?? ''),
    modifiedTime: String(raw['modifiedTime'] ?? ''),
    size: typeof raw['size'] === 'string' ? (raw['size'] as string) : null,
    webViewLink: typeof raw['webViewLink'] === 'string' ? (raw['webViewLink'] as string) : null,
    iconLink: typeof raw['iconLink'] === 'string' ? (raw['iconLink'] as string) : null,
    trashed: raw['trashed'] === true,
    starred: raw['starred'] === true,
    md5Checksum: typeof raw['md5Checksum'] === 'string' ? (raw['md5Checksum'] as string) : null,
    ...(shortcut !== null && typeof shortcut === 'object'
      ? {
          shortcutDetails: {
            targetId: String((shortcut as Record<string, unknown>)['targetId'] ?? ''),
            targetMimeType: String((shortcut as Record<string, unknown>)['targetMimeType'] ?? ''),
          },
        }
      : {}),
    ...(caps !== null && typeof caps === 'object'
      ? {
          capabilities: {
            canDelete: (caps as Record<string, unknown>)['canDelete'] === true,
            canRename: (caps as Record<string, unknown>)['canRename'] === true,
            canEdit: (caps as Record<string, unknown>)['canEdit'] === true,
          },
        }
      : {}),
  };
}

/** Concatenate byte arrays. */
function concatBytes(...arrays: readonly Uint8Array[]): Uint8Array {
  const total = arrays.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}
