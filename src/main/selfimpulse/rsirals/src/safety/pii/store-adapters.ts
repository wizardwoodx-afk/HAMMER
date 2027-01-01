/**
 * Erasable-store adapters over JSONL-style record stores: bridge generic
 * persistence (core JSONL store shape: {id, ...record}) to the ErasurePipeline.
 * Purge strategies are field-level: 'full' removes matching fields entirely,
 * 'tag' replaces the subject value with a tombstone marker so record linkage
 * survives while the personal data is gone (GDPR art. 17 pseudonymization).
 */
import { sha256, hmacSha256 } from '../../core/utils/index.js';
import type { ErasableStore } from '../ports.js';

export type PurgeStrategy = 'full' | 'tag';

export interface JsonlStoreAdapterOptions {
  /** Stable store name for the certificate. */
  name: string;
  /** Fields eligible for purge scanning (data minimization: don't scan all). */
  fieldsToScan?: readonly string[];
  /** Purge strategy (default 'full'). */
  strategy?: PurgeStrategy;
  /** Tombstone marker for 'tag' strategy. */
  tombstone?: string;
}

export interface MutableRecordStore {
  /** All record ids in the store. */
  ids(): Promise<string[]>;
  /** Load one record as a mutable object. */
  get(recordId: string): Promise<Record<string, unknown> | null>;
  /** Persist the (mutated) record. */
  put(recordId: string, record: Record<string, unknown>): Promise<void>;
}

/** Locate: linear scan of scannable fields for the subject substring. */
async function locateInStore(store: MutableRecordStore, subjectId: string, fieldsToScan?: readonly string[]): Promise<string[]> {
  const hits: string[] = [];
  for (const id of await store.ids()) {
    const rec = await store.get(id);
    if (!rec) continue;
    const fields = fieldsToScan ?? Object.keys(rec);
    if (fields.some((f) => typeof rec[f] === 'string' && (rec[f] as string).includes(subjectId))) {
      hits.push(id);
    }
  }
  return hits;
}

/** Purge one record according to the strategy. */
async function purgeInStore(
  store: MutableRecordStore,
  recordId: string,
  subjectId: string,
  opts: { strategy: PurgeStrategy; tombstone: string; fieldsToScan?: readonly string[] },
): Promise<{ purged: boolean; fields: string[] }> {
  const rec = await store.get(recordId);
  if (!rec) return { purged: false, fields: [] };
  const fields: string[] = [];
  const scanFields = opts.fieldsToScan ?? Object.keys(rec);
  for (const f of scanFields) {
    const v = rec[f];
    if (typeof v !== 'string' || !v.includes(subjectId)) continue;
    rec[f] = opts.strategy === 'full' ? '' : `${opts.tombstone}:${sha256(subjectId).slice(0, 12)}`;
    fields.push(f);
  }
  if (fields.length === 0) return { purged: false, fields: [] };
  await store.put(recordId, rec);
  return { purged: true, fields };
}

/** Build an ErasableStore adapter over a mutable record store. */
export function jsonlErasableAdapter(mutable: MutableRecordStore, opts: JsonlStoreAdapterOptions): ErasableStore {
  const resolved = {
    strategy: opts.strategy ?? 'full',
    tombstone: opts.tombstone ?? '[ERASED]',
    fieldsToScan: opts.fieldsToScan,
  } as const;
  return {
    name: opts.name,
    async locate(subjectId: string): Promise<string[]> {
      return locateInStore(mutable, subjectId, resolved.fieldsToScan);
    },
    async purge(recordId: string, subjectId: string): Promise<{ purged: boolean; fields: string[] }> {
      return purgeInStore(mutable, recordId, subjectId, resolved);
    },
  };
}

/**
 * In-memory mutable record store (tests + ephemeral mode); mirrors the
 * core JSONL store's record shape so adapters behave identically in prod.
 */
export class MemoryMutableRecordStore implements MutableRecordStore {
  constructor(private readonly records: Map<string, Record<string, unknown>>) {}
  async ids(): Promise<string[]> {
    return [...this.records.keys()];
  }
  async get(recordId: string): Promise<Record<string, unknown> | null> {
    return this.records.get(recordId) ?? null;
  }
  async put(recordId: string, record: Record<string, unknown>): Promise<void> {
    this.records.set(recordId, record);
  }
}

/**
 * Erasure certificate chain: certificates for the same subject across time
 * hash-link (each cert commits to the previous cert's hash), so an auditor
 * can detect a removed or reordered certificate. Complements the
 * ErasurePipeline's per-certificate HMAC with an append-only chain.
 */
export interface ChainCertificateEntry {
  /** Pipeline cert fields the entry commits to. */
  subjectHash: string;
  completedAt: number;
  /** Stores included (coverage evidence). */
  stores: readonly string[];
  /** Chain linkage. */
  prevHash: string | null;
  /** HMAC over the entry (the chain head as appended). */
  hash: string;
  at: number;
}

export class ErasureCertificateChain {
  private head: string | null = null;
  private readonly entries: ChainCertificateEntry[] = [];

  constructor(private readonly signingKey: string) {}

  private entryHash(e: { subjectHash: string; completedAt: number; stores: readonly string[]; prevHash: string | null; at: number }): string {
    return hmacSha256(this.signingKey, JSON.stringify({ subjectHash: e.subjectHash, completedAt: e.completedAt, stores: e.stores, prevHash: e.prevHash, at: e.at }));
  }

  /** Append a certificate (from the ErasurePipeline) to the chain. */
  append(cert: { subjectHash: string; completedAt: number; registeredStores?: readonly string[] } & Record<string, unknown>, now = Date.now()): ChainCertificateEntry {
    const entry: ChainCertificateEntry = {
      subjectHash: cert.subjectHash,
      completedAt: cert.completedAt,
      stores: cert.registeredStores ?? [],
      prevHash: this.head,
      hash: '',
      at: now,
    };
    entry.hash = this.entryHash(entry);
    this.entries.push(entry);
    this.head = entry.hash;
    return entry;
  }

  /** Current chain head (null when empty). */
  getHead(): string | null {
    return this.head;
  }

  /** All entries (read-only view). */
  all(): readonly ChainCertificateEntry[] {
    return [...this.entries];
  }

  /** Verify the internal chain linkage + signatures. */
  verify(): { ok: boolean; error?: string; length: number } {
    let prev: string | null = null;
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i]!;
      if (e.prevHash !== prev) return { ok: false, error: `certificate chain broken at entry ${i}`, length: i };
      if (this.entryHash(e) !== e.hash) return { ok: false, error: `certificate signature invalid at entry ${i}`, length: i };
      prev = e.hash;
    }
    return { ok: true, length: this.entries.length };
  }
}
