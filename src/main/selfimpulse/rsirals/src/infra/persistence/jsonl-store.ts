/**
 * File-backed JSONL entity store implementing the core `Store<T>` port.
 * Append-mostly writes with snapshot compaction on rotation; supports
 * erasure-aware delete hooks (safety PII erasure, tests/safety/pii-*).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { StoreError } from '../../core/errors/index.js';
import type { Store } from '../../core/store/index.js';
import { toJsonLine } from '../../core/utils/json.js';
import { sha256Short } from '../../core/utils/crypto.js';

/** Callbacks invoked around destructive operations (erasure + audit). */
export interface JsonlStoreHooks {
  /** Called before a record is removed for erasure; return false to veto. */
  beforeDelete?(id: string, entity: unknown): Promise<boolean> | boolean;
  /** Called after any delete/erase completes. */
  afterDelete?(id: string, reason: 'user-delete' | 'erasure'): Promise<void> | void;
  /** Called after a compaction/snapshot rewrite. */
  afterCompact?(records: number): Promise<void> | void;
}

export interface JsonlStoreOptions<T extends { id: string }> {
  /** Absolute or relative path of the backing .jsonl file. */
  file: string;
  /** Rotate the live file into a snapshot when it exceeds this size. */
  rotationBytes?: number;
  /** fsync every append (durability) vs buffered stream flush. */
  fsyncPerAppend?: boolean;
  /** Erasure/audit hooks. */
  hooks?: JsonlStoreHooks;
  /** Validate every record loaded from disk. */
  validate?: (raw: unknown) => T | null;
}

/**
 * JSONL store: on open, reads the live file + rotated snapshots in order into
 * a Map (last write wins by file order). Writes append an upsert line;
 * deletes append a `{"__tombstone":"<id>"}` line so the log stays
 * append-only until compaction rewrites the live state.
 */
export class JsonlStore<T extends { id: string }> implements Store<T> {
  private readonly entities = new Map<string, T>();
  private readonly file: string;
  private readonly rotationBytes: number;
  private readonly fsyncPerAppend: boolean;
  private readonly hooks?: JsonlStoreHooks;
  private readonly validate?: (raw: unknown) => T | null;
  private handle: fs.FileHandle | null = null;
  private bytesWritten = 0;
  private opened = false;
  private opening: Promise<void> | null = null;
  private deletedCount = 0;
  /** Serializes appends (and any compaction they trigger) onto one chain. */
  private writeTail: Promise<unknown> = Promise.resolve();
  /** Disambiguates snapshot/archive names created within one millisecond. */
  private rotateSeq = 0;

  constructor(opts: JsonlStoreOptions<T>) {
    this.file = path.resolve(opts.file);
    this.rotationBytes = opts.rotationBytes ?? 64 * 1024 * 1024;
    this.fsyncPerAppend = opts.fsyncPerAppend ?? true;
    this.hooks = opts.hooks;
    this.validate = opts.validate;
  }

  /** Load existing records and open the append handle. Idempotent. */
  async open(): Promise<void> {
    if (this.opened) return;
    // Single-flight: concurrent get/put/list calls must not each replay the
    // file and open their own handle (the losers would leak file descriptors).
    if (!this.opening) {
      this.opening = this.openOnce().finally(() => {
        this.opening = null;
      });
    }
    await this.opening;
  }

  private async openOnce(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const parts = await this.snapshotParts();
    for (const part of parts) {
      try {
        const text = await fs.readFile(part, 'utf8');
        for (const line of text.split('\n')) {
          if (!line.trim()) continue;
          let parsed: unknown;
          try {
            parsed = JSON.parse(line);
          } catch {
            continue; // torn tail write from a crash: skip
          }
          if (
            parsed &&
            typeof parsed === 'object' &&
            '__tombstone' in parsed &&
            typeof (parsed as { __tombstone: unknown }).__tombstone === 'string'
          ) {
            this.entities.delete((parsed as { __tombstone: string }).__tombstone);
            continue;
          }
          const entity = this.validate ? this.validate(parsed) : (parsed as T);
          if (entity && typeof (entity as { id?: unknown }).id === 'string') {
            this.entities.set((entity as { id: string }).id, entity);
          }
        }
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw new StoreError(`failed reading ${part}`, { file: part, cause: String(e) });
        }
      }
    }
    await this.truncateTornTail();
    this.handle = await fs.open(this.file, 'a');
    const st = await this.handle.stat();
    this.bytesWritten = st.size;
    this.opened = true;
  }

  /**
   * A crash can leave a partial line at the end of the live file. Replay
   * skips it, but appending after it would merge the next record into the
   * unparseable line: the put is acknowledged and then lost on the next
   * open. Cut the tail back to the last newline before opening for append.
   */
  private async truncateTornTail(): Promise<void> {
    let size: number;
    try {
      size = (await fs.stat(this.file)).size;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw new StoreError('failed to stat store file', { file: this.file, cause: String(e) });
    }
    if (size === 0) return;
    const handle = await fs.open(this.file, 'r');
    try {
      let end = size;
      let cut = 0;
      while (end > 0) {
        const start = Math.max(0, end - 64 * 1024);
        const length = end - start;
        const buf = Buffer.alloc(length);
        await handle.read(buf, 0, length, start);
        const newline = buf.lastIndexOf(0x0a);
        if (newline !== -1) {
          cut = start + newline + 1;
          break;
        }
        end = start;
      }
      if (cut < size) await fs.truncate(this.file, cut);
    } finally {
      await handle.close();
    }
  }

  /**
   * Replay sources, in order: the NEWEST snapshot plus the live file. Older
   * snapshots are full states too, but replaying one after a newer snapshot
   * would resurrect records the newer one dropped (snapshots carry no
   * tombstones), so they are never replayed.
   */
  private async snapshotParts(): Promise<string[]> {
    const dir = path.dirname(this.file);
    const base = path.basename(this.file);
    try {
      const entries = await fs.readdir(dir);
      const snaps = entries
        .filter((n) => n.startsWith(`${base}.snap.`) && n.endsWith('.jsonl'))
        .sort();
      const newest = snaps[snaps.length - 1];
      return (newest ? [path.join(dir, newest)] : []).concat(this.file);
    } catch {
      return [this.file];
    }
  }

  private appendLine(line: string): Promise<void> {
    // Serialize writes: a rotation/compaction triggered by one append must
    // finish before the next append touches the handle (otherwise a
    // concurrent writer can land in the file being renamed away).
    const run = this.writeTail.then(
      () => this.appendLineNow(line),
      () => this.appendLineNow(line),
    );
    this.writeTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async appendLineNow(line: string): Promise<void> {
    await this.open();
    if (!this.handle) throw new StoreError('store not open', { file: this.file });
    const buf = Buffer.from(line + '\n', 'utf8');
    await this.handle.write(buf, 0, buf.length);
    if (this.fsyncPerAppend) await this.handle.sync();
    this.bytesWritten += buf.length;
    if (this.bytesWritten > this.rotationBytes) await this.compact();
  }

  async get(id: string): Promise<T | null> {
    await this.open();
    return this.entities.get(id) ?? null;
  }

  async list(filter?: (entity: T) => boolean): Promise<T[]> {
    await this.open();
    const all = [...this.entities.values()];
    return filter ? all.filter(filter) : all;
  }

  async count(filter?: (entity: T) => boolean): Promise<number> {
    return (await this.list(filter)).length;
  }

  async put(entity: T): Promise<void> {
    if (typeof entity.id !== 'string' || entity.id.length === 0) {
      throw new StoreError('entity requires a non-empty string id', { entity: typeof entity });
    }
    // Update the in-memory map BEFORE appending: rotation inside appendLine
    // snapshots the map, so the record being written must already be present.
    this.entities.set(entity.id, entity);
    await this.appendLine(toJsonLine(entity));
  }

  async delete(id: string): Promise<boolean> {
    await this.open();
    const existing = this.entities.get(id);
    if (!existing) return false;
    if (this.hooks?.beforeDelete && !(await this.hooks.beforeDelete(id, existing))) return false;
    // Drop the record BEFORE appending: an append may trigger a snapshot
    // compaction, and the snapshot must never resurrect a just-deleted record.
    this.entities.delete(id);
    try {
      await this.appendLine(toJsonLine({ __tombstone: id }));
    } catch (e) {
      this.entities.set(id, existing); // write failed: memory must match disk
      throw e;
    }
    this.deletedCount++;
    await this.hooks?.afterDelete?.(id, 'user-delete');
    return true;
  }

  /**
   * Erasure-aware purge: like delete but tagged `erasure` for hooks, and
   * tolerates missing ids (returns false instead of throwing).
   */
  async erase(id: string): Promise<boolean> {
    await this.open();
    const existing = this.entities.get(id);
    if (!existing) return false;
    if (this.hooks?.beforeDelete && !(await this.hooks.beforeDelete(id, existing))) return false;
    this.entities.delete(id);
    try {
      await this.appendLine(toJsonLine({ __tombstone: id }));
    } catch (e) {
      this.entities.set(id, existing);
      throw e;
    }
    await this.hooks?.afterDelete?.(id, 'erasure');
    return true;
  }

  /**
   * Compact: write the live in-memory state to a new snapshot file, drop
   * tombstones, restart the live file. Returns records written.
   */
  async compact(): Promise<number> {
    await this.open();
    const seq = this.rotateSeq++;
    const snapName = `${path.basename(this.file)}.snap.${Date.now().toString(36)}-${seq}-${sha256Short(
      this.file,
      4,
    )}.jsonl`;
    const snapPath = path.join(path.dirname(this.file), snapName);
    const lines = [...this.entities.values()].map((e) => toJsonLine(e));
    // Atomic snapshot: a torn snapshot must never become the replay source.
    const tmp = `${snapPath}.tmp`;
    await fs.writeFile(tmp, lines.length > 0 ? lines.join('\n') + '\n' : '', 'utf8');
    await fs.rename(tmp, snapPath);
    await this.handle?.close();
    this.handle = null;
    const archive = `${this.file}.rotated.${Date.now().toString(36)}-${seq}`;
    await fs.rename(this.file, archive).catch(() => undefined);
    await fs.unlink(archive).catch(() => undefined);
    this.handle = await fs.open(this.file, 'a');
    this.bytesWritten = 0;
    await this.hooks?.afterCompact?.(lines.length);
    // Every older snapshot is a stale FULL state: replaying it after this one
    // would resurrect records deleted since. Only the newest may survive.
    await this.pruneOldSnapshots(snapPath);
    return lines.length;
  }

  private async pruneOldSnapshots(keep: string): Promise<void> {
    const dir = path.dirname(this.file);
    const base = path.basename(this.file);
    const entries = await fs.readdir(dir).catch(() => [] as string[]);
    for (const n of entries) {
      if (!n.startsWith(`${base}.snap.`) || !n.endsWith('.jsonl')) continue;
      const full = path.join(dir, n);
      if (full === keep) continue;
      await fs.unlink(full).catch(() => undefined);
    }
  }

  async flush(): Promise<void> {
    await this.writeTail;
    if (this.handle) await this.handle.sync();
  }

  async close(): Promise<void> {
    await this.writeTail;
    if (this.handle) {
      await this.handle.sync().catch(() => undefined);
      await this.handle.close().catch(() => undefined);
      this.handle = null;
    }
    this.opened = false;
  }

  /** Diagnostic: number of deletes appended since open (tombstone count). */
  tombstones(): number {
    return this.deletedCount;
  }
}
