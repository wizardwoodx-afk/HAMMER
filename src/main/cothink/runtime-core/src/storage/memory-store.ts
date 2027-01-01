import { err, ok, type Result } from '../../../kernel/src/foundation.js';
import {
  isValidKey,
  isValidNamespace,
  type KeyValueStore,
  type StoredRecord,
  type StorageFailure,
  type StorageResult,
} from './ports.js';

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
  /** Soft cap on total live records before oldest namespaces warn. */
  readonly capacity?: number;
  /** Reference clock for writtenAt stamps; defaults to Date.now(). */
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
    return freezeRecord(record) as StoredRecord<T>;
  }

  async put<T>(namespace: string, key: string, value: T, expectedVersion?: number): Promise<StorageResult<StoredRecord<T>>> {
    this.assertOpen();
    if (!isValidNamespace(namespace)) {
      return err({ code: 'INVALID_INPUT', message: `invalid namespace "${namespace}"` });
    }
    if (!isValidKey(key)) {
      return err({ code: 'INVALID_INPUT', message: `invalid key "${key.slice(0, 32)}"` });
    }
    let table = this.tables.get(namespace);
    if (!table) {
      table = new Map<string, MutableRecord>();
      this.tables.set(namespace, table);
    }
    const existing = table.get(key);
    if (expectedVersion !== undefined && existing && !existing.deleted && existing.version !== expectedVersion) {
      return err({
        code: 'CONFLICT',
        message: `version conflict on ${namespace}/${key}: expected ${expectedVersion}, have ${existing.version}`,
      });
    }
    const nextVersion = (existing?.version ?? 0) + 1;
    const nextSeq = (this.seqCounters.get(namespace) ?? 0) + 1;
    this.seqCounters.set(namespace, nextSeq);
    const record: MutableRecord = {
      key,
      namespace,
      value,
      version: nextVersion,
      writtenAt: this.now(),
      seq: nextSeq,
      deleted: false,
    };
    table.set(key, record);
    this.enforceCapacity();
    return ok(freezeRecord(record) as StoredRecord<T>);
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
    const records = [...table.values()]
      .filter((r) => !r.deleted)
      .sort((a, b) => a.seq - b.seq)
      .map((r) => freezeRecord(r) as StoredRecord<T>);
    return records;
  }

  async dropNamespace(namespace: string): Promise<number> {
    this.assertOpen();
    const table = this.tables.get(namespace);
    if (!table) return 0;
    const count = [...table.values()].filter((r) => !r.deleted).length;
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

  /** Live (non-deleted) record count — diagnostics helper. */
  liveCount(): number {
    let count = 0;
    for (const table of this.tables.values()) {
      for (const record of table.values()) {
        if (!record.deleted) count++;
      }
    }
    return count;
  }

  /** Diagnostics snapshot: per-namespace live counts. */
  diagnostics(): Readonly<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const [namespace, table] of this.tables) {
      let count = 0;
      for (const record of table.values()) {
        if (!record.deleted) count++;
      }
      out[namespace] = count;
    }
    return out;
  }

  /** Reset to empty (verification convenience). */
  clear(): void {
    this.tables.clear();
    this.seqCounters.clear();
  }

  private enforceCapacity(): void {
    let live = 0;
    for (const table of this.tables.values()) {
      for (const record of table.values()) {
        if (!record.deleted) live++;
      }
    }
    if (live <= this.capacity) return;
    // Evict oldest seq records across namespaces until under budget.
    const all: MutableRecord[] = [];
    for (const table of this.tables.values()) {
      for (const record of table.values()) {
        if (!record.deleted) all.push(record);
      }
    }
    all.sort((a, b) => a.seq - b.seq);
    let excess = live - this.capacity;
    for (const record of all) {
      if (excess <= 0) break;
      record.deleted = true;
      excess--;
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error('memory store is closed');
    }
  }
}

function freezeRecord(record: MutableRecord): StoredRecord {
  return Object.freeze({
    key: record.key,
    namespace: record.namespace,
    value: record.value,
    version: record.version,
    writtenAt: record.writtenAt,
    seq: record.seq,
  });
}

export type { StorageFailure, Result };
