/**
 * ReflectionJournal — durable JSONL journal of ReflectionRecords with typed
 * queries (by episode, verdict, kind, time window) and aggregate statistics.
 * Complements the in-memory ReflectionStore: the journal is the append-only
 * audit trail, the store is the working set (conventions: Store + JSONL impl).
 */
import { mkdir, readFile, writeFile, rename, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { ReflectionRecordSchema, type ReflectionArtifact as ReflectionRecord } from '../schemas/reflection.js';
import { MemoryStoreFailureError } from '../errors.js';
import { nowIso, formatBytes, isFileNotFound } from '../utils.js';

export interface ReflectionJournalQuery {
  episodeId?: string;
  runId?: string;
  verdict?: string;
  /** ISO lower bound on createdAt (inclusive). */
  after?: string;
  /** ISO upper bound on createdAt (exclusive). */
  before?: string;
  limit?: number;
}

export interface ReflectionJournalStats {
  totalRecords: number;
  byVerdict: Record<string, number>;
  totalTokensUsed: number;
  fileBytes: number;
  firstRecordAt: string | null;
  lastRecordAt: string | null;
}

function validate(raw: unknown): ReflectionRecord {
  const res = ReflectionRecordSchema.safeParse(raw);
  if (!res.success) {
    throw new MemoryStoreFailureError(
      `corrupt reflection record: ${res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  }
  return res.data;
}

/**
 * Append-only JSONL journal. Reads are full-scan with an in-memory cache;
 * compaction keeps the file bounded when run long.
 */
export class ReflectionJournal {
  private cache: ReflectionRecord[] = [];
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
      if (!isFileNotFound(e)) throw new MemoryStoreFailureError(`failed reading ${this.filePath}`, e);
      this.cache = [];
      this.loaded = true;
      return;
    }
    const records: ReflectionRecord[] = [];
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      signal?.throwIfAborted();
      const line = lines[i].trim();
      if (!line) continue;
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch (err) {
        throw new MemoryStoreFailureError(`corrupt journal line ${i + 1} in ${this.filePath}`, err);
      }
      records.push(validate(raw));
    }
    this.cache = records;
    this.loaded = true;
  }

  private async persist(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    await mkdir(dirname(this.filePath), { recursive: true });
    const payload = this.cache.map((r) => JSON.stringify(r)).join('\n') + '\n';
    const tmp = `${this.filePath}.tmp`;
    await writeFile(tmp, payload, 'utf8');
    await rename(tmp, this.filePath);
  }

  /** Append one validated reflection record to the journal. */
  async append(record: ReflectionRecord, signal?: AbortSignal): Promise<void> {
    await this.ensureLoaded(signal);
    const validated = validate(record);
    this.cache.push(validated);
    await this.persist(signal);
  }

  /** Bulk append (one write). */
  async appendAll(records: ReflectionRecord[], signal?: AbortSignal): Promise<void> {
    await this.ensureLoaded(signal);
    for (const r of records) this.cache.push(validate(r));
    await this.persist(signal);
  }

  /** Query the journal (filters + recency sort + limit). */
  async query(query: ReflectionJournalQuery = {}, signal?: AbortSignal): Promise<ReflectionRecord[]> {
    await this.ensureLoaded(signal);
    let out = [...this.cache];
    if (query.episodeId) out = out.filter((r) => r.episodeId === query.episodeId);
    if (query.runId) out = out.filter((r) => r.runId === query.runId);
    if (query.verdict) out = out.filter((r) => r.verdict === query.verdict);
    if (query.after) out = out.filter((r) => r.createdAt >= query.after!);
    if (query.before) out = out.filter((r) => r.createdAt < query.before!);
    out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return query.limit !== undefined ? out.slice(0, query.limit) : out;
  }

  /** Aggregate statistics over the journal. */
  async stats(signal?: AbortSignal): Promise<ReflectionJournalStats> {
    await this.ensureLoaded(signal);
    const byVerdict: Record<string, number> = {};
    let tokens = 0;
    for (const r of this.cache) {
      byVerdict[r.verdict] = (byVerdict[r.verdict] ?? 0) + 1;
      tokens += r.tokensUsed;
    }
    let fileBytes = 0;
    try {
      fileBytes = (await stat(this.filePath)).size;
    } catch {
      fileBytes = 0;
    }
    return {
      totalRecords: this.cache.length,
      byVerdict,
      totalTokensUsed: tokens,
      fileBytes,
      firstRecordAt: this.cache.length > 0 ? this.cache[0].createdAt : null,
      lastRecordAt: this.cache.length > 0 ? this.cache[this.cache.length - 1].createdAt : null,
    };
  }

  /** Rewrite keeping only records within [after, before) — compaction. */
  async compact(after: string, before: string, signal?: AbortSignal): Promise<number> {
    await this.ensureLoaded(signal);
    const kept = this.cache.filter((r) => r.createdAt >= after && r.createdAt < before);
    const removed = this.cache.length - kept.length;
    this.cache = kept;
    await this.persist(signal);
    return removed;
  }

  /** Human-readable report (observability). */
  async report(signal?: AbortSignal): Promise<string> {
    const s = await this.stats(signal);
    const verdicts = Object.entries(s.byVerdict).map(([k, v]) => `${k}=${v}`).join(', ') || 'none';
    return `${this.filePath}: ${s.totalRecords} records (${formatBytes(s.fileBytes)}), verdicts ${verdicts}, ${s.totalTokensUsed} tokens`;
  }

  /** Marker row appended on rotation boundaries (audit trail). */
  static rotationMarker(runId: string): string {
    return JSON.stringify({ rotation: true, runId, at: nowIso() });
  }
}
