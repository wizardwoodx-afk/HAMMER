/**
 * The typed memory-surface store: kind-checked writes, confidence and
 * freshness grading on every record, reliability-ranked queries, merge on
 * write, contradiction detection with escalation, and one-tap day delete.
 * The store is pure state: snapshot and restore are whole-state.
 */

import {
  FreshnessTier,
  ReliabilityRating,
  confidence,
  freshness,
  reliabilityOf,
  stableHash,
} from "./types.js";
import type {
  Contradiction,
  EpochMs,
  MergeOutcome,
  ReliabilityValue,
  SurfaceDiagnostics,
  SurfaceHit,
  SurfaceKindSchema,
  SurfaceKindValue,
  SurfaceQuery,
  SurfaceRecord,
  SurfaceWrite,
} from "./types.js";

const DAY = 86_400_000;

export interface SurfaceStoreOptions {
  schemas?: Readonly<Record<string, SurfaceKindSchema>>;
  strategies?: Readonly<Record<string, (existing: SurfaceRecord, incoming: SurfaceRecord) => MergeOutcome | null>>;
  /** Reference time used for grading; defaults to 0 for determinism. */
  now?: EpochMs;
  limit?: number;
}

/**
 * One store per process. Every write is graded (confidence prior by source,
 * freshness half-life by kind), merged per the kind's default strategy, and
 * contradiction-checked against same-kind records.
 */
export class SurfaceStore {
  private readonly records = new Map<string, SurfaceRecord>();
  private readonly order: string[] = [];
  private readonly contradictions: Contradiction[] = [];
  private readonly schemas: Readonly<Record<string, SurfaceKindSchema>>;
  private readonly strategies: Readonly<Record<string, (existing: SurfaceRecord, incoming: SurfaceRecord) => MergeOutcome | null>>;
  private readonly now: EpochMs;
  private readonly limit: number;

  constructor(options: SurfaceStoreOptions = {}) {
    this.schemas = options.schemas ?? {};
    this.strategies = options.strategies ?? {};
    this.now = options.now ?? 0;
    this.limit = options.limit ?? 500;
  }

  // -- writes ---------------------------------------------------------------

  /** Write one record: grade it, merge per strategy, detect contradictions. */
  write(input: SurfaceWrite): SurfaceRecord {
    const schema = this.schemas[input.kind];
    const id = `surf_${stableHash(`${input.kind}|${input.statement}|${input.at}`)}`;
    const prior = schema ? (schema.priors[input.source] ?? 0.5) : 0.5;
    const conf = confidence(prior, `prior for ${input.source} on ${input.kind}`);
    const halfLife = schema?.halfLifeDays ?? 30;
    const ageDays = Math.max(0, (this.now - input.at) / DAY);
    const fresh = freshness(halfLife, ageDays, `half-life ${halfLife}d, age ${Math.round(ageDays)}d`);
    const record: SurfaceRecord = {
      id,
      kind: input.kind,
      statement: input.statement,
      source: input.source,
      at: input.at,
      confidence: conf,
      freshness: fresh,
      payload: input.payload ?? {},
      corroborates: input.corroborates ?? [],
      contradicts: [],
      quarantined: false,
      domain: input.domain ?? schema?.domain ?? "general",
      derived: input.derived ?? false,
    };

    // Find same-kind records with overlapping text. The id is
    // content-addressed, so an identical repeat is the same record: refresh it
    // in place instead of adding a second order slot (and a self-contradiction).
    if (this.records.has(id)) {
      this.records.set(id, record);
      return record;
    }
    const candidates = this.sameKindOverlaps(record);
    let outcome: MergeOutcome | null = null;
    for (const existing of candidates) {
      const strategyKey = schema?.mergeDefault ?? "newest-wins";
      const resolve = this.strategies[strategyKey];
      if (resolve) {
        outcome = resolve(existing, record);
        if (outcome) break;
      }
      // Contradiction: same kind, same-ish statement text, different payload.
      if (overlaps(existing.statement, record.statement)) {
        this.contradictions.push({
          a: existing.id,
          b: record.id,
          kind: record.kind,
          statement: `"${existing.statement}" vs "${record.statement}"`,
          resolution: schema?.contradictionPolicy === "ask-user" ? "needs-human" : "newest-won",
        });
      }
    }

    this.records.set(id, record);
    this.order.push(id);
    if (outcome) {
      // Applied after the insert: a merge can supersede the incoming record
      // itself, and quarantining it before the insert would be overwritten.
      for (const old of outcome.superseded) {
        const existing = this.records.get(old);
        if (existing !== undefined && !existing.quarantined) {
          this.records.set(old, { ...existing, quarantined: true });
        }
      }
    }
    if (this.order.length > this.limit) {
      const evicted = this.order.shift();
      if (evicted) this.records.delete(evicted);
    }
    return this.records.get(id) ?? record;
  }

  private sameKindOverlaps(record: SurfaceRecord): readonly SurfaceRecord[] {
    const out: SurfaceRecord[] = [];
    for (const id of this.order) {
      const existing = this.records.get(id);
      if (!existing || existing.kind !== record.kind) continue;
      if (overlaps(existing.statement, record.statement)) out.push(existing);
    }
    return out;
  }

  // -- queries --------------------------------------------------------------

  /** Query with reliability ranking; hits are ordered by combined score. */
  query(query: SurfaceQuery): readonly SurfaceHit[] {
    const text = query.text.toLowerCase();
    const minReliability = query.minReliability ?? ReliabilityRating.Weak;
    const floor = rankOf(minReliability);
    const hits: SurfaceHit[] = [];
    for (const id of [...this.order].reverse()) {
      const record = this.records.get(id);
      if (!record || record.quarantined) continue;
      if (query.kinds && !query.kinds.includes(record.kind)) continue;
      if (query.since !== undefined && record.at < query.since) continue;
      if (query.until !== undefined && record.at > query.until) continue;
      if (text.length > 0 && !record.statement.toLowerCase().includes(text) && !record.domain.toLowerCase().includes(text)) continue;
      const reliability = reliabilityOf(record.confidence, record.freshness);
      if (rankOf(reliability) < floor) continue;
      const score = combinedScore(record);
      hits.push({
        record,
        reliability,
        score,
        reason: `${reliability} reliability: confidence ${record.confidence.value.toFixed(2)} (${record.confidence.grade}), freshness ${record.freshness.tier}`,
      });
    }
    hits.sort((a, b) => b.score - a.score);
    return query.limit ? hits.slice(0, query.limit) : hits;
  }

  /** One record by id. */
  byId(id: string): SurfaceRecord | null {
    return this.records.get(id) ?? null;
  }

  /** All records of one kind, newest first. */
  byKind(kind: SurfaceKindValue): readonly SurfaceRecord[] {
    return this.order.slice().reverse()
      .map((id) => this.records.get(id))
      .filter((r): r is SurfaceRecord => r !== undefined && r.kind === kind && !r.quarantined);
  }

  /** Open loops that have aged past a threshold, oldest first. */
  agedOpenLoops(minAgeDays: number): readonly SurfaceRecord[] {
    const cutoff = this.now - minAgeDays * DAY;
    return this.order
      .map((id) => this.records.get(id))
      .filter((r): r is SurfaceRecord => r !== undefined && r.kind === "open-loop" && r.at <= cutoff && !r.quarantined);
  }

  /** Records from one day, for the one-tap day delete. */
  byDay(dayKey: string): readonly SurfaceRecord[] {
    return this.order
      .map((id) => this.records.get(id))
      .filter((r): r is SurfaceRecord => r !== undefined && dayKeyOf(r.at) === dayKey);
  }

  /**
   * One-tap day delete: removes a day's raw records but keeps facts marked as
   * derived, so deleting a day never destroys what was learned from it.
   */
  deleteDay(dayKey: string): readonly SurfaceRecord[] {
    const doomed = this.byDay(dayKey).filter((r) => !r.derived);
    for (const record of doomed) {
      this.records.delete(record.id);
      this.order.splice(this.order.indexOf(record.id), 1);
    }
    return doomed;
  }

  /** Clear every contradiction that involved a deleted record. */
  private pruneContradictions(): void {
    for (let i = this.contradictions.length - 1; i >= 0; i--) {
      const c = this.contradictions[i]!;
      if (!this.records.has(c.a) || !this.records.has(c.b)) this.contradictions.splice(i, 1);
    }
  }

  // -- views -----------------------------------------------------------------

  diagnostics(): SurfaceDiagnostics {
    this.pruneContradictions();
    const byKind: Record<string, number> = {};
    let oldest: EpochMs | null = null;
    for (const record of this.records.values()) {
      byKind[record.kind] = (byKind[record.kind] ?? 0) + 1;
      if (oldest === null || record.at < oldest) oldest = record.at;
    }
    return {
      records: this.records.size,
      byKind,
      quarantined: [...this.records.values()].filter((r) => r.quarantined).length,
      contradictions: this.contradictions.length,
      oldestDays: oldest === null ? 0 : Math.round((this.now - oldest) / DAY),
    };
  }

  /** All detected contradictions. */
  allContradictions(): readonly Contradiction[] {
    this.pruneContradictions();
    return [...this.contradictions];
  }

  /** Snapshot for persistence or bridging. */
  snapshot(): readonly SurfaceRecord[] {
    return this.order.map((id) => this.records.get(id)).filter((r): r is SurfaceRecord => r !== undefined);
  }

  /** Restore from a snapshot, replacing everything. */
  restore(records: readonly SurfaceRecord[]): void {
    this.records.clear();
    this.order.length = 0;
    this.contradictions.length = 0;
    for (const record of records) {
      this.records.set(record.id, record);
      this.order.push(record.id);
    }
  }
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Overlap test used for merge candidates. */
export function overlaps(a: string, b: string): boolean {
  const words = new Set(b.toLowerCase().split(/\W+/).filter((w) => w.length > 3));
  const shared = a.toLowerCase().split(/\W+/).filter((w) => w.length > 3 && words.has(w));
  return shared.length >= 2;
}

/** Combined 0..1 ordering score: confidence times freshness decay. */
export function combinedScore(record: SurfaceRecord): number {
  const freshFactor = record.freshness.tier === FreshnessTier.Expired
    ? 0.05
    : Math.max(0.1, 1 - record.freshness.consumed / 2);
  return Math.round(record.confidence.value * freshFactor * 1000) / 1000;
}

function rankOf(r: ReliabilityValue): number {
  switch (r) {
    case ReliabilityRating.Trusted: return 3;
    case ReliabilityRating.Usable: return 2;
    case ReliabilityRating.Weak: return 1;
    default: return 0;
  }
}

function dayKeyOf(at: EpochMs): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
