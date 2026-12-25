/**
 * In-memory key/value store.
 *
 * Mirrors the file-backed store's versioning, tombstone and sequence rules so
 * swapping implementations cannot change caller behavior. Used when a host
 * supplies no filesystem binding.
 */

import { err, ok, isValidKey, isValidNamespace } from "./ports.js";
import type { KeyValueStore, StorageResult, StoredRecord } from "./ports.js";

interface MutableRecord {
  key: string;
  namespace: string;
  value: unknown;
  version: number;
  writtenAt: number;
  seq: number;
  deleted: boolean;
}

export interface MemoryStoreOptions {
  /** Soft cap on live records; oldest seq entries are reclaimed past it. */
  readonly capacity?: number;
  /** Clock for writtenAt stamps; defaults to Date.now(). */
  readonly now?: () => number;
}

export class MemoryKeyValueStore implements KeyValueStore {
  private readonly tables = new Map<string, Map<string, MutableRecord>>();
  private readonly seqCounters = new Map<string, number>();
  private readonly capacity: number;
  private readonly now: () => number;
  private closed = false;

  constructor(options: MemoryStoreOptions = {}) {
    this.capacity = options.capacity ?? 250_000;
    this.now = options.now ?? (() => Date.now());
  }

  async get<T = unknown>(namespace: string, key: string): Promise<StoredRecord<T> | null> {
    this.assertOpen();
    const record = this.tables.get(namespace)?.get(key);
    if (!record || record.deleted) return null;
    return freeze(record) as StoredRecord<T>;
  }

  async put<T>(namespace: string, key: string, value: T, expectedVersion?: number): Promise<StorageResult<StoredRecord<T>>> {
    this.assertOpen();
    if (!isValidNamespace(namespace)) {
      return err({ code: "INVALID_INPUT", message: `invalid namespace ${namespace}` });
    }
    if (!isValidKey(key)) {
      return err({ code: "INVALID_INPUT", message: `invalid key ${key.slice(0, 32)}` });
    }

    let table = this.tables.get(namespace);
    if (!table) {
      table = new Map<string, MutableRecord>();
      this.tables.set(namespace, table);
    }
    const existing = table.get(key);
    if (expectedVersion !== undefined && existing && !existing.deleted && existing.version !== expectedVersion) {
      return err({
        code: "CONFLICT",
        message: `version conflict on ${namespace}/${key}: expected ${expectedVersion}, have ${existing.version}`,
      });
    }

    const record: MutableRecord = {
      key,
      namespace,
      value,
      version: (existing?.version ?? 0) + 1,
      writtenAt: this.now(),
      seq: (this.seqCounters.get(namespace) ?? 0) + 1,
      deleted: false,
    };
    this.seqCounters.set(namespace, record.seq);
    table.set(key, record);
    this.enforceCapacity();
    return ok(freeze(record) as StoredRecord<T>);
  }

  async delete(namespace: string, key: string): Promise<boolean> {
    this.assertOpen();
    const record = this.tables.get(namespace)?.get(key);
    if (!record || record.deleted) return false;
    record.deleted = true;
    record.version += 1;
    return true;
  }

  async list<T = unknown>(namespace: string): Promise<readonly StoredRecord<T>[]> {
    this.assertOpen();
    const table = this.tables.get(namespace);
    if (!table) return [];
    return [...table.values()]
      .filter((record) => !record.deleted)
      .sort((a, b) => a.seq - b.seq)
      .map((record) => freeze(record) as StoredRecord<T>);
  }

  async dropNamespace(namespace: string): Promise<number> {
    this.assertOpen();
    const table = this.tables.get(namespace);
    if (!table) return 0;
    const count = [...table.values()].filter((record) => !record.deleted).length;
    this.tables.delete(namespace);
    this.seqCounters.delete(namespace);
    return count;
  }

  async namespaceCount(): Promise<number> {
    this.assertOpen();
    return this.tables.size;
  }

  async flush(): Promise<void> {
    this.assertOpen();
  }

  async close(): Promise<void> {
    this.assertOpen();
    this.closed = true;
  }

  liveCount(): number {
    let count = 0;
    for (const table of this.tables.values()) {
      for (const record of table.values()) {
        if (!record.deleted) count += 1;
      }
    }
    return count;
  }

  diagnostics(): Readonly<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const [namespace, table] of this.tables) {
      let count = 0;
      for (const record of table.values()) {
        if (!record.deleted) count += 1;
      }
      out[namespace] = count;
    }
    return out;
  }

  clear(): void {
    this.tables.clear();
    this.seqCounters.clear();
  }

  private enforceCapacity(): void {
    const live: MutableRecord[] = [];
    for (const table of this.tables.values()) {
      for (const record of table.values()) {
        if (!record.deleted) live.push(record);
      }
    }
    if (live.length <= this.capacity) return;
    live.sort((a, b) => a.seq - b.seq);
    let excess = live.length - this.capacity;
    for (const record of live) {
      if (excess <= 0) break;
      record.deleted = true;
      excess -= 1;
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("memory store is closed");
  }
}

function freeze(record: MutableRecord): StoredRecord {
  return Object.freeze({
    key: record.key,
    namespace: record.namespace,
    value: record.value,
    version: record.version,
    writtenAt: record.writtenAt,
    seq: record.seq,
  });
}
