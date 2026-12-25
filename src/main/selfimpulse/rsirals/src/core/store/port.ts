/**
 * Store ports (CONVENTIONS: all persistent state has a Store interface —
 * infra supplies JSONL/SQLite implementations; core defines the contracts
 * so every module can depend on them without an infra dependency).
 */

/** Read-side of a keyed entity store. */
export interface ReadStore<T> {
  /** Fetch one entity by id, or null. */
  get(id: string): Promise<T | null>;
  /** Fetch all entities matching an optional filter, ordered by insertion. */
  list(filter?: (entity: T) => boolean): Promise<T[]>;
  /** Total count of entities (after optional filter). */
  count(filter?: (entity: T) => boolean): Promise<number>;
}

/** Write-side of a keyed entity store. */
export interface WriteStore<T> {
  /** Insert or replace by id. */
  put(entity: T & { id: string }): Promise<void>;
  /** Delete by id; returns true when it existed. */
  delete(id: string): Promise<boolean>;
}

/** Composite entity store port. */
export interface Store<T> extends ReadStore<T>, WriteStore<T> {
  /** Flush any buffered writes. */
  flush(): Promise<void>;
  /** Close and release resources. */
  close(): Promise<void>;
}

/** Append-only log port (audit log, experience stream). */
export interface AppendLog<E> {
  /** Append one entry; returns its assigned sequence number. */
  append(entry: Omit<E, 'seq'> & { seq?: number }): Promise<number>;
  /** Iterate entries from a sequence number (inclusive). */
  readFrom(seq: number, limit?: number): Promise<Array<E & { seq: number }>>;
  /** Highest sequence number present (or -1). */
  latestSeq(): Promise<number>;
  /** Verify integrity when the log is hash-chained. */
  verify?(): Promise<{ ok: boolean; error?: string; checked: number }>;
}

/** In-memory entity store implementation (tests + volatile state). */
export class MemoryStore<T extends { id: string }> implements Store<T> {
  private readonly entities = new Map<string, T>();

  async get(id: string): Promise<T | null> {
    return this.entities.get(id) ?? null;
  }

  async list(filter?: (entity: T) => boolean): Promise<T[]> {
    const all = [...this.entities.values()];
    return filter ? all.filter(filter) : all;
  }

  async count(filter?: (entity: T) => boolean): Promise<number> {
    return (await this.list(filter)).length;
  }

  async put(entity: T): Promise<void> {
    this.entities.set(entity.id, entity);
  }

  async delete(id: string): Promise<boolean> {
    return this.entities.delete(id);
  }

  async flush(): Promise<void> {
    /* nothing buffered */
  }

  async close(): Promise<void> {
    this.entities.clear();
  }
}

/** In-memory append-only log with an optional hash-chain verifier. */
export class MemoryAppendLog<E extends { seq?: number }> implements AppendLog<E> {
  private readonly entries: Array<E & { seq: number }> = [];
  private nextSeq = 0;
  private verifier?: (entries: ReadonlyArray<E & { seq: number }>) => { ok: boolean; error?: string };

  constructor(verifier?: (entries: ReadonlyArray<E & { seq: number }>) => { ok: boolean; error?: string }) {
    this.verifier = verifier;
  }

  async append(entry: Omit<E, 'seq'> & { seq?: number }): Promise<number> {
    const seq = this.nextSeq++;
    this.entries.push({ ...(entry as Omit<E, 'seq'>), seq } as E & { seq: number });
    return seq;
  }

  async readFrom(seq: number, limit?: number): Promise<Array<E & { seq: number }>> {
    const found = this.entries.filter((e) => e.seq >= seq);
    return limit !== undefined ? found.slice(0, limit) : found;
  }

  async latestSeq(): Promise<number> {
    return this.nextSeq - 1;
  }

  async verify(): Promise<{ ok: boolean; error?: string; checked: number }> {
    if (!this.verifier) return { ok: true, checked: this.entries.length };
    const result = this.verifier(this.entries);
    return { ...result, checked: this.entries.length };
  }
}
