/**
 * File-backed document store with secondary indexes on top of JsonlStore.
 * Supports put/get/delete/query plus declared index fields; indexes are
 * rebuilt lazily from the primary store so they never diverge from source
 * of truth.
 */
import type { JsonlStore } from './jsonl-store.js';
import type { Store } from '../../core/store/index.js';
import { StoreError } from '../../core/errors/index.js';

/** A secondary index maps field-value -> ordered set of document ids. */
export interface IndexDef {
  field: string;
  /** Composite index across nested paths allowed (dot notation). */
  unique?: boolean;
}

export interface DocumentStoreOptions<T extends { id: string }> {
  primary: JsonlStore<T>;
  indexes?: IndexDef[];
}

interface Doc extends Record<string, unknown> {
  id: string;
}

/** Extract a dot-path value from a document; undefined when absent. */
function getPathValue(doc: Doc, field: string): string | undefined {
  let cur: unknown = doc;
  for (const part of field.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur === undefined || cur === null ? undefined : String(cur);
}

/**
 * DocumentStore wraps a JsonlStore and maintains hash indexes:
 *   indexName -> Map<value, Set<id>>.
 * Indexes are updated synchronously on put/delete and persisted implicitly
 * (rebuilt from the primary store on first query after open).
 */
export class DocumentStore<T extends { id: string }> implements Store<T> {
  private readonly primary: JsonlStore<T>;
  private readonly defs: IndexDef[];
  private readonly indexes = new Map<string, Map<string, Set<string>>>();
  private indexesBuilt = false;

  constructor(opts: DocumentStoreOptions<T>) {
    this.primary = opts.primary;
    this.defs = opts.indexes ?? [];
  }

  private indexName(def: IndexDef): string {
    return def.field;
  }

  /** Open the primary store (eager load). */
  async open(): Promise<void> {
    await this.primary.open();
  }

  private async ensureIndexes(): Promise<void> {
    if (this.indexesBuilt) return;
    for (const def of this.defs) {
      const map = new Map<string, Set<string>>();
      for (const doc of await this.primary.list()) {
        const v = getPathValue(doc as unknown as Doc, def.field);
        if (v === undefined) continue;
        if (def.unique && map.has(v)) {
          throw new StoreError('unique index violation', { field: def.field, value: v });
        }
        let ids = map.get(v);
        if (!ids) {
          ids = new Set();
          map.set(v, ids);
        }
        ids.add(doc.id);
      }
      this.indexes.set(this.indexName(def), map);
    }
    this.indexesBuilt = true;
  }

  private indexPut(doc: Doc): void {
    for (const def of this.defs) {
      const map = this.indexes.get(this.indexName(def));
      if (!map) continue;
      const v = getPathValue(doc, def.field);
      if (v === undefined) continue;
      let ids = map.get(v);
      if (!ids) {
        ids = new Set();
        map.set(v, ids);
      }
      ids.add(doc.id);
    }
  }

  private indexRemove(doc: Doc): void {
    for (const def of this.defs) {
      const map = this.indexes.get(this.indexName(def));
      if (!map) continue;
      const v = getPathValue(doc, def.field);
      if (v === undefined) continue;
      const ids = map.get(v);
      if (ids) {
        ids.delete(doc.id);
        if (ids.size === 0) map.delete(v);
      }
    }
  }

  async get(id: string): Promise<T | null> {
    return this.primary.get(id);
  }

  async list(filter?: (entity: T) => boolean): Promise<T[]> {
    return this.primary.list(filter);
  }

  async count(filter?: (entity: T) => boolean): Promise<number> {
    return this.primary.count(filter);
  }

  async put(entity: T): Promise<void> {
    await this.ensureIndexes();
    const prev = await this.primary.get(entity.id);
    // Enforce unique indexes BEFORE any mutation so a rejected put leaves
    // both the primary store and the derived indexes untouched.
    for (const def of this.defs) {
      if (!def.unique) continue;
      const map = this.indexes.get(this.indexName(def));
      if (!map) continue;
      const v = getPathValue(entity as unknown as Doc, def.field);
      if (v === undefined) continue;
      const ids = map.get(v);
      if (ids && [...ids].some((id) => id !== entity.id)) {
        throw new StoreError(`unique index '${def.field}' violated by value '${v}'`, { field: def.field, value: v, id: entity.id });
      }
    }
    if (prev) this.indexRemove(prev as unknown as Doc);
    try {
      await this.primary.put(entity);
    } catch (e) {
      // Restore the previous record's index entries; the primary store
      // itself is unchanged when its write rejects.
      if (prev) this.indexPut(prev as unknown as Doc);
      throw e;
    }
    this.indexPut(entity as unknown as Doc);
  }

  async delete(id: string): Promise<boolean> {
    await this.ensureIndexes();
    const prev = await this.primary.get(id);
    if (!prev) return false;
    const ok = await this.primary.delete(id);
    if (ok) this.indexRemove(prev as unknown as Doc);
    return ok;
  }

  async erase(id: string): Promise<boolean> {
    await this.ensureIndexes();
    const prev = await this.primary.get(id);
    if (!prev) return false;
    const ok = await this.primary.erase(id);
    if (ok) this.indexRemove(prev as unknown as Doc);
    return ok;
  }

  /**
   * Query by one indexed field (exact match) plus optional predicate.
   * Throws on undeclared index fields to prevent accidental full scans.
   */
  async query(
    field: string,
    value: string,
    predicate?: (entity: T) => boolean,
  ): Promise<T[]> {
    await this.ensureIndexes();
    if (!this.defs.some((d) => d.field === field)) {
      throw new StoreError(`no index declared for field '${field}'`, { declared: this.defs.map((d) => d.field) });
    }
    const ids = this.indexes.get(field)?.get(value);
    if (!ids) return [];
    const out: T[] = [];
    for (const id of ids) {
      const doc = await this.primary.get(id);
      if (doc && (!predicate || predicate(doc))) out.push(doc);
    }
    return out;
  }

  /** Flush primary; indexes are derived state. */
  async flush(): Promise<void> {
    await this.primary.flush();
  }

  /** Compact primary (drops tombstones). */
  async compact(): Promise<number> {
    return this.primary.compact();
  }

  async close(): Promise<void> {
    await this.primary.close();
  }
}
