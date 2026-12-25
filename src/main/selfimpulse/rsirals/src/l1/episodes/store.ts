/**
 * EpisodeStore interface + JSONL and SQLite-style file-backed implementations,
 * plus an in-memory store for tests. Per CONVENTIONS: all persistent state has
 * a Store interface and a JSONL/SQLite-file implementation; async ops accept
 * AbortSignal.
 */
import { mkdir, readFile, writeFile, rename, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { EpisodeNotFoundError, EpisodeStoreFailureError } from '../errors.js';
import { contentDigest, formatBytes, isFileNotFound, atomicTempPath } from '../utils.js';
import {
  EpisodeRecordSchema,
  type EpisodeQuery,
  type EpisodeRecord,
} from '../schemas/episode.js';

/** Persistence contract for episodes. All async ops are cancellable. */
export interface EpisodeStore {
  readonly kind: 'jsonl' | 'sqlite-file' | 'memory';
  append(episode: EpisodeRecord, signal?: AbortSignal): Promise<void>;
  get(id: string, signal?: AbortSignal): Promise<EpisodeRecord>;
  /** Returns null when not found (non-throwing variant for hot paths). */
  find(id: string, signal?: AbortSignal): Promise<EpisodeRecord | null>;
  list(query: EpisodeQuery, signal?: AbortSignal): Promise<EpisodeRecord[]>;
  /** Replace a stored record (used by lifecycle compaction). */
  update(episode: EpisodeRecord, signal?: AbortSignal): Promise<void>;
  delete(id: string, signal?: AbortSignal): Promise<boolean>;
  count(signal?: AbortSignal): Promise<number>;
}

/** Shared query filtering + sorting logic for all store implementations. */
export function applyQuery(records: EpisodeRecord[], query: EpisodeQuery): EpisodeRecord[] {
  let out = records.filter((r) => {
    if (query.taskType && r.taskType !== query.taskType) return false;
    if (query.outcome && r.outcome !== query.outcome) return false;
    if (query.tags && query.tags.length > 0) {
      const has = query.requireAllTags
        ? query.tags.every((t) => r.tags.includes(t))
        : query.tags.some((t) => r.tags.includes(t));
      if (!has) return false;
    }
    if (query.startedAfter && r.startedAt <= query.startedAfter) return false;
    if (query.startedBefore && r.startedAt >= query.startedBefore) return false;
    if (query.minReward !== undefined && (r.reward ?? -1) < query.minReward) return false;
    if (query.maxReward !== undefined && (r.reward ?? 2) > query.maxReward) return false;
    if (query.lifecycle && r.lifecycle !== query.lifecycle) return false;
    return true;
  });
  const sortBy = query.sortBy ?? 'recency';
  out = [...out].sort((a, b) => {
    switch (sortBy) {
      case 'reward': return (b.reward ?? -1) - (a.reward ?? -1);
      case 'duration': return b.durationMs - a.durationMs;
      case 'tokens': return b.totalTokensIn + b.totalTokensOut - (a.totalTokensIn + a.totalTokensOut);
      case 'recency':
      default: return b.startedAt < a.startedAt ? -1 : b.startedAt > a.startedAt ? 1 : 0;
    }
  });
  return query.limit !== undefined ? out.slice(0, query.limit) : out;
}

function validate(raw: unknown): EpisodeRecord {
  const res = EpisodeRecordSchema.safeParse(raw);
  if (!res.success) {
    throw new EpisodeStoreFailureError(
      `corrupt episode record: ${res.error.issues.map((i) => i.message).join('; ')}`,
    );
  }
  return res.data;
}

/**
 * In-memory store — the reference implementation used by tests and as the
 * write-through cache layer in front of file stores.
 */
export class MemoryEpisodeStore implements EpisodeStore {
  readonly kind = 'memory' as const;
  private readonly map = new Map<string, EpisodeRecord>();

  async append(episode: EpisodeRecord): Promise<void> {
    if (this.map.has(episode.id)) {
      throw new EpisodeStoreFailureError(`duplicate episode id '${episode.id}'`);
    }
    this.map.set(episode.id, episode);
  }

  async get(id: string): Promise<EpisodeRecord> {
    const r = this.map.get(id);
    if (!r) throw new EpisodeNotFoundError(id, 'memory');
    return r;
  }

  async find(id: string): Promise<EpisodeRecord | null> {
    return this.map.get(id) ?? null;
  }

  async list(query: EpisodeQuery): Promise<EpisodeRecord[]> {
    return applyQuery([...this.map.values()], query);
  }

  async update(episode: EpisodeRecord): Promise<void> {
    if (!this.map.has(episode.id)) throw new EpisodeNotFoundError(episode.id, 'memory');
    this.map.set(episode.id, episode);
  }

  async delete(id: string): Promise<boolean> {
    return this.map.delete(id);
  }

  async count(): Promise<number> {
    return this.map.size;
  }

  /** Test/debug helper: all records unsorted. */
  all(): EpisodeRecord[] {
    return [...this.map.values()];
  }
}

/**
 * JSONL store: one episode per line (append-only log). Reads are full-scan with
 * an in-memory index; `flushCompacted` rewrites the file after compaction.
 */
export class JsonlEpisodeStore implements EpisodeStore {
  readonly kind = 'jsonl' as const;
  private cache = new Map<string, EpisodeRecord>();
  private loaded = false;
  private loadPromise?: Promise<void>;

  constructor(private readonly filePath: string) {}

  private async ensureLoaded(signal?: AbortSignal): Promise<void> {
    if (this.loaded) return;
    if (!this.loadPromise) {
      this.loadPromise = this.load(signal).finally(() => {
        this.loadPromise = undefined;
      });
    }
    await this.loadPromise;
  }

  private async load(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    let text: string;
    try {
      text = await readFile(this.filePath, 'utf8');
    } catch (e) {
      // Only a missing file means "empty store". A permission/IO error must
      // surface: treating it as empty would let the next write erase the file.
      if (!isFileNotFound(e)) throw new EpisodeStoreFailureError(`failed reading ${this.filePath}`, e);
      this.cache = new Map();
      this.loaded = true;
      return;
    }
    const map = new Map<string, EpisodeRecord>();
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      signal?.throwIfAborted();
      const line = lines[i].trim();
      if (!line) continue;
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch (err) {
        // Do not publish a partial cache: the file stays the source of truth
        // until it is repaired, so the next write cannot drop the tail.
        throw new EpisodeStoreFailureError(`corrupt JSONL line ${i + 1} in ${this.filePath}`, err);
      }
      const rec = validate(raw);
      map.set(rec.id, rec);
    }
    this.cache = map;
    this.loaded = true;
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const payload = [...this.cache.values()].map((r) => JSON.stringify(r)).join('\n') + '\n';
    const tmp = atomicTempPath(this.filePath);
    await writeFile(tmp, payload, 'utf8');
    await rename(tmp, this.filePath);
  }

  async append(episode: EpisodeRecord, signal?: AbortSignal): Promise<void> {
    await this.ensureLoaded(signal);
    if (this.cache.has(episode.id)) {
      throw new EpisodeStoreFailureError(`duplicate episode id '${episode.id}'`);
    }
    this.cache.set(episode.id, episode);
    await this.persist();
  }

  async get(id: string, signal?: AbortSignal): Promise<EpisodeRecord> {
    await this.ensureLoaded(signal);
    const r = this.cache.get(id);
    if (!r) throw new EpisodeNotFoundError(id, 'jsonl');
    return r;
  }

  async find(id: string, signal?: AbortSignal): Promise<EpisodeRecord | null> {
    await this.ensureLoaded(signal);
    return this.cache.get(id) ?? null;
  }

  async list(query: EpisodeQuery, signal?: AbortSignal): Promise<EpisodeRecord[]> {
    await this.ensureLoaded(signal);
    return applyQuery([...this.cache.values()], query);
  }

  async update(episode: EpisodeRecord, signal?: AbortSignal): Promise<void> {
    await this.ensureLoaded(signal);
    if (!this.cache.has(episode.id)) throw new EpisodeNotFoundError(episode.id, 'jsonl');
    this.cache.set(episode.id, episode);
    await this.persist();
  }

  async delete(id: string, signal?: AbortSignal): Promise<boolean> {
    await this.ensureLoaded(signal);
    const existed = this.cache.delete(id);
    if (existed) await this.persist();
    return existed;
  }

  async count(signal?: AbortSignal): Promise<number> {
    await this.ensureLoaded(signal);
    return this.cache.size;
  }

  /** Rewrite the file with only the given ids (compaction support). */
  async rewriteKeeping(ids: Set<string>, signal?: AbortSignal): Promise<number> {
    await this.ensureLoaded(signal);
    const kept = new Map([...this.cache].filter(([id]) => ids.has(id)));
    const removed = this.cache.size - kept.size;
    this.cache = kept;
    await this.persist();
    return removed;
  }

  /** On-disk size in bytes (observability). */
  async sizeBytes(): Promise<number> {
    try {
      const s = await stat(this.filePath);
      return s.size;
    } catch {
      return 0;
    }
  }

  describe(): string {
    return `jsonl:${this.filePath}`;
  }
}

/**
 * SQLite-style file store: a single "database file" holding JSON tables
 * (episodes, indexes) with a write-ahead digest line for cheap corruption
 * detection. Semantics mimic a tiny embedded SQL store (SELECT via list,
 * UPDATE via update, DELETE via delete) without requiring the sqlite binary —
 * Electron-main compatible.
 */
export class SqliteStyleEpisodeStore implements EpisodeStore {
  readonly kind = 'sqlite-file' as const;
  private episodes = new Map<string, EpisodeRecord>();
  private meta = new Map<string, string>();
  private loaded = false;
  private loadPromise?: Promise<void>;

  constructor(private readonly filePath: string) {}

  private async ensureLoaded(signal?: AbortSignal): Promise<void> {
    if (this.loaded) return;
    if (!this.loadPromise) {
      this.loadPromise = this.load(signal).finally(() => {
        this.loadPromise = undefined;
      });
    }
    await this.loadPromise;
  }

  private async load(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    let text: string;
    try {
      text = await readFile(this.filePath, 'utf8');
    } catch (e) {
      if (!isFileNotFound(e)) throw new EpisodeStoreFailureError(`failed reading ${this.filePath}`, e);
      this.loaded = true;
      return;
    }
    // File format: header line with digest, then JSON body {episodes, meta}.
    const [headerLine, ...rest] = text.split('\n');
    const body = rest.join('\n');
    if (headerLine?.startsWith('--digest:')) {
      const expected = headerLine.slice('--digest:'.length).trim();
      const actual = contentDigest(body);
      if (expected !== actual) {
        throw new EpisodeStoreFailureError(
          `sqlite-style store '${this.filePath}' digest mismatch (corruption)`,
        );
      }
    }
    try {
      const parsed = JSON.parse(body) as {
        episodes?: Array<EpisodeRecord>;
        meta?: Array<[string, string]>;
      };
      this.episodes = new Map((parsed.episodes ?? []).map((e) => [e.id, validate(e)]));
      this.meta = new Map(parsed.meta ?? []);
    } catch (err) {
      throw new EpisodeStoreFailureError(`unparsable store file ${this.filePath}`, err);
    }
    this.loaded = true;
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const body = JSON.stringify({
      episodes: [...this.episodes.values()],
      meta: [...this.meta],
    });
    const tmp = atomicTempPath(this.filePath);
    await writeFile(tmp, `--digest:${contentDigest(body)}\n${body}`, 'utf8');
    await rename(tmp, this.filePath);
  }

  /** Set a metadata key (e.g. lastCompactionAt) — persists with next write. */
  async setMeta(key: string, value: string, signal?: AbortSignal): Promise<void> {
    await this.ensureLoaded(signal);
    this.meta.set(key, value);
    await this.persist();
  }

  async getMeta(key: string, signal?: AbortSignal): Promise<string | null> {
    await this.ensureLoaded(signal);
    return this.meta.get(key) ?? null;
  }

  async append(episode: EpisodeRecord, signal?: AbortSignal): Promise<void> {
    await this.ensureLoaded(signal);
    if (this.episodes.has(episode.id)) {
      throw new EpisodeStoreFailureError(`duplicate episode id '${episode.id}'`);
    }
    this.episodes.set(episode.id, episode);
    await this.persist();
  }

  async get(id: string, signal?: AbortSignal): Promise<EpisodeRecord> {
    await this.ensureLoaded(signal);
    const r = this.episodes.get(id);
    if (!r) throw new EpisodeNotFoundError(id, 'sqlite-file');
    return r;
  }

  async find(id: string, signal?: AbortSignal): Promise<EpisodeRecord | null> {
    await this.ensureLoaded(signal);
    return this.episodes.get(id) ?? null;
  }

  async list(query: EpisodeQuery, signal?: AbortSignal): Promise<EpisodeRecord[]> {
    await this.ensureLoaded(signal);
    return applyQuery([...this.episodes.values()], query);
  }

  async update(episode: EpisodeRecord, signal?: AbortSignal): Promise<void> {
    await this.ensureLoaded(signal);
    if (!this.episodes.has(episode.id)) throw new EpisodeNotFoundError(episode.id, 'sqlite-file');
    this.episodes.set(episode.id, episode);
    await this.persist();
  }

  async delete(id: string, signal?: AbortSignal): Promise<boolean> {
    await this.ensureLoaded(signal);
    const existed = this.episodes.delete(id);
    if (existed) await this.persist();
    return existed;
  }

  async count(signal?: AbortSignal): Promise<number> {
    await this.ensureLoaded(signal);
    return this.episodes.size;
  }

  /** Physical file size in bytes (observability). */
  async sizeBytes(): Promise<number> {
    try {
      const s = await stat(this.filePath);
      return s.size;
    } catch {
      return 0;
    }
  }

  /** Human-readable storage report (observability hooks). */
  async report(): Promise<string> {
    const size = await this.sizeBytes();
    return `${this.filePath}: ${this.episodes.size} episodes, ${formatBytes(size)}`;
  }
}

/** Factory picking a store implementation by URI-like path convention. */
export function createEpisodeStore(path: string | null): EpisodeStore {
  if (path === null) return new MemoryEpisodeStore();
  if (path.endsWith('.jsonl')) return new JsonlEpisodeStore(path);
  return new SqliteStyleEpisodeStore(path.endsWith('.db') ? path : join(path, 'episodes.db'));
}
