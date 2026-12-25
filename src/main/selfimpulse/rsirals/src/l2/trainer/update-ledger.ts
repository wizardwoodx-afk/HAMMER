/**
 * Policy-update ledger: append-only, idempotent record of every PolicyUpdate
 * produced by the TrainingLoop, with epoch provenance, parent links (which
 * checkpoint the update derives from), supersession tracking (rollback marks
 * an update and its descendants as superseded without deletion — audit-safe),
 * and JSONL persistence for resume. Papers: SAGE (arXiv:2512.17102) update
 * bookkeeping; standard mutable-ledger-with-tombstones design.
 */
import { createHash } from 'node:crypto';
import type { PolicyUpdate } from '../types.js';
import { TrainingLoopError } from '../errors.js';

export type LedgerEntryStatus = 'active' | 'superseded' | 'rolled-back';

export interface LedgerEntry {
  readonly updateId: string;
  readonly epoch: number;
  readonly parentUpdateId?: string;
  readonly createdAt: number;
  /** Content hash over the update's exported artifacts (integrity). */
  readonly contentHash: string;
  /** Metric snapshot for quick selection without loading the full update. */
  readonly metricsDigest: { meanReward: number; successRate: number; klDrift: number };
  status: LedgerEntryStatus;
  /** Full update payload (lazy-consumed by export/resume paths). */
  readonly update: PolicyUpdate;
  readonly supersededBy?: string;
}

export interface UpdateLedgerConfig {
  /** Reject updates whose contentHash collides with an active entry. */
  readonly rejectDuplicateContent: boolean;
  /** Max entries retained in memory (older stay queryable via JSONL only). */
  readonly maxInMemory: number;
}

export const DEFAULT_UPDATE_LEDGER_CONFIG: UpdateLedgerConfig = {
  rejectDuplicateContent: true,
  maxInMemory: 1_000,
};

/** Content hash over the update's material fields (artifact fingerprint). */
export function updateContentHash(update: PolicyUpdate): string {
  const essence = {
    epoch: update.epoch,
    promptDelta: update.promptDelta ?? null,
    ppoStats: update.ppoStats?.map((s) => [s.trajectoryId, s.totalLoss, s.approximateKl]) ?? null,
    dpoPairs: update.dpoPairs.map((p) => p.pairId),
    sftExamples: update.sftExamples.map((e) => e.exampleId),
    groupAdvantages: update.groupAdvantages.map((g) => [g.taskId, g.entries.map((e) => e.advantage)]),
  };
  return createHash('sha256').update(JSON.stringify(essence)).digest('hex');
}

/**
 * Append-only update ledger. Writes are idempotent on updateId; duplicate
 * content (same hash, different id) is rejected when configured — a common
 * symptom of double-application after checkpoint resume.
 */
export class UpdateLedger {
  private readonly entries = new Map<string, LedgerEntry>();
  private readonly cfg: UpdateLedgerConfig;

  constructor(config: Partial<UpdateLedgerConfig> = {}) {
    this.cfg = { ...DEFAULT_UPDATE_LEDGER_CONFIG, ...config };
  }

  /** Appends an update; returns the entry. Throws on duplicates per config. */
  append(update: PolicyUpdate, parentUpdateId?: string, at = Date.now()): LedgerEntry {
    if (this.entries.has(update.updateId)) {
      throw new TrainingLoopError(`update ${update.updateId} already recorded (ledger is idempotent)`);
    }
    const hash = updateContentHash(update);
    if (this.cfg.rejectDuplicateContent) {
      for (const entry of this.entries.values()) {
        if (entry.status === 'active' && entry.contentHash === hash) {
          throw new TrainingLoopError(`update ${update.updateId} duplicates active content of ${entry.updateId}`);
        }
      }
    }
    const entry: LedgerEntry = {
      updateId: update.updateId,
      epoch: update.epoch,
      parentUpdateId,
      createdAt: at,
      contentHash: hash,
      metricsDigest: {
        meanReward: update.metrics.meanReward,
        successRate: update.metrics.successRate,
        klDrift: update.metrics.klDrift,
      },
      status: 'active',
      update,
    };
    this.entries.set(update.updateId, entry);
    // Memory bound: evict oldest superseded entries first, then oldest active.
    if (this.entries.size > this.cfg.maxInMemory) {
      const superseded = [...this.entries.values()].filter((e) => e.status !== 'active').sort((a, b) => a.createdAt - b.createdAt);
      const victim = superseded[0] ?? [...this.entries.values()].sort((a, b) => a.createdAt - b.createdAt)[0];
      if (victim !== undefined && victim.updateId !== update.updateId) this.entries.delete(victim.updateId);
    }
    return entry;
  }

  /**
   * Rollback: marks the update and ALL its descendants (transitively, via
   * parent links) as rolled-back. Entries keep their payloads (audit trail).
   */
  rollback(updateId: string): number {
    const target = this.entries.get(updateId);
    if (target === undefined) throw new TrainingLoopError(`unknown update ${updateId}`);
    let count = 0;
    const mark = (id: string): void => {
      const entry = this.entries.get(id);
      if (entry === undefined || entry.status === 'rolled-back') return;
      entry.status = 'rolled-back';
      count += 1;
      for (const other of this.entries.values()) {
        if (other.parentUpdateId === id) mark(other.updateId);
      }
    };
    mark(updateId);
    return count;
  }

  /** Marks `updateId` superseded by `byUpdateId` (normal promotion path). */
  supersede(updateId: string, byUpdateId: string): void {
    const entry = this.entries.get(updateId);
    if (entry === undefined) throw new TrainingLoopError(`unknown update ${updateId}`);
    if (!this.entries.has(byUpdateId)) throw new TrainingLoopError(`unknown successor ${byUpdateId}`);
    entry.status = 'superseded';
    (entry as { supersededBy?: string }).supersededBy = byUpdateId;
  }

  /** The active update with the highest epoch (the current policy lineage tip). */
  activeTip(): LedgerEntry | undefined {
    const active = [...this.entries.values()].filter((e) => e.status === 'active');
    return active.sort((a, b) => b.epoch - a.epoch || b.createdAt - a.createdAt)[0];
  }

  /** All active entries, ordered by epoch. */
  activeEntries(): readonly LedgerEntry[] {
    return [...this.entries.values()].filter((e) => e.status === 'active').sort((a, b) => a.epoch - b.epoch);
  }

  /** Ancestors of an update (walk of parent links, oldest first). */
  lineage(updateId: string): readonly LedgerEntry[] {
    const chain: LedgerEntry[] = [];
    let cursor = this.entries.get(updateId);
    while (cursor !== undefined) {
      chain.unshift(cursor);
      cursor = cursor.parentUpdateId !== undefined ? this.entries.get(cursor.parentUpdateId) : undefined;
    }
    return chain;
  }

  get size(): number { return this.entries.size; }

  /** JSONL export (one line per entry, full payloads). */
  exportJsonl(): string {
    return [...this.entries.values()]
      .sort((a, b) => a.epoch - b.epoch || a.createdAt - b.createdAt)
      .map((e) => JSON.stringify(e))
      .join('\n');
  }

  /** Restores entries from a JSONL export (resume path). */
  static fromJsonl(payload: string): UpdateLedger {
    const ledger = new UpdateLedger();
    for (const line of payload.split('\n')) {
      if (line.trim().length === 0) continue;
      const entry = JSON.parse(line) as LedgerEntry;
      ledger.entries.set(entry.updateId, entry);
    }
    return ledger;
  }
}
