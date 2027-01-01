/**
 * Google Drive folder navigation: path → id resolution with a TTL cache and
 * segment-by-segment lookup ('/Work/2026/Reports' → drive folder ids), plus
 * folder creation when a path segment does not exist yet (mkdir -p style).
 * The `FolderLookupPort` is the seam tests script; the Drive implementation
 * walks `q: 'name = "<segment>" and "<parentId>" in parents and mimeType = folder'`.
 */
import type { GdrivePlatformClient } from './client.js';

/** One cached path resolution. */
interface CacheEntry {
  folderId: string;
  resolvedAt: number;
}

/** Options. */
export interface DrivePathCacheOptions {
  /** Cache TTL (ms, default 5 min). */
  ttlMs?: number;
  clock?: () => number;
}

/**
 * DrivePathCache — resolves folder paths to Drive folder ids, caching both
 * successful lookups and negative results (missing folder) for the TTL.
 */
export class DrivePathCache {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly negative = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly now: () => number;
  /** Lookup counter (tests). */
  lookups = 0;
  /** Cache hits (tests). */
  hits = 0;

  constructor(opts: DrivePathCacheOptions = {}) {
    this.ttlMs = opts.ttlMs ?? 300_000;
    this.now = opts.clock ?? Date.now;
  }

  /** Resolve a path ('/A/B', 'A/B', '' → root). Returns null when missing. */
  async resolve(path: string, client: GdrivePlatformClient, signal?: AbortSignal): Promise<string | null> {
    const normalized = normalizeDrivePath(path);
    if (normalized === '') return 'root';
    const cached = this.cache.get(normalized);
    if (cached !== undefined && this.now() - cached.resolvedAt < this.ttlMs) {
      this.hits++;
      return cached.folderId;
    }
    const negAt = this.negative.get(normalized);
    if (negAt !== undefined && this.now() - negAt < this.ttlMs) {
      this.hits++;
      return null;
    }
    this.lookups++;
    const segments = normalized.split('/');
    let parentId = 'root';
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i]!;
      const partialPath = segments.slice(0, i + 1).join('/');
      const cachedPartial = this.cache.get(partialPath);
      if (cachedPartial !== undefined && this.now() - cachedPartial.resolvedAt < this.ttlMs) {
        parentId = cachedPartial.folderId;
        continue;
      }
      const folder = await findChildFolder(client, parentId, segment, signal);
      if (folder === null) {
        this.negative.set(normalized, this.now());
        return null;
      }
      this.cache.set(partialPath, { folderId: folder, resolvedAt: this.now() });
      this.negative.delete(partialPath);
      parentId = folder;
    }
    return parentId;
  }

  /** Resolve + create missing folders (mkdir -p). Returns the leaf folder id. */
  async ensure(path: string, client: GdrivePlatformClient, signal?: AbortSignal): Promise<string> {
    const existing = await this.resolve(path, client, signal);
    if (existing !== null) return existing;
    const normalized = normalizeDrivePath(path);
    if (normalized === '') return 'root';
    const segments = normalized.split('/');
    let parentId = 'root';
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i]!;
      const partialPath = segments.slice(0, i + 1).join('/');
      const existingChild = await findChildFolder(client, parentId, segment, signal);
      const child =
        existingChild ??
        (await client.multipartUpload({
          name: segment,
          mimeType: 'application/vnd.google-apps.folder',
          parents: [parentId],
          content: new Uint8Array(0),
        }, signal)).id;
      this.cache.set(partialPath, { folderId: child, resolvedAt: this.now() });
      this.negative.delete(partialPath);
      parentId = child;
    }
    return parentId;
  }

  /** Invalidate one path (and everything beneath it). */
  invalidate(path = ''): void {
    const normalized = normalizeDrivePath(path);
    const prefix = normalized.length > 0 ? `${normalized}/` : '';
    for (const key of [...this.cache.keys()]) {
      if (normalized === '' || key === normalized || key.startsWith(prefix)) {
        this.cache.delete(key);
        this.negative.delete(key);
      }
    }
  }

  /** Cached paths (tests). */
  cachedPaths(): string[] {
    return [...this.cache.keys()];
  }
}

/** Normalize a Drive path: strip leading/trailing slashes, collapse repeats. */
export function normalizeDrivePath(path: string): string {
  return path
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .join('/');
}

/** Find a child folder by exact name under a parent (null when absent). */
async function findChildFolder(
  client: GdrivePlatformClient,
  parentId: string,
  name: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const escaped = name.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  const q = `name = "${escaped}" and "${parentId}" in parents and mimeType = "application/vnd.google-apps.folder" and trashed = false`;
  const page = await client.listFiles({ q, pageSize: 5 }, signal);
  return page.files[0]?.id ?? null;
}
