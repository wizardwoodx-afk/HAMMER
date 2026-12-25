/**
 * OneDrive / SharePoint files operations (enterprise msgraph): drive item
 * enumeration (default drive + site drives), small-PUT uploads, resumable
 * upload sessions for large files (createUploadSession + Content-Range chunk
 * PUTs against the session URL), downloads, and drive-item delta sync.
 */
import type { EnterpriseHttpClient } from '../client.js';
import type { GraphApiClient } from './graph-client.js';
import { ConnectorPlatformError, ConnectorValidationError } from '../../core/errors/index.js';
import { GraphDriveItemSchema, GraphUploadSessionSchema, parseGraphPayload } from './schemas.js';
import type { GraphDriveItem, GraphUploadSession } from './schemas.js';

/** Upload session progress. */
export interface UploadProgress {
  /** Fractional progress 0..1 (based on expected ranges). */
  fraction: number;
  /** Ranges still to upload (Graph's nextExpectedRanges). */
  nextRanges: string[];
}

/** Options for the files ops layer. */
export interface FilesOpsOptions {
  /** Chunk size for upload sessions (Graph max 60 MiB; default 5 MiB). */
  chunkSizeBytes?: number;
}

/** FilesOps — drive + upload session surface. */
export class FilesOps {
  private readonly http: EnterpriseHttpClient;
  private readonly graph: GraphApiClient;
  private readonly chunkSize: number;

  constructor(graph: GraphApiClient, opts: FilesOpsOptions = {}) {
    this.graph = graph;
    this.http = graph.http;
    this.chunkSize = opts.chunkSizeBytes ?? 5 * 1024 * 1024;
  }

  /* ---------------- enumeration ---------------- */

  /** List the default drive's root children (or an item's children). */
  async listDriveItems(driveId: string, itemId: string, signal?: AbortSignal): Promise<GraphDriveItem[]> {
    const raw = await this.graph.get<{ value: unknown[] }>(`/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}/children`, { signal });
    return (raw.value ?? []).map((i) => parseGraphPayload(GraphDriveItemSchema, i, 'drive item'));
  }

  /** Resolve the caller's default drive id. */
  async defaultDriveId(signal?: AbortSignal): Promise<string> {
    const raw = await this.graph.get<{ id?: string }>('/me/drive', { signal });
    if (typeof raw.id !== 'string' || raw.id.length === 0) {
      throw new ConnectorValidationError('msgraph drive response missing id', 'msgraph', [{ path: 'id', message: 'missing' }]);
    }
    return raw.id;
  }

  /** Get one drive item. */
  async getDriveItem(driveId: string, itemId: string, signal?: AbortSignal): Promise<GraphDriveItem> {
    const raw = await this.graph.get<unknown>(`/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}`, { signal });
    return parseGraphPayload(GraphDriveItemSchema, raw, 'drive item');
  }

  /** Download item content to bytes (uses the @microsoft.graph.downloadUrl). */
  async download(item: GraphDriveItem, signal?: AbortSignal): Promise<Uint8Array> {
    const url = item['@microsoft.graph.downloadUrl'];
    if (url === null) {
      throw new ConnectorPlatformError('msgraph drive item carries no downloadUrl', 'msgraph', { platformCode: 'no_download_url' });
    }
    const res = await this.http.download({ method: 'GET', path: '/$value', absoluteUrl: url, tenant: this.graph.tenant, signal, bucket: 'msgraph:download' });
    return res.bytes;
  }

  /* ---------------- simple upload (< 4 MiB) ---------------- */

  /** PUT a small file directly (≤ 4 MiB Graph guidance). */
  async uploadSmall(driveId: string, parentItemId: string, filename: string, bytes: Uint8Array, opts: { mimeType?: string } = {}, signal?: AbortSignal): Promise<GraphDriveItem> {
    const raw = await this.http.request<unknown>({
      method: 'PUT',
      path: `/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(parentItemId)}:/${encodeURIComponent(filename)}:/content`,
      rawBody: Buffer.from(bytes).toString('base64'),
      contentType: opts.mimeType ?? 'application/octet-stream',
      tenant: this.graph.tenant,
      bucket: 'msgraph:upload',
      signal,
    });
    return parseGraphPayload(GraphDriveItemSchema, raw.json, 'drive item');
  }

  /* ---------------- upload sessions (large files) ---------------- */

  /** Create a resumable upload session for a file path. */
  async createUploadSession(driveId: string, path: string, totalBytes: number, signal?: AbortSignal): Promise<GraphUploadSession> {
    const raw = await this.graph.post<unknown>(`/drives/${encodeURIComponent(driveId)}/root:/${path.split('/').map((p) => encodeURIComponent(p)).join('/')}:/createUploadSession`, {
      item: { '@microsoft.graph.conflictBehavior': 'rename' },
      // total length is implied by Content-Range chunks; declare for clarity
      fileSize: totalBytes,
    }, { signal });
    return parseGraphPayload(GraphUploadSessionSchema, raw, 'upload session');
  }

  /**
   * Drive a resumable upload to completion: PUT each chunk with a
   * Content-Range header against the session's absolute uploadUrl; on 429/5xx
   * retry the chunk after Retry-After (session URLs live ~1h). Returns the
   * final drive item once the last chunk lands.
   */
  async uploadViaSession(
    session: GraphUploadSession,
    bytes: Uint8Array,
    opts: { signal?: AbortSignal; maxRetries?: number; onProgress?: (p: UploadProgress) => void } = {},
  ): Promise<GraphDriveItem> {
    const maxRetries = opts.maxRetries ?? 4;
    let offset = 0;
    while (offset < bytes.length) {
      const end = Math.min(offset + this.chunkSize, bytes.length) - 1;
      const chunk = bytes.subarray(offset, end + 1);
      let attempt = 0;
      let advanced = false;
      while (!advanced) {
        try {
          const res = await this.http.request<unknown>({
            method: 'PUT',
            path: '/',
            absoluteUrl: session.uploadUrl,
            rawBody: Buffer.from(chunk).toString('base64'),
            contentType: 'application/octet-stream',
            headers: { 'content-range': `bytes ${offset}-${end}/${bytes.length}` },
            tenant: this.graph.tenant,
            bucket: 'msgraph:uploadSession',
            signal: opts.signal,
          });
          if (res.status >= 200 && res.status < 300) {
            const item = res.json !== null ? parseGraphPayload(GraphDriveItemSchema, res.json, 'drive item') : null;
            if (item !== null) {
              opts.onProgress?.({ fraction: 1, nextRanges: [] });
              return item;
            }
            // 202 Accepted: session continues with the next range
            advanced = true;
          }
        } catch (e) {
          if (attempt >= maxRetries || e instanceof ConnectorValidationError) throw e;
          // exponential backoff on throttled chunks (Graph throttles per session)
          await new Promise((r) => setTimeout(r, Math.min(2 ** attempt * 500, 8_000)));
          attempt++;
          continue;
        }
        if (advanced) break;
      }
      offset = end + 1;
      opts.onProgress?.({ fraction: Math.min(1, (end + 1) / bytes.length), nextRanges: [`${end + 1}-`] });
    }
    throw new ConnectorPlatformError('msgraph upload session finished without a final item', 'msgraph', {
      platformCode: 'upload_incomplete',
    });
  }

  /* ---------------- delta sync ---------------- */

  /** Delta sync over a drive's root (returns GraphDriveItem-shaped rows). */
  async deltaDrive(driveId: string, opts: { resumeDeltaLink?: string | null; maxPages?: number; signal?: AbortSignal } = {}): Promise<{ items: Array<Record<string, unknown>>; deltaLink: string | null }> {
    const result = await this.graph.delta<Record<string, unknown>>(`/drives/${encodeURIComponent(driveId)}/root/delta`, opts);
    return { items: result.items, deltaLink: result.deltaLink };
  }
}
