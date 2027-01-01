/**
 * Durable usage/cost log: mirrors CostLedger entries into a hash-chained
 * JSONL append log, with per-day/provider/purpose rollups and retention
 * purge for FinOps drill-downs.
 */
import path from 'node:path';
import fsSync from 'node:fs';
import { JsonlAppendLog } from '../persistence/append-log.js';
import { completionCost, type CostEntry } from './pricing.js';

/** Stored usage record (ledger entry minus derived fields). */
export interface UsageRecord {
  at: number;
  clientId: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  purpose: string;
  /** Assigned by the append log. */
  seq?: number;
}

/** Log entry shape (seq assigned by the append log). */
export type LoggedUsage = UsageRecord & { seq: number };

export interface UsageLogOptions {
  file: string;
  signingSecret?: string;
  fsyncPerAppend?: boolean;
  /** Clock injection for tests. */
  now?: () => number;
}

/** Grouped usage rollup row. */
export interface UsageRollup {
  key: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  calls: number;
}

/**
 * UsageLogStore: append-only durable mirror of model usage. Reads are
 * answered from memory after `open()`; `purgeOlderThan` rewrites the file.
 */
export class UsageLogStore {
  private log: JsonlAppendLog<UsageRecord>;
  private readonly file: string;
  private cached: LoggedUsage[] = [];
  private loaded = false;
  private readonly now: () => number;

  constructor(opts: UsageLogOptions) {
    this.file = path.resolve(opts.file);
    this.log = new JsonlAppendLog<UsageRecord>({
      file: opts.file,
      signingSecret: opts.signingSecret,
      fsyncPerAppend: opts.fsyncPerAppend,
    });
    this.now = opts.now ?? Date.now;
  }

  async open(): Promise<void> {
    if (this.loaded) return;
    await this.log.open();
    this.cached = (await this.log.readFrom(0)) as LoggedUsage[];
    this.loaded = true;
  }

  /** Record one completion's usage; cost computed from the pricing table when absent. */
  async record(input: {
    clientId: string;
    provider: string;
    model: string;
    usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number };
    purpose?: string;
    at?: number;
    costUsd?: number;
  }): Promise<number> {
    await this.open();
    const rec: UsageRecord = {
      at: input.at ?? this.now(),
      clientId: input.clientId,
      provider: input.provider,
      model: input.model,
      inputTokens: input.usage.inputTokens,
      outputTokens: input.usage.outputTokens,
      cacheReadTokens: input.usage.cacheReadTokens,
      costUsd: input.costUsd ?? completionCost(input.model, input.usage),
      purpose: input.purpose ?? 'unattributed',
    };
    const seq = await this.log.append(rec);
    this.cached.push({ ...rec, seq });
    return seq;
  }

  /** Mirror an in-memory CostEntry (from the ledger) into the durable log. */
  async recordEntry(entry: CostEntry): Promise<number> {
    return this.record({
      clientId: entry.clientId,
      provider: entry.provider,
      model: entry.model,
      usage: {
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
        cacheReadTokens: entry.cacheReadTokens,
      },
      purpose: entry.purpose,
      at: entry.at,
      costUsd: entry.costUsd,
    });
  }

  /** All logged usage (copy), optionally within a trailing time window. */
  async entries(windowMs?: number): Promise<LoggedUsage[]> {
    await this.open();
    if (windowMs === undefined) return [...this.cached];
    const cutoff = this.now() - windowMs;
    return this.cached.filter((e) => e.at >= cutoff);
  }

  /** Rollup grouped by provider, model, purpose, or UTC day. */
  async rollup(by: 'provider' | 'model' | 'purpose' | 'day', windowMs?: number): Promise<UsageRollup[]> {
    const entries = await this.entries(windowMs);
    const map = new Map<string, UsageRollup>();
    for (const e of entries) {
      const key =
        by === 'day'
          ? new Date(e.at).toISOString().slice(0, 10)
          : by === 'provider'
            ? e.provider
            : by === 'model'
              ? e.model
              : e.purpose;
      let row = map.get(key);
      if (!row) {
        row = { key, inputTokens: 0, outputTokens: 0, costUsd: 0, calls: 0 };
        map.set(key, row);
      }
      row.inputTokens += e.inputTokens;
      row.outputTokens += e.outputTokens;
      row.costUsd += e.costUsd;
      row.calls++;
    }
    return [...map.values()].sort((a, b) => b.costUsd - a.costUsd);
  }

  /**
   * Retention: drop entries older than `olderThanMs` by rewriting the file
   * (chain restarts at genesis; verify() is self-consistent afterwards).
   * Returns the removed count.
   */
  async purgeOlderThan(olderThanMs: number): Promise<number> {
    await this.open();
    const cutoff = this.now() - olderThanMs;
    const keep = this.cached.filter((e) => e.at >= cutoff);
    const removed = this.cached.length - keep.length;
    if (removed === 0) return 0;
    // replay survivors into a fresh store file, then swap atomically
    const tmpPath = `${this.file}.purge-tmp`;
    const replacement = new UsageLogStore({ file: tmpPath, now: this.now });
    for (const e of keep) {
      await replacement.record({
        clientId: e.clientId,
        provider: e.provider,
        model: e.model,
        usage: { inputTokens: e.inputTokens, outputTokens: e.outputTokens, cacheReadTokens: e.cacheReadTokens },
        purpose: e.purpose,
        at: e.at,
        costUsd: e.costUsd,
      });
    }
    await replacement.close();
    await this.close();
    fsSync.renameSync(tmpPath, this.file);
    // rebuild the append-log instance so memory matches the swapped file
    this.log = new JsonlAppendLog<UsageRecord>({ file: this.file });
    this.loaded = false;
    this.cached = [];
    await this.open();
    return removed;
  }

  /** Verify the underlying hash chain. */
  async verify(): Promise<{ ok: boolean; error?: string; checked: number }> {
    return this.log.verify();
  }

  /** Flush + close the underlying log. */
  async close(): Promise<void> {
    await this.log.close();
  }
}
