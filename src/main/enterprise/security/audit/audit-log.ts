/**
 * SelfImpulse Enterprise Agent Platform
 * src/security/audit/audit-log.ts
 *
 * Immutable action audit logs + export APIs.
 *
 * Requirement: every run must log the exact identity, prompt, tool
 * parameters, policy decision, result and human approval — not just chat
 * transcripts — with an API to stream logs into enterprise SIEMs.
 *
 * Design: hash-chained append-only log. Every record embeds the SHA-256
 * of its predecessor, so any retroactive edit breaks every subsequent
 * hash and is detectable by `verify()`. Records include:
 *
 *   - initiating human subject (delegation chain resolution)
 *   - agent NHI id
 *   - exact tool parameters (post-masking) and masked result digests
 *   - the policy decision id that authorized the action
 *   - HITL approval references
 *   - proactive judgement ids
 *
 * The export API supports incremental cursor-based pulls (SIEM-friendly)
 * and webhook push in batches.
 */

import type { ActionAuditRecord, AuditCategory } from '../../core/types.js';
import { canonicalJson, sha256Hex, hmacSha256Hex } from '../crypto/hash.js';

export interface AuditAppend {
  tenantId: string;
  initiatingSubjectId: string;
  agentId: string;
  category: AuditCategory;
  action: string;
  details: Readonly<Record<string, unknown>>;
  policyDecisionId: string | null;
  outcome: 'success' | 'failure' | 'denied' | 'pending';
}

export interface SiemExportBatch {
  /** Cursor value to resume from. */
  cursor: number;
  records: readonly ActionAuditRecord[];
  /** HMAC over canonical batch — SIEM can verify integrity. */
  batchHmac: string;
  nextCursor: number;
}

export interface SiemWebhookConfig {
  endpoint: string;
  /** Shared secret for HMAC batch signing. */
  signingSecret: Uint8Array;
  batchSize: number;
}

/** Genesis value for the hash chain. */
export const GENESIS_HASH = '0'.repeat(64);

/**
 * The append-only audit log. One instance per process; production binds
 * `persist` to tamper-evident storage (WORM buckets, QLDB-style ledgers).
 */
export class AuditLog {
  private records: ActionAuditRecord[] = [];
  private headHash = GENESIS_HASH;
  private sequence = 0;
  private readonly persist: ((record: ActionAuditRecord) => void) | null;
  private readonly subscribers: Array<(record: ActionAuditRecord) => void> = [];

  constructor(persist?: (record: ActionAuditRecord) => void) {
    this.persist = persist ?? null;
  }

  /** Append a record; returns the sealed record with its chain hash. */
  append(entry: AuditAppend): ActionAuditRecord {
    this.sequence += 1;
    const recordedAtMs = Date.now();
    const base = {
      sequence: this.sequence,
      recordedAtMs,
      tenantId: entry.tenantId,
      initiatingSubjectId: entry.initiatingSubjectId,
      agentId: entry.agentId,
      category: entry.category,
      action: entry.action,
      details: entry.details,
      policyDecisionId: entry.policyDecisionId,
      outcome: entry.outcome,
      prevHash: this.headHash,
    };
    const hash = sha256Hex(canonicalJson(base));
    const record: ActionAuditRecord = { ...base, hash };
    this.records.push(record);
    this.headHash = hash;
    if (this.persist) this.persist(record);
    for (const subscriber of this.subscribers) subscriber(record);
    return record;
  }

  /** Verify the full chain from genesis. Returns first break, or null. */
  verify(): { valid: boolean; breakAtSequence?: number; reason?: string } {
    let previous = GENESIS_HASH;
    for (const record of this.records) {
      const base = { ...record } as Partial<ActionAuditRecord>;
      delete (base as { hash?: string }).hash;
      const recomputed = sha256Hex(canonicalJson(base));
      if (record.prevHash !== previous) {
        return { valid: false, breakAtSequence: record.sequence, reason: 'prevHash mismatch (chain fork or splice)' };
      }
      if (record.hash !== recomputed) {
        return { valid: false, breakAtSequence: record.sequence, reason: 'record content hash mismatch (record edited)' };
      }
      previous = record.hash;
    }
    return { valid: true };
  }

  /** Cursor-based incremental export (SIEM pull model). */
  exportBatch(cursor: number, signingSecret: Uint8Array, maxRecords = 500): SiemExportBatch {
    const records = this.records.filter((r) => r.sequence > cursor).slice(0, maxRecords);
    const nextCursor = records.length > 0 ? records[records.length - 1].sequence : cursor;
    const batchHmac = hmacSha256Hex(signingSecret, canonicalJson(records));
    return { cursor, records, batchHmac, nextCursor };
  }

  /** Register a push subscriber (SIEM webhook / Kafka bridge). */
  subscribe(subscriber: (record: ActionAuditRecord) => void): () => void {
    this.subscribers.push(subscriber);
    return () => {
      const idx = this.subscribers.indexOf(subscriber);
      if (idx >= 0) this.subscribers.splice(idx, 1);
    };
  }

  /** Query by tenant with filters (audit console). */
  query(filter: {
    tenantId?: string;
    agentId?: string;
    category?: AuditCategory;
    sinceSequence?: number;
    limit?: number;
  }): readonly ActionAuditRecord[] {
    let out = this.records;
    if (filter.tenantId) out = out.filter((r) => r.tenantId === filter.tenantId);
    if (filter.agentId) out = out.filter((r) => r.agentId === filter.agentId);
    if (filter.category) out = out.filter((r) => r.category === filter.category);
    if (filter.sinceSequence) out = out.filter((r) => r.sequence > (filter.sinceSequence ?? 0));
    const limit = filter.limit ?? 100;
    return out.slice(-limit);
  }

  /** Current head (for external ledgers / notarization). */
  head(): { sequence: number; hash: string } {
    return { sequence: this.sequence, hash: this.headHash };
  }

  /** Total records (metrics). */
  size(): number {
    return this.records.length;
  }
}

/**
 * SIEM stream bridge: batches records and pushes them to a webhook with
 * HMAC signatures, retrying with exponential backoff. Compatible with
 * Splunk HEC / Datadog / Sentinel connectors.
 */
export class SiemExporter {
  private readonly audit: AuditLog;
  private readonly config: SiemWebhookConfig;
  private readonly deliver: (batch: SiemExportBatch) => Promise<boolean>;
  private cursor = 0;
  private stopped = false;

  constructor(audit: AuditLog, config: SiemWebhookConfig, deliver: (batch: SiemExportBatch) => Promise<boolean>) {
    this.audit = audit;
    this.config = config;
    this.deliver = deliver;
  }

  /** Push all unsent records. Returns number of batches delivered. */
  async flush(): Promise<number> {
    let batches = 0;
    for (;;) {
      if (this.stopped) break;
      const batch = this.audit.exportBatch(this.cursor, this.config.signingSecret, this.config.batchSize);
      if (batch.records.length === 0) break;
      let delivered = false;
      let attempt = 0;
      while (!delivered && attempt < 5) {
        try {
          delivered = await this.deliver(batch);
        } catch {
          delivered = false;
        }
        if (!delivered) {
          attempt += 1;
          await sleep(Math.min(1000 * 2 ** attempt, 30_000));
        }
      }
      if (!delivered) {
        throw new Error(`SIEM export stalled at cursor ${this.cursor} after retries`);
      }
      this.cursor = batch.nextCursor;
      batches += 1;
    }
    return batches;
  }

  stop(): void {
    this.stopped = true;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Audit detail sanitizer: strip any vault surrogates or raw values from detail payloads. */
export function sanitizeAuditDetails(details: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details)) {
    if (key.toLowerCase().includes('token') || key.toLowerCase().includes('secret') || key.toLowerCase().includes('password')) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = value;
    }
  }
  return out;
}
