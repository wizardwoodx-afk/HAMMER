/**
 * Generic in-memory Store implementation with secondary indexes, TTL
 * expiration and snapshot/restore. Backs test doubles and small datasets;
 * the JSONL store (store/jsonl.ts) is the durable counterpart.
 */
import { StoreError } from '../errors/index.js';

/** How index comparisons work for range scans. */
export interface IndexOptions<T> {
  /** Key selector: value -> indexed key. */
  key: (value: T) => string;
  /** Optional unique constraint. */
  unique?: boolean;
}

/** A single secondary index over stored values. */
class SecondaryIndex<T> {
  private map = new Map<string, Set<string>>();
  constructor(readonly name: string, readonly key: (v: T) => string, readonly unique: boolean) {}

  add(id: string, value: T, existing: (id: string) => T | undefined): void {
    const k = this.key(value);
    const set = this.map.get(k) ?? new Set<string>();
    if (this.unique && set.size > 0 && !set.has(id)) {
      throw new StoreError(`unique index '${this.name}' violated by key '${k}'`, { index: this.name, key: k });
    }
    set.add(id);
    this.map.set(k, set);
  }

  remove(id: string, value: T): void {
    const k = this.key(value);
    const set = this.map.get(k);
    if (set) {
      set.delete(id);
      if (set.size === 0) this.map.delete(k);
    }
  }

  lookup(k: string): string[] {
    return [...(this.map.get(k) ?? [])];
  }

  keys(): string[] {
    return [...this.map.keys()].sort();
  }

  size(): number {
    let n = 0;
    for (const s of this.map.values()) n += s.size;
    return n;
  }
}

/** TTL entry wrapper. */
interface TtlEntry {
  expiresAt: number | null;
}

/**
 * Typed in-memory store with secondary indexes (distinct from the plain
 * MemoryStore in store/port.ts). Semantics: put/overwrite by id, get/delete,
 * optional secondary indexes (unique or multi), TTL sweeps on access,
 * `list` with optional predicate, and JSON snapshot round-trip.
 */
export class IndexedMemoryStore<T extends { id: string }> {
  private values = new Map<string, { value: T; meta: TtlEntry }>();
  private indexes = new Map<string, SecondaryIndex<T>>();

  constructor(private readonly ttlMs: number | null = null) {}

  /** Register a secondary index (must happen before puts). */
  addIndex(name: string, key: (v: T) => string, unique = false): this {
    this.indexes.set(name, new SecondaryIndex<T>(name, key, unique));
    return this;
  }

  /** Insert or overwrite. Returns the previous value if any. */
  put(value: T, opts: { ttlMs?: number } = {}): T | undefined {
    this.sweep();
    const prev = this.values.get(value.id);
    if (prev) {
      for (const idx of this.indexes.values()) idx.remove(value.id, prev.value);
    }
    const ttl = opts.ttlMs ?? this.ttlMs;
    const expiresAt = ttl == null ? null : Date.now() + ttl;
    this.values.set(value.id, { value, meta: { expiresAt } });
    try {
      for (const idx of this.indexes.values()) idx.add(value.id, value, (id) => this.values.get(id)?.value);
    } catch (e) {
      // Roll back fully: drop any index entries the failed insert managed to
      // write, then restore the previous record (if any) and its index entries.
      for (const idx of this.indexes.values()) idx.remove(value.id, value);
      this.values.delete(value.id);
      if (prev) {
        this.values.set(value.id, prev);
        for (const idx of this.indexes.values()) idx.add(value.id, prev.value, (id) => this.values.get(id)?.value);
      }
      throw e;
    }
    return prev?.value;
  }

  /** Fetch by id; expired entries are dropped. */
  get(id: string): T | undefined {
    const entry = this.values.get(id);
    if (!entry) return undefined;
    if (entry.meta.expiresAt !== null && entry.meta.expiresAt <= Date.now()) {
      this.remove(id);
      return undefined;
    }
    return entry.value;
  }

  /** Fetch by id or throw StoreError (for call sites where absence is a bug). */
  must(id: string): T {
    const v = this.get(id);
    if (!v) throw new StoreError(`missing record '${id}'`, { id });
    return v;
  }

  /** Remove by id; returns true if the record existed. */
  remove(id: string): boolean {
    const entry = this.values.get(id);
    if (!entry) return false;
    for (const idx of this.indexes.values()) idx.remove(id, entry.value);
    return this.values.delete(id);
  }

  /** All ids whose indexed key equals `k`. */
  findByIndex(name: string, k: string): T[] {
    const idx = this.indexes.get(name);
    if (!idx) throw new StoreError(`no such index '${name}'`, { index: name });
    this.sweep();
    return idx
      .lookup(k)
      .map((id) => this.values.get(id)?.value)
      .filter((v): v is T => v !== undefined);
  }

  /** Sorted distinct keys of an index. */
  indexKeys(name: string): string[] {
    const idx = this.indexes.get(name);
    if (!idx) throw new StoreError(`no such index '${name}'`, { index: name });
    return idx.keys();
  }

  /** All live values, insertion order. */
  list(predicate?: (v: T) => boolean): T[] {
    this.sweep();
    const out: T[] = [];
    for (const { value } of this.values.values()) {
      if (!predicate || predicate(value)) out.push(value);
    }
    return out;
  }

  /** Number of live records. */
  get size(): number {
    this.sweep();
    return this.values.size;
  }

  /** Clear everything. */
  clear(): void {
    this.values.clear();
  }

  /** Drop expired entries. Returns the number dropped. */
  sweep(): number {
    const now = Date.now();
    let dropped = 0;
    for (const [id, entry] of [...this.values.entries()]) {
      if (entry.meta.expiresAt !== null && entry.meta.expiresAt <= now) {
        this.remove(id);
        dropped++;
      }
    }
    return dropped;
  }

  /** JSON snapshot: values only (indexes are rebuilt on restore). */
  snapshot(): { values: T[] } {
    this.sweep();
    return { values: this.list() };
  }

  /** Restore from a snapshot, replacing current contents. */
  restore(snap: { values: T[] }): void {
    this.clear();
    for (const v of snap.values) this.put(v);
  }
}
