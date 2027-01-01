/**
 * Consolidation: merge, dedupe, and expire.
 *
 * Near-duplicate memories are merged into the stronger record (salience
 * first, then confidence, then recency, then id) rather than deleted; the
 * absorbed ids are kept in `mergedFrom` and the surviving record's links,
 * tags, and payload are unioned. Expiry is archival, never deletion: a record
 * whose effective salience has decayed to the floor is marked archived with a
 * timestamp, and only an explicit purge removes it.
 */

import { effectiveSalience, expiryCandidates, round4 } from "./decay.js";
import { similarity } from "./similarity.js";
import { resolveMemoryOptions } from "./types.js";
import type {
  ConsolidationOutcome,
  ConsolidationReport,
  EpochMs,
  MemoryId,
  MemoryOptions,
  MemoryRecord,
} from "./types.js";

/** Union of two id lists, order preserved, duplicates dropped. */
function unionIds(a: readonly MemoryId[], b: readonly MemoryId[]): readonly MemoryId[] {
  const seen = new Set<MemoryId>();
  const out: MemoryId[] = [];
  for (const id of [...a, ...b]) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Union of two string lists, order preserved, duplicates dropped. */
function unionStrings(a: readonly string[], b: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of [...a, ...b]) {
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/** Max of two optional timestamps. */
function latestOf(a: EpochMs | undefined, b: EpochMs | undefined): EpochMs | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.max(a, b);
}

/**
 * Which record survives a merge: higher effective salience, then higher
 * confidence, then newer, then lexicographically smaller id. The comparison
 * is total, so merges are deterministic.
 */
export function survivorOf(a: MemoryRecord, b: MemoryRecord, now: EpochMs, options?: Partial<MemoryOptions>): MemoryRecord {
  const sa = effectiveSalience(a, now, options);
  const sb = effectiveSalience(b, now, options);
  if (Math.abs(sa - sb) > 1e-9) return sa > sb ? a : b;
  if (Math.abs(a.confidence - b.confidence) > 1e-9) return a.confidence > b.confidence ? a : b;
  if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt ? a : b;
  return a.id <= b.id ? a : b;
}

/** The merged record's salience: the stronger base plus a small merge bonus. */
export function mergedSalience(a: number, b: number): number {
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  return round4(Math.min(1, hi + (1 - hi) * lo * 0.25));
}

/** The merged record's confidence: the stronger value plus a damped corroboration. */
export function mergedConfidence(a: number, b: number): number {
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  return round4(Math.min(0.995, hi + (1 - hi) * lo * 0.5));
}

/**
 * Merge two records when they are exact or near duplicates. Returns the
 * surviving record and the outcome, or null when they are different enough
 * that merging would destroy information.
 */
export function mergePair(
  a: MemoryRecord,
  b: MemoryRecord,
  now: EpochMs,
  options?: Partial<MemoryOptions>,
): { readonly record: MemoryRecord; readonly outcome: ConsolidationOutcome } | null {
  if (a.id === b.id || a.kind !== b.kind) return null;
  const opts = resolveMemoryOptions(options);
  const exact = a.fingerprint === b.fingerprint;
  const sim = exact ? 1 : similarity(a.content, b.content);
  if (!exact && sim < opts.consolidationSimilarity) return null;

  const kept = survivorOf(a, b, now, opts);
  const merged = kept.id === a.id ? b : a;
  const record: MemoryRecord = {
    ...kept,
    content: kept.content.length >= merged.content.length ? kept.content : merged.content,
    createdAt: Math.min(kept.createdAt, merged.createdAt),
    updatedAt: now,
    salience: mergedSalience(kept.salience, merged.salience),
    confidence: mergedConfidence(kept.confidence, merged.confidence),
    stabilityDays: Math.max(kept.stabilityDays, merged.stabilityDays),
    recallCount: kept.recallCount + merged.recallCount,
    lastRecalledAt: latestOf(kept.lastRecalledAt, merged.lastRecalledAt),
    links: unionIds(kept.links, merged.links).filter((id) => id !== kept.id && id !== merged.id),
    tags: unionStrings(kept.tags, merged.tags),
    payload: { ...merged.payload, ...kept.payload },
    status: kept.status === "archived" && merged.status !== "archived" ? merged.status : kept.status,
    mergedFrom: unionIds(kept.mergedFrom, [...merged.mergedFrom, merged.id]),
  };
  return {
    record,
    outcome: {
      kept: record.id,
      merged: merged.id,
      at: now,
      similarity: round4(sim),
      reason: exact ? "duplicate" : "near-duplicate",
    },
  };
}

/** Dedupe exact fingerprints, merging each group into its survivor. */
export function dedupe(
  records: readonly MemoryRecord[],
  now: EpochMs,
  options?: Partial<MemoryOptions>,
): { readonly records: readonly MemoryRecord[]; readonly outcomes: readonly ConsolidationOutcome[] } {
  const groups = new Map<string, MemoryRecord[]>();
  for (const record of records) {
    const group = groups.get(record.fingerprint);
    if (group) group.push(record);
    else groups.set(record.fingerprint, [record]);
  }

  const removed = new Set<MemoryId>();
  const updated = new Map<MemoryId, MemoryRecord>();
  const outcomes: ConsolidationOutcome[] = [];

  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // Deterministic processing order; the survivor is re-chosen each merge.
    const ordered = [...group].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    let survivor = ordered[0]!;
    for (const other of ordered.slice(1)) {
      if (removed.has(other.id)) continue;
      const result = mergePair(survivor, other, now, options);
      if (!result) continue;
      survivor = result.record;
      removed.add(result.outcome.merged);
      updated.set(survivor.id, survivor);
      outcomes.push(result.outcome);
    }
  }

  const next: MemoryRecord[] = [];
  for (const record of records) {
    if (removed.has(record.id)) continue;
    next.push(updated.get(record.id) ?? record);
  }
  return { records: next, outcomes };
}

/**
 * Pairwise near-duplicate sweep. Records are compared in id order; a merge
 * removes the absorbed record immediately so later pairs see the survivor.
 */
export function mergeSimilar(
  records: readonly MemoryRecord[],
  now: EpochMs,
  options?: Partial<MemoryOptions>,
): { readonly records: readonly MemoryRecord[]; readonly outcomes: readonly ConsolidationOutcome[] } {
  const byId = new Map<MemoryId, MemoryRecord>();
  for (const record of records) byId.set(record.id, record);
  const order = [...byId.keys()].sort();
  const outcomes: ConsolidationOutcome[] = [];

  for (let i = 0; i < order.length; i++) {
    for (let j = i + 1; j < order.length; j++) {
      const a = byId.get(order[i]!);
      const b = byId.get(order[j]!);
      if (!a || !b || a.id === b.id) continue;
      const result = mergePair(a, b, now, options);
      if (!result) continue;
      byId.delete(result.outcome.merged);
      byId.set(result.record.id, result.record);
      outcomes.push(result.outcome);
      // The survivor may now be either id; keep the outer slot pointing at it.
      if (result.record.id !== order[i]) order[i] = result.record.id;
    }
  }

  const next: MemoryRecord[] = [];
  for (const record of records) {
    const current = byId.get(record.id);
    if (current) next.push(current);
  }
  return { records: next, outcomes };
}

/** Archive records that have decayed to the expiry floor. */
export function expire(
  records: readonly MemoryRecord[],
  now: EpochMs,
  options?: Partial<MemoryOptions>,
): { readonly records: readonly MemoryRecord[]; readonly expired: readonly MemoryId[] } {
  const doomed = new Set(expiryCandidates(records, now, options).map((record) => record.id));
  if (doomed.size === 0) return { records, expired: [] };
  const next = records.map((record) =>
    doomed.has(record.id)
      ? { ...record, status: "archived" as const, archivedAt: now, updatedAt: now }
      : record,
  );
  return { records: next, expired: [...doomed].sort() };
}

/**
 * One full consolidation pass: exact dedupe, then near-duplicate merge, then
 * expiry. Deterministic over the input order and the injected time.
 */
export function consolidate(
  records: readonly MemoryRecord[],
  now: EpochMs,
  options?: Partial<MemoryOptions>,
): ConsolidationReport {
  const active = records.filter((record) => record.status === "active");
  if (active.length === 0) return { records, merged: [], expired: [] };
  const deduped = dedupe(active, now, options);
  const merged = mergeSimilar(deduped.records, now, options);
  const expired = expire(merged.records, now, options);
  // Keep non-active records (quarantined, archived) exactly where they were:
  // consolidation never silently resolves a record awaiting review.
  const byId = new Map(expired.records.map((record) => [record.id, record]));
  const ordered: MemoryRecord[] = [];
  for (const record of records) {
    if (record.status !== "active") {
      ordered.push(record);
      continue;
    }
    const next = byId.get(record.id);
    if (next) {
      ordered.push(next);
      byId.delete(record.id);
    }
  }
  return {
    records: ordered,
    merged: [...deduped.outcomes, ...merged.outcomes],
    expired: expired.expired,
  };
}
