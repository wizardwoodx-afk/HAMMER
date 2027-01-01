/**
 * Resume cursors: last-seen event ids per platform (per stream), persisted
 * so connectors resume exactly where they left off after restarts. Port +
 * in-memory + JSONL-file implementations (conventions: Store interface +
 * file-backed impl).
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { ConnectorError } from '../errors/index.js';

/** One stored cursor. */
export interface ResumeCursor {
  /** Platform id (e.g. 'slack'). */
  platform: string;
  /** Stream key — 'default' for a single stream, channel ids for per-channel cursors. */
  stream: string;
  /** Platform-native opaque cursor (event id, seq, timestamp...). */
  cursor: string;
  /** Wall clock when the cursor advanced. */
  updatedAt: number;
  /** How many events consumed up to this cursor. */
  eventsConsumed: number;
}

/** Cursor persistence port. */
export interface CursorStore {
  /** Persist a cursor (upsert by platform+stream). */
  put(cursor: ResumeCursor): Promise<void>;
  /** Fetch the latest cursor for a stream (null when never seen). */
  get(platform: string, stream: string): Promise<ResumeCursor | null>;
  /** All cursors for a platform. */
  list(platform: string): Promise<ResumeCursor[]>;
  /** Clear one stream's cursor (e.g. after a platform reset). */
  clear(platform: string, stream: string): Promise<boolean>;
}

/** In-memory cursor store (tests + ephemeral mode). */
export class MemoryCursorStore implements CursorStore {
  private readonly map = new Map<string, ResumeCursor>();

  async put(cursor: ResumeCursor): Promise<void> {
    this.map.set(key(cursor.platform, cursor.stream), { ...cursor });
  }

  async get(platform: string, stream: string): Promise<ResumeCursor | null> {
    return this.map.get(key(platform, stream)) ?? null;
  }

  async list(platform: string): Promise<ResumeCursor[]> {
    return [...this.map.values()].filter((c) => c.platform === platform);
  }

  async clear(platform: string, stream: string): Promise<boolean> {
    return this.map.delete(key(platform, stream));
  }
}

function key(platform: string, stream: string): string {
  return `${platform}::${stream}`;
}

/** JSONL-file cursor store (crash-tolerant replay, atomic rewrite on save). */
export class JsonlCursorStore implements CursorStore {
  private cache: Map<string, ResumeCursor> | null = null;

  constructor(private readonly path: string) {}

  /** Load (once) + upsert + persist. */
  async put(cursor: ResumeCursor): Promise<void> {
    const map = await this.ensureLoaded();
    map.set(key(cursor.platform, cursor.stream), { ...cursor });
    await this.persist(map);
  }

  async get(platform: string, stream: string): Promise<ResumeCursor | null> {
    const map = await this.ensureLoaded();
    return map.get(key(platform, stream)) ?? null;
  }

  async list(platform: string): Promise<ResumeCursor[]> {
    const map = await this.ensureLoaded();
    return [...map.values()].filter((c) => c.platform === platform);
  }

  async clear(platform: string, stream: string): Promise<boolean> {
    const map = await this.ensureLoaded();
    const existed = map.delete(key(platform, stream));
    if (existed) await this.persist(map);
    return existed;
  }

  private async ensureLoaded(): Promise<Map<string, ResumeCursor>> {
    if (this.cache !== null) return this.cache;
    const map = new Map<string, ResumeCursor>();
    try {
      const raw = await readFile(this.path, 'utf8');
      for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (trimmed.length === 0) continue;
        try {
          const rec = JSON.parse(trimmed) as ResumeCursor;
          if (typeof rec.platform === 'string' && typeof rec.stream === 'string' && typeof rec.cursor === 'string') {
            map.set(key(rec.platform, rec.stream), rec);
          }
        } catch {
          // torn tail write: stop replay at the first corrupt line
          break;
        }
      }
    } catch {
      // missing file → empty store
    }
    this.cache = map;
    return map;
  }

  private async persist(map: Map<string, ResumeCursor>): Promise<void> {
    const payload = [...map.values()].map((c) => JSON.stringify(c)).join('\n') + '\n';
    await mkdir(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    await writeFile(tmp, payload, 'utf8');
    await rename(tmp, this.path);
  }
}

/**
 * ResumeTracker — wraps a CursorStore for one platform: monotonic cursor
 * advancement (never regress) + event counting.
 */
export class ResumeTracker {
  constructor(
    private readonly platform: string,
    private readonly store: CursorStore,
    private readonly stream = 'default',
  ) {}

  /** Latest persisted cursor. */
  async current(): Promise<string | null> {
    const c = await this.store.get(this.platform, this.stream);
    return c?.cursor ?? null;
  }

  /**
   * Advance the cursor. Refuses to move backwards (returns false without
   * persisting) unless `force` is set — platforms sometimes resend older
   * events and we must not rewind replay state.
   */
  async advance(cursor: string, at: number, force = false): Promise<boolean> {
    const existing = await this.store.get(this.platform, this.stream);
    if (existing && !force && existing.cursor === cursor) {
      return false; // no-op
    }
    if (existing && !force && this.precedes(cursor, existing.cursor)) {
      return false;
    }
    await this.store.put({
      platform: this.platform,
      stream: this.stream,
      cursor,
      updatedAt: at,
      eventsConsumed: (existing?.eventsConsumed ?? 0) + 1,
    });
    return true;
  }

  /** True when `a` is ordered before `b` (numeric compare when both numeric). */
  private precedes(a: string, b: string): boolean {
    const na = Number(a);
    const nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb) && /^[0-9]+$/.test(a) && /^[0-9]+$/.test(b)) {
      return na < nb;
    }
    return false; // opaque cursors: unknown ordering, allow overwrite
  }

  /** Clear the stream cursor (platform reset / user logout). */
  async reset(): Promise<void> {
    await this.store.clear(this.platform, this.stream);
  }
}

/** Guard: throw when a cursor payload is structurally invalid. */
export function assertCursorShape(cursor: string): void {
  if (cursor.length === 0 || cursor.length > 512) {
    throw new ConnectorError(`invalid cursor shape (length ${cursor.length})`, 'CONNECTOR_VALIDATION', 'cursor');
  }
}
