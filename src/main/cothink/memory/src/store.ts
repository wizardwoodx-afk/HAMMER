/**
 * The memory store: typed writes, salience-ranked recall with reinforcement on
 * use, consolidation, explicit purge with an audit log, and whole-state
 * snapshots behind an injected persistence port.
 *
 * The store is pure state plus two ports (clock and persistence). It never
 * touches the filesystem or Electron; a host supplies a port and the core
 * stays deterministic and testable.
 */

import { systemClock } from "./clock.js";
import type { Clock } from "./clock.js";
import { consolidate, mergedConfidence, mergedSalience } from "./consolidation.js";
import { ageDays, effectiveSalience, round4 } from "./decay.js";
import { MemoryError } from "./errors.js";
import { reinforcedRecord } from "./reinforcement.js";
import { contentFingerprint, tokenize } from "./similarity.js";
import {
  MEMORY_SNAPSHOT_VERSION,
  defaultConfidence,
  defaultSalience,
  defaultStabilityDays,
  isMemoryKind,
  isMemorySource,
  resolveMemoryOptions,
} from "./types.js";
import type {
  ConsolidationOutcome,
  ConsolidationReport,
  EpochMs,
  MemoryDiagnostics,
  MemoryId,
  MemoryOptions,
  MemoryPersistencePort,
  MemoryQuery,
  MemoryRecord,
  MemorySnapshot,
  MemoryWrite,
  MemoryWriteResult,
  PurgeEntry,
  RecallHit,
} from "./types.js";

/** The outcome of absorbing a write into an existing record. */
export interface AbsorbOutcome {
  readonly kept: MemoryId;
  readonly at: EpochMs;
  readonly similarity: number;
  readonly fingerprint: string;
}

/** Construction options for a store. */
export interface MemoryStoreOptions {
  readonly clock?: Clock;
  readonly persistence?: MemoryPersistencePort;
  readonly options?: Partial<MemoryOptions>;
}

/** One store per process (or per vault); all state is in the instance and its port. */
export class MemoryStore {
  private readonly records = new Map<MemoryId, MemoryRecord>();
  private readonly purgeEntries: PurgeEntry[] = [];
  private readonly clock: Clock;
  private readonly persistence?: MemoryPersistencePort;
  private readonly options: MemoryOptions;
  private writeCount = 0;
  private recallCount = 0;
  private consolidationCount = 0;
  private expirationCount = 0;

  constructor(options: MemoryStoreOptions = {}) {
    this.clock = options.clock ?? systemClock();
    this.persistence = options.persistence;
    this.options = resolveMemoryOptions(options.options);
  }

  /** Current time from the injected clock. */
  get now(): EpochMs {
    return this.clock.now();
  }

  /** The persistence port, if the host configured one. */
  get persistencePort(): MemoryPersistencePort | undefined {
    return this.persistence;
  }

  /** The resolved memory options. */
  get memoryOptions(): MemoryOptions {
    return this.options;
  }

  /** Number of stored records, all statuses. */
  get size(): number {
    return this.records.size;
  }

  // -- writes ---------------------------------------------------------------

  /**
   * Write one memory. Exact duplicates (same kind and normalized content)
   * reinforce the existing record instead of creating a second one.
   */
  write(input: MemoryWrite): MemoryWriteResult {
    this.validateWrite(input);
    const at = input.at;
    const fingerprint = contentFingerprint(input.content);
    const existing = this.findByFingerprint(input.kind, fingerprint);
    if (existing) {
      const updated = this.reinforcedByWrite(existing, input, at);
      this.records.set(updated.id, updated);
      this.writeCount++;
      return { record: updated, outcome: "reinforced" };
    }
    const id = `mem_${input.kind}_${fingerprint}`;
    if (this.records.has(id)) {
      throw new MemoryError({
        code: "memory/duplicate-id",
        message: `two different memories claimed ${id}`,
        details: { id },
      });
    }
    const record: MemoryRecord = {
      id,
      kind: input.kind,
      content: input.content.trim(),
      createdAt: at,
      updatedAt: at,
      source: input.source,
      salience: input.salience ?? defaultSalience(input.kind),
      confidence: input.confidence ?? defaultConfidence(input.source),
      stabilityDays: input.stabilityDays ?? defaultStabilityDays(input.kind),
      recallCount: 0,
      links: [...(input.links ?? [])],
      tags: [...(input.tags ?? [])],
      payload: { ...(input.payload ?? {}) },
      fingerprint,
      status: input.status ?? "active",
      mergedFrom: [],
    };
    this.records.set(id, record);
    this.writeCount++;
    return { record, outcome: "created" };
  }

  /**
   * Absorb a write into an existing record: union metadata, take the stronger
   * salience and confidence, and grow stability. This is what the pipeline
   * calls when a reconciler decided the candidate is a duplicate.
   */
  absorb(id: MemoryId, input: MemoryWrite): AbsorbOutcome {
    this.validateWrite(input);
    const existing = this.records.get(id);
    if (!existing) {
      throw new MemoryError({
        code: "memory/not-found",
        message: `no memory record ${id}`,
        details: { id },
      });
    }
    const at = input.at;
    const sim = existing.fingerprint === contentFingerprint(input.content)
      ? 1
      : jaccardSafe(existing.content, input.content);
    const record: MemoryRecord = {
      ...existing,
      content: existing.content.length >= input.content.trim().length ? existing.content : input.content.trim(),
      updatedAt: at,
      salience: mergedSalience(existing.salience, input.salience ?? defaultSalience(input.kind)),
      confidence: mergedConfidence(existing.confidence, input.confidence ?? defaultConfidence(input.source)),
      stabilityDays: Math.max(existing.stabilityDays, input.stabilityDays ?? defaultStabilityDays(input.kind)),
      links: unionIds(existing.links, input.links ?? []).filter((link) => link !== existing.id),
      tags: unionStrings(existing.tags, input.tags ?? []),
      payload: { ...existing.payload, ...(input.payload ?? {}) },
    };
    this.records.set(id, record);
    this.consolidationCount++;
    return { kept: id, at, similarity: round4(sim), fingerprint: record.fingerprint };
  }

  /** Reinforce one record by id, as a recall would. */
  reinforce(id: MemoryId, at: EpochMs = this.now): MemoryRecord {
    const existing = this.records.get(id);
    if (!existing) {
      throw new MemoryError({ code: "memory/not-found", message: `no memory record ${id}`, details: { id } });
    }
    const updated = reinforcedRecord(existing, at, this.options);
    this.records.set(id, updated);
    return updated;
  }

  /** Link two records bidirectionally. False when either id is unknown or equal. */
  link(a: MemoryId, b: MemoryId): boolean {
    if (a === b) return false;
    const ra = this.records.get(a);
    const rb = this.records.get(b);
    if (!ra || !rb) return false;
    if (!ra.links.includes(b)) this.records.set(a, { ...ra, links: [...ra.links, b] });
    if (!rb.links.includes(a)) this.records.set(b, { ...rb, links: [...rb.links, a] });
    return true;
  }

  /** Archive one record, keeping it queryable with includeArchived. */
  archive(id: MemoryId, at: EpochMs = this.now): MemoryRecord {
    const existing = this.records.get(id);
    if (!existing) {
      throw new MemoryError({ code: "memory/not-found", message: `no memory record ${id}`, details: { id } });
    }
    const archived: MemoryRecord = { ...existing, status: "archived", archivedAt: at, updatedAt: at };
    this.records.set(id, archived);
    return archived;
  }

  // -- reads ----------------------------------------------------------------

  /** One record by id. */
  get(id: MemoryId): MemoryRecord | null {
    return this.records.get(id) ?? null;
  }

  /** Whether a record exists. */
  has(id: MemoryId): boolean {
    return this.records.has(id);
  }

  /** Every record, insertion order, all statuses. */
  all(): readonly MemoryRecord[] {
    return [...this.records.values()];
  }

  /** Every active record. */
  active(): readonly MemoryRecord[] {
    return this.all().filter((record) => record.status === "active");
  }

  /** Records of one kind, optionally including archived ones. */
  byKind(kind: MemoryRecord["kind"], includeArchived = false): readonly MemoryRecord[] {
    return this.all().filter(
      (record) => record.kind === kind && (includeArchived || record.status !== "archived"),
    );
  }

  /** Records written on one local calendar day, for a day-scoped delete. */
  byDay(dayKey: string): readonly MemoryRecord[] {
    return this.all().filter((record) => dayKeyOf(record.createdAt) === dayKey);
  }

  /**
   * Recall by text with salience, recency, and coverage ranking. Recalled
   * records are reinforced: using a memory is evidence it matters.
   */
  recall(query: MemoryQuery): readonly RecallHit[] {
    const now = this.now;
    const terms = tokenize(query.text);
    const hits: RecallHit[] = [];

    for (const record of this.records.values()) {
      if (record.status !== "active" && !(query.includeArchived && record.status === "archived")) continue;
      if (query.kinds && !query.kinds.includes(record.kind)) continue;
      if (query.since !== undefined && record.createdAt < query.since) continue;
      if (query.until !== undefined && record.createdAt > query.until) continue;
      const eff = effectiveSalience(record, now, this.options);
      if (query.minSalience !== undefined && eff < query.minSalience) continue;
      const lower = record.content.toLowerCase();
      const matchedOn = terms.filter((term) => lower.includes(term));
      if (terms.length > 0 && matchedOn.length === 0) continue;
      const coverage = terms.length === 0 ? 1 : matchedOn.length / terms.length;
      const recency = 1 / (1 + ageDays(record.createdAt, now) / 30);
      const score = round4(coverage * 0.5 + eff * 0.3 + recency * 0.2);
      hits.push({ record, score, effectiveSalience: eff, matchedOn });
    }

    hits.sort((a, b) => b.score - a.score || (a.record.id < b.record.id ? -1 : 1));
    const limited = hits.slice(0, query.limit ?? this.options.maxRecallHits);

    return limited.map((hit) => {
      // Archived records can be shown on request but are never reinforced:
      // use is evidence only for memories still in circulation.
      if (hit.record.status !== "active") return hit;
      const reinforced = reinforcedRecord(hit.record, now, this.options);
      this.records.set(reinforced.id, reinforced);
      this.recallCount++;
      return {
        record: reinforced,
        score: hit.score,
        effectiveSalience: effectiveSalience(reinforced, now, this.options),
        matchedOn: hit.matchedOn,
      };
    });
  }

  // -- consolidation and purge ---------------------------------------------

  /** Run one consolidation pass over every record: dedupe, merge, expire. */
  consolidate(): ConsolidationReport {
    const report = consolidate(this.all(), this.now, this.options);
    this.records.clear();
    for (const record of report.records) this.records.set(record.id, record);
    this.consolidationCount += report.merged.length;
    this.expirationCount += report.expired.length;
    return report;
  }

  /** Explicitly remove records, logging each removal. Returns removed ids. */
  purge(ids: readonly MemoryId[], reason: string): readonly MemoryId[] {
    if (reason.trim().length === 0) {
      throw new MemoryError({ code: "memory/invalid-input", message: "a purge needs a reason", details: { ids } });
    }
    const at = this.now;
    const removed: MemoryId[] = [];
    for (const id of ids) {
      if (!this.records.has(id)) continue;
      this.records.delete(id);
      this.purgeEntries.push({ id, at, reason });
      removed.push(id);
    }
    return removed;
  }

  /** Purge every record from one local calendar day except archived survivors. */
  purgeByDay(dayKey: string, reason: string): readonly MemoryId[] {
    return this.purge(this.byDay(dayKey).map((record) => record.id), reason);
  }

  /** The audit log of explicit purges. */
  purgeLog(): readonly PurgeEntry[] {
    return [...this.purgeEntries];
  }

  /** Merge one record by id into another record in the store. */
  merge(ids: readonly MemoryId[]): readonly ConsolidationOutcome[] {
    if (ids.length < 2) {
      throw new MemoryError({ code: "memory/invalid-input", message: "a merge needs at least two ids", details: { ids } });
    }
    const subset = ids.map((id) => this.records.get(id)).filter((r): r is MemoryRecord => r !== undefined);
    if (subset.length !== ids.length) {
      throw new MemoryError({ code: "memory/not-found", message: "one of the merge targets is gone", details: { ids } });
    }
    const report = consolidate(subset, this.now, this.options);
    for (const record of report.records) this.records.set(record.id, record);
    for (const outcome of report.merged) this.records.delete(outcome.merged);
    this.consolidationCount += report.merged.length;
    this.expirationCount += report.expired.length;
    return report.merged;
  }

  // -- snapshots and persistence -------------------------------------------

  /** Whole-state snapshot for persistence or bridging. */
  snapshot(): MemorySnapshot {
    return {
      version: MEMORY_SNAPSHOT_VERSION,
      savedAt: this.now,
      records: this.all(),
      purgeLog: this.purgeLog(),
    };
  }

  /** Replace all state from a snapshot, validating it first. */
  restore(snapshot: MemorySnapshot): void {
    if (snapshot.version !== MEMORY_SNAPSHOT_VERSION) {
      throw new MemoryError({
        code: "memory/unsupported-snapshot",
        message: `snapshot version ${snapshot.version} is not supported`,
        details: { version: snapshot.version, supported: MEMORY_SNAPSHOT_VERSION },
      });
    }
    if (!Array.isArray(snapshot.records)) {
      throw new MemoryError({ code: "memory/invalid-input", message: "snapshot records must be an array" });
    }
    const next = new Map<MemoryId, MemoryRecord>();
    for (const record of snapshot.records) {
      this.validateRecord(record);
      if (next.has(record.id)) {
        throw new MemoryError({ code: "memory/duplicate-id", message: `snapshot repeats ${record.id}`, details: { id: record.id } });
      }
      next.set(record.id, record);
    }
    this.records.clear();
    for (const [id, record] of next) this.records.set(id, record);
    this.purgeEntries.length = 0;
    for (const entry of snapshot.purgeLog ?? []) this.purgeEntries.push(entry);
  }

  /** Save the whole state through the persistence port. */
  async persist(): Promise<MemorySnapshot> {
    if (!this.persistence) {
      throw new MemoryError({
        code: "memory/persistence-unavailable",
        message: "no persistence port configured",
      });
    }
    const snapshot = this.snapshot();
    try {
      await this.persistence.save(snapshot);
    } catch (cause) {
      throw new MemoryError({
        code: "memory/persistence-failed",
        message: "the persistence port failed to save memory",
        cause,
      });
    }
    return snapshot;
  }

  /** Open a store from a port: load the snapshot if one exists, else start empty. */
  static async open(port: MemoryPersistencePort, options: Omit<MemoryStoreOptions, "persistence"> = {}): Promise<MemoryStore> {
    const store = new MemoryStore({ ...options, persistence: port });
    let snapshot: MemorySnapshot | null;
    try {
      snapshot = await port.load();
    } catch (cause) {
      throw new MemoryError({
        code: "memory/persistence-failed",
        message: "the persistence port failed to load memory",
        cause,
      });
    }
    if (snapshot) store.restore(snapshot);
    return store;
  }

  // -- diagnostics ----------------------------------------------------------

  diagnostics(): MemoryDiagnostics {
    const now = this.now;
    const byKind: Record<string, number> = {};
    let active = 0;
    let quarantined = 0;
    let archived = 0;
    let salienceSum = 0;
    for (const record of this.records.values()) {
      byKind[record.kind] = (byKind[record.kind] ?? 0) + 1;
      if (record.status === "active") {
        active++;
        salienceSum += effectiveSalience(record, now, this.options);
      } else if (record.status === "quarantined") quarantined++;
      else archived++;
    }
    return {
      total: this.records.size,
      active,
      quarantined,
      archived,
      byKind,
      writes: this.writeCount,
      recalls: this.recallCount,
      consolidations: this.consolidationCount,
      expirations: this.expirationCount,
      purges: this.purgeEntries.length,
      meanEffectiveSalience: active === 0 ? 0 : round4(salienceSum / active),
    };
  }

  // -- internals ------------------------------------------------------------

  private findByFingerprint(kind: MemoryRecord["kind"], fingerprint: string): MemoryRecord | undefined {
    for (const record of this.records.values()) {
      if (record.kind === kind && record.fingerprint === fingerprint) return record;
    }
    return undefined;
  }

  private reinforcedByWrite(existing: MemoryRecord, input: MemoryWrite, at: EpochMs): MemoryRecord {
    return {
      ...existing,
      content: existing.content.length >= input.content.trim().length ? existing.content : input.content.trim(),
      updatedAt: at,
      salience: mergedSalience(existing.salience, input.salience ?? defaultSalience(input.kind)),
      confidence: mergedConfidence(existing.confidence, input.confidence ?? defaultConfidence(input.source)),
      stabilityDays: Math.max(existing.stabilityDays, input.stabilityDays ?? defaultStabilityDays(input.kind)),
      links: unionIds(existing.links, input.links ?? []).filter((link) => link !== existing.id),
      tags: unionStrings(existing.tags, input.tags ?? []),
      payload: { ...existing.payload, ...(input.payload ?? {}) },
    };
  }

  private validateWrite(input: MemoryWrite): void {
    if (typeof input.content !== "string" || input.content.trim().length === 0) {
      throw new MemoryError({ code: "memory/invalid-input", message: "memory content must be a non-empty string" });
    }
    if (!isMemoryKind(input.kind)) {
      throw new MemoryError({ code: "memory/invalid-input", message: `unknown memory kind ${String(input.kind)}`, details: { kind: input.kind } });
    }
    if (!isMemorySource(input.source)) {
      throw new MemoryError({ code: "memory/invalid-input", message: `unknown memory source ${String(input.source)}`, details: { source: input.source } });
    }
    if (!Number.isFinite(input.at)) {
      throw new MemoryError({ code: "memory/invalid-input", message: "memory timestamps must be finite epoch milliseconds" });
    }
    for (const [name, value] of [["salience", input.salience], ["confidence", input.confidence]] as const) {
      if (value !== undefined && (!Number.isFinite(value) || value < 0 || value > 1)) {
        throw new MemoryError({ code: "memory/invalid-input", message: `${name} must be within 0..1`, details: { [name]: value } });
      }
    }
    if (input.stabilityDays !== undefined && (!Number.isFinite(input.stabilityDays) || input.stabilityDays <= 0)) {
      throw new MemoryError({ code: "memory/invalid-input", message: "stabilityDays must be a positive number" });
    }
  }

  private validateRecord(record: MemoryRecord): void {
    if (typeof record !== "object" || record === null) {
      throw new MemoryError({ code: "memory/invalid-input", message: "snapshot record must be an object" });
    }
    if (typeof record.id !== "string" || record.id.length === 0) {
      throw new MemoryError({ code: "memory/invalid-input", message: "snapshot record needs an id" });
    }
    if (!isMemoryKind(record.kind)) {
      throw new MemoryError({ code: "memory/invalid-input", message: `snapshot record ${record.id} has an unknown kind`, details: { id: record.id } });
    }
    if (typeof record.content !== "string" || record.content.length === 0) {
      throw new MemoryError({ code: "memory/invalid-input", message: `snapshot record ${record.id} has no content`, details: { id: record.id } });
    }
    if (!Number.isFinite(record.createdAt) || !Number.isFinite(record.salience) || !Number.isFinite(record.confidence)) {
      throw new MemoryError({ code: "memory/invalid-input", message: `snapshot record ${record.id} has non-finite numbers`, details: { id: record.id } });
    }
    if (!Array.isArray(record.links) || !Array.isArray(record.tags) || !Array.isArray(record.mergedFrom)) {
      throw new MemoryError({ code: "memory/invalid-input", message: `snapshot record ${record.id} has malformed lists`, details: { id: record.id } });
    }
  }
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Union of id lists, order preserved, duplicates dropped. */
function unionIds(a: readonly MemoryId[], b: readonly MemoryId[]): readonly MemoryId[] {
  return [...new Set([...a, ...b])];
}

/** Union of string lists, order preserved, duplicates dropped. */
function unionStrings(a: readonly string[], b: readonly string[]): readonly string[] {
  return [...new Set([...a, ...b])];
}

/** Jaccard over tokens, tolerant of empty text. */
function jaccardSafe(a: string, b: string): number {
  const ta = tokenize(a);
  const tb = tokenize(b);
  if (ta.length === 0 || tb.length === 0) return 0;
  const setB = new Set(tb);
  const intersection = ta.filter((token) => setB.has(token)).length;
  const union = new Set([...ta, ...tb]).size;
  return union === 0 ? 0 : intersection / union;
}

/** Local calendar day key, matching the surfaces store's convention. */
export function dayKeyOf(at: EpochMs): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
