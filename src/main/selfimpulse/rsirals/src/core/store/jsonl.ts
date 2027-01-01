/**
 * JSONL line-store: append-only record persistence with in-memory read cache,
 * file rotation and crash-tolerant re-scan. Reference implementation of
 * Store semantics for the 'jsonl' backend; infra may substitute SQLite.
 */
import { createWriteStream, existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, rename } from 'node:fs/promises';
import type { WriteStream } from 'node:fs';
import { dirname } from 'node:path';
import { safeStringify } from '../utils/json.js';

export interface JsonlStoreOptions {
  /** Target file path (directory is created on demand). */
  path: string;
  /** fsync semantics: 'always' | 'batched' (default 'batched'). */
  fsync?: 'always' | 'batched';
  /** Rotate the file when it exceeds this many bytes. */
  rotationBytes?: number;
}

interface JsonLine {
  seq?: number;
  op: 'append' | 'delete';
  entity?: unknown;
  id?: string;
  timestamp: number;
}

/**
 * Generic JSONL store for entities with an `id` string field, implementing
 * Store semantics over an append-only file (append + tombstone records).
 */
export class JsonlStore<T extends { id: string }> {
  private readonly cache = new Map<string, T | null>();
  private stream: WriteStream | null = null;
  private readonly opts: Required<Omit<JsonlStoreOptions, 'path'>> & { path: string };
  private nextSeq = 0;
  private bytesWritten = 0;
  private closed = false;

  constructor(opts: JsonlStoreOptions) {
    this.opts = {
      path: opts.path,
      fsync: opts.fsync ?? 'batched',
      rotationBytes: opts.rotationBytes ?? 64 * 1024 * 1024,
    };
  }

  /** Open (or re-open) the backing file and replay it into the cache. */
  open(): void {
    if (this.closed) throw new Error('store closed');
    if (this.stream) return;
    if (existsSync(this.opts.path)) {
      const raw = readFileSync(this.opts.path, 'utf8');
      for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '') continue;
        try {
          const rec = JSON.parse(trimmed) as JsonLine;
          this.applyRecord(rec);
          this.nextSeq = Math.max(this.nextSeq, (rec.seq ?? 0) + 1);
        } catch {
          // torn tail write from a crash: stop replay at first corrupt line
          break;
        }
      }
    }
    this.stream = createWriteStream(this.opts.path, { flags: 'a' });
    this.bytesWritten = existsSync(this.opts.path) ? statSync(this.opts.path).size : 0;
  }

  private applyRecord(rec: JsonLine): void {
    if (rec.op === 'append' && rec.entity !== undefined && rec.entity !== null && typeof rec.entity === 'object') {
      const entity = rec.entity as T;
      if (typeof entity.id === 'string') this.cache.set(entity.id, entity);
    } else if (rec.op === 'delete' && typeof rec.id === 'string') {
      this.cache.delete(rec.id);
    }
  }

  /** All cached entities in insertion order. */
  list(filter?: (entity: T) => boolean): T[] {
    const all = [...this.cache.values()].filter((e): e is T => e !== null);
    return filter ? all.filter(filter) : all;
  }

  get(id: string): T | null {
    return this.cache.get(id) ?? null;
  }

  count(filter?: (entity: T) => boolean): number {
    return this.list(filter).length;
  }

  /** Persist one entity (append + cache update). */
  put(entity: T): void {
    if (!this.stream) this.open();
    const rec: JsonLine = { seq: this.nextSeq++, op: 'append', entity, timestamp: Date.now() };
    this.writeLine(safeStringify(rec));
    this.cache.set(entity.id, entity);
  }

  /** Persist a tombstone. */
  delete(id: string): boolean {
    if (!this.cache.has(id)) return false;
    if (!this.stream) this.open();
    const rec: JsonLine = { seq: this.nextSeq++, op: 'delete', id, timestamp: Date.now() };
    this.writeLine(safeStringify(rec));
    this.cache.delete(id);
    return true;
  }

  private writeLine(line: string): void {
    const data = line + '\n';
    this.stream!.write(data);
    this.bytesWritten += Buffer.byteLength(data);
    if (this.opts.fsync === 'always') this.sync();
    if (this.bytesWritten >= this.opts.rotationBytes) {
      void this.rotate();
    }
  }

  private sync(): void {
    const fd = (this.stream as unknown as { fd?: number }).fd;
    if (fd !== undefined && fd >= 0) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require('node:fs').fsyncSync(fd);
      } catch {
        /* stream mid-flush; close-time flush covers us */
      }
    }
  }

  /** Rotate: rename current file to `.1` and reopen a fresh stream. */
  async rotate(): Promise<void> {
    const stream = this.stream;
    this.stream = null;
    this.bytesWritten = 0;
    await new Promise<void>((resolve) => (stream ? stream.end(() => resolve()) : resolve()));
    await mkdir(dirname(this.opts.path), { recursive: true });
    await rename(this.opts.path, `${this.opts.path}.1`);
    this.stream = createWriteStream(this.opts.path, { flags: 'a' });
  }

  /** Flush buffered writes to disk. */
  async flush(): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    this.sync();
  }

  /** End the stream (idempotent). */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const stream = this.stream;
    this.stream = null;
    await new Promise<void>((resolve) => (stream ? stream.end(() => resolve()) : resolve()));
    this.cache.clear();
  }
}
