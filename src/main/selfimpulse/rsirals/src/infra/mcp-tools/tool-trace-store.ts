/**
 * Durable tool-call trace store: mirrors the ToolRegistry's trace records
 * into a hash-chained JSONL append log for audit-grade retention, with
 * queries by tool name / trace id / outcome and a bounded in-memory window.
 */
import { JsonlAppendLog } from '../persistence/append-log.js';
import type { ToolTraceRecord } from './registry.js';

/** Log entry shape (seq assigned by the append log). */
export type StoredToolTrace = ToolTraceRecord & { seq: number };

/** Input shape for appends (seq optional/ignored). */
export type ToolTraceInput = ToolTraceRecord & { seq?: number };

export interface ToolTraceStoreOptions {
  file: string;
  signingSecret?: string;
  fsyncPerAppend?: boolean;
  /** Max in-memory entries retained (default 5000). */
  maxMemory?: number;
}

/**
 * ToolTraceStore: append-only persistence of every executed/denied tool call.
 * In-memory mirror answers queries without file IO after open().
 */
export class ToolTraceStore {
  private readonly log: JsonlAppendLog<ToolTraceInput>;
  private cached: StoredToolTrace[] = [];
  private readonly maxMemory: number;
  private loaded = false;

  constructor(opts: ToolTraceStoreOptions) {
    this.log = new JsonlAppendLog<ToolTraceInput>({
      file: opts.file,
      signingSecret: opts.signingSecret,
      fsyncPerAppend: opts.fsyncPerAppend,
    });
    this.maxMemory = opts.maxMemory ?? 5000;
  }

  async open(): Promise<void> {
    if (this.loaded) return;
    await this.log.open();
    const all = (await this.log.readFrom(0)) as StoredToolTrace[];
    this.cached = all.slice(-this.maxMemory);
    this.loaded = true;
  }

  /** Append a trace record; returns the assigned sequence. */
  async append(record: ToolTraceRecord): Promise<number> {
    await this.open();
    const { seq: _ignored, ...rest } = record as ToolTraceRecord & { seq?: number };
    const seq = await this.log.append(rest);
    this.cached.push({ ...rest, seq });
    if (this.cached.length > this.maxMemory) {
      this.cached.splice(0, this.cached.length - this.maxMemory);
    }
    return seq;
  }

  /** Most recent N records (newest last). */
  async recent(limit = 100): Promise<StoredToolTrace[]> {
    await this.open();
    return this.cached.slice(-limit);
  }

  /** Query records by tool name and/or trace id. */
  async query(filter: { name?: string; traceId?: string; ok?: boolean; limit?: number }): Promise<StoredToolTrace[]> {
    await this.open();
    let rows = this.cached;
    if (filter.name !== undefined) rows = rows.filter((r) => r.name === filter.name);
    if (filter.traceId !== undefined) rows = rows.filter((r) => r.traceId === filter.traceId);
    if (filter.ok !== undefined) rows = rows.filter((r) => r.ok === filter.ok);
    return filter.limit !== undefined ? rows.slice(-filter.limit) : rows;
  }

  /** Verify the underlying hash chain (audit integrity). */
  async verify(): Promise<{ ok: boolean; error?: string; checked: number }> {
    return this.log.verify();
  }

  /** Flush + close the underlying log. */
  async close(): Promise<void> {
    await this.log.close();
  }
}

/**
 * Wire a ToolRegistry's `onTrace` into a ToolTraceStore (audit sink adapter
 * with fire-and-forget semantics so tool latency is unaffected).
 */
export function toolTraceStoreSink(store: ToolTraceStore): (record: ToolTraceRecord) => Promise<void> {
  return async (record) => {
    await store.append(record);
  };
}
