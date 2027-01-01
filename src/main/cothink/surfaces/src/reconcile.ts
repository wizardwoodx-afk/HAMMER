/**
 * Built-in merge strategies the store consults when a new record overlaps an
 * existing one. Each is pure: given two records, it produces a MergeOutcome
 * or steps aside.
 */

import type { MergeOutcome, SurfaceRecord } from "./types.js";

/** Newest record wins; the old one is superseded. */
export function newestWins(existing: SurfaceRecord, incoming: SurfaceRecord): MergeOutcome | null {
  if (existing.kind !== incoming.kind) return null;
  return {
    strategy: "newest-wins",
    kept: incoming.at >= existing.at ? incoming.id : existing.id,
    superseded: incoming.at >= existing.at ? [existing.id] : [incoming.id],
    note: `newest at ${Math.max(existing.at, incoming.at)} wins; the older record is quarantined, not deleted`,
  };
}

/** Higher confidence wins regardless of age. */
export function confidenceWins(existing: SurfaceRecord, incoming: SurfaceRecord): MergeOutcome | null {
  if (existing.kind !== incoming.kind) return null;
  if (incoming.confidence.value === existing.confidence.value) return null;
  return {
    strategy: "confidence-wins",
    kept: incoming.confidence.value > existing.confidence.value ? incoming.id : existing.id,
    superseded: incoming.confidence.value > existing.confidence.value ? [existing.id] : [incoming.id],
    note: `confidence ${Math.max(existing.confidence.value, incoming.confidence.value).toFixed(2)} beats ${Math.min(existing.confidence.value, incoming.confidence.value).toFixed(2)}`,
  };
}

/** The record with more corroborations wins. */
export function corroborationWins(existing: SurfaceRecord, incoming: SurfaceRecord): MergeOutcome | null {
  if (existing.kind !== incoming.kind) return null;
  if (incoming.corroborates.length === existing.corroborates.length) return null;
  return {
    strategy: "corroboration-wins",
    kept: incoming.corroborates.length > existing.corroborates.length ? incoming.id : existing.id,
    superseded: incoming.corroborates.length > existing.corroborates.length ? [existing.id] : [incoming.id],
    note: `${Math.max(existing.corroborates.length, incoming.corroborates.length)} corroborations beat ${Math.min(existing.corroborates.length, incoming.corroborates.length)}`,
  };
}

/** Keep both as versions; nothing is superseded. */
export function splitVersions(existing: SurfaceRecord, incoming: SurfaceRecord): MergeOutcome | null {
  if (existing.kind !== incoming.kind) return null;
  return {
    strategy: "split-versions",
    kept: existing.id,
    superseded: [],
    note: "both kept as versions of one surface; queries will rank them by reliability",
  };
}

/** Incoming wins only if strictly fresher and at least as confident. */
export function conservativeMerge(existing: SurfaceRecord, incoming: SurfaceRecord): MergeOutcome | null {
  if (existing.kind !== incoming.kind) return null;
  if (incoming.at > existing.at && incoming.confidence.value >= existing.confidence.value - 0.1) {
    return newestWins(existing, incoming);
  }
  return splitVersions(existing, incoming);
}

/** Quarantine the incoming record; a human resolves it later. */
export function quarantineIncoming(existing: SurfaceRecord, incoming: SurfaceRecord): MergeOutcome | null {
  if (existing.kind !== incoming.kind) return null;
  return {
    strategy: "quarantine",
    kept: existing.id,
    superseded: [incoming.id],
    note: "incoming parked in quarantine; a human resolves it",
  };
}

/**
 * Weigh confidence against freshness: the record whose confidence survives
 * its own decay better wins. Useful where old-but-certain records should
 * beat new-but-thin ones.
 */
export function evidenceWeighted(existing: SurfaceRecord, incoming: SurfaceRecord): MergeOutcome | null {
  if (existing.kind !== incoming.kind) return null;
  const we = evidenceScoreOf(existing);
  const wi = evidenceScoreOf(incoming);
  if (Math.abs(we - wi) < 1e-3) return null;
  const incomingWins = wi > we;
  return {
    strategy: "evidence-weighted",
    kept: incomingWins ? incoming.id : existing.id,
    superseded: incomingWins ? [existing.id] : [incoming.id],
    note: `evidence ${Math.max(we, wi).toFixed(3)} beats ${Math.min(we, wi).toFixed(3)} (confidence x freshness)`,
  };
}

/** Confidence discounted by how much of the half-life was consumed. */
function evidenceScoreOf(record: SurfaceRecord): number {
  const freshFactor = Math.max(0.1, 1 - Math.min(2, record.freshness.consumed) / 2);
  return Math.round(record.confidence.value * freshFactor * 1000) / 1000;
}

/**
 * Corroboration counted at half-life weight: a record with three stale nods
 * is not stronger than one with two fresh ones. Ties step aside.
 */
export function decayedCorroboration(existing: SurfaceRecord, incoming: SurfaceRecord): MergeOutcome | null {
  if (existing.kind !== incoming.kind) return null;
  const we = effectiveCorroboration(existing);
  const wi = effectiveCorroboration(incoming);
  if (Math.abs(we - wi) < 1e-3) return null;
  const incomingWins = wi > we;
  return {
    strategy: "decayed-corroboration",
    kept: incomingWins ? incoming.id : existing.id,
    superseded: incomingWins ? [existing.id] : [incoming.id],
    note: `effective corroboration ${Math.max(we, wi).toFixed(2)} beats ${Math.min(we, wi).toFixed(2)}`,
  };
}

/** Corroboration count discounted by the record's own freshness. */
function effectiveCorroboration(record: SurfaceRecord): number {
  const freshFactor = Math.max(0.05, 1 - Math.min(2, record.freshness.consumed) / 2);
  return Math.round(record.corroborates.length * freshFactor * 100) / 100;
}

/**
 * Decisions are protected: an incoming record may only supersede a decision
 * when it is strictly more confident. Otherwise the decision stands and the
 * newcomer is kept as a version rather than quarantined.
 */
export function protectDecisions(existing: SurfaceRecord, incoming: SurfaceRecord): MergeOutcome | null {
  if (existing.kind !== incoming.kind) return null;
  if (existing.kind !== "decision") return null;
  if (incoming.confidence.value > existing.confidence.value) return newestWins(existing, incoming);
  return {
    strategy: "protect-decisions",
    kept: existing.id,
    superseded: [],
    note: `decision held (confidence ${existing.confidence.value.toFixed(2)} >= ${incoming.confidence.value.toFixed(2)}); incoming kept as a version`,
  };
}

/**
 * Promote a fresh record when it is at least as confident as the incumbent
 * within a small tolerance: freshness is evidence too.
 */
export function promoteFresh(existing: SurfaceRecord, incoming: SurfaceRecord): MergeOutcome | null {
  if (existing.kind !== incoming.kind) return null;
  const incTier = tierRankOf(incoming.freshness.tier);
  const exTier = tierRankOf(existing.freshness.tier);
  const fresher = incTier < exTier;
  if (!fresher) return null;
  if (incoming.confidence.value < existing.confidence.value - 0.05) return null;
  return {
    strategy: "promote-fresh",
    kept: incoming.id,
    superseded: [existing.id],
    note: `fresher ${incoming.freshness.tier} record promoted over ${existing.freshness.tier} at comparable confidence`,
  };
}

/** Tier order: lower is fresher. Local copy so reconcile stays import-light. */
function tierRankOf(tier: string): number {
  switch (tier) {
    case "fresh": return 0;
    case "recent": return 1;
    case "aging": return 2;
    case "stale": return 3;
    default: return 4;
  }
}

/** The built-in strategy registry. */
export const BUILTIN_STRATEGIES: Readonly<Record<string, (existing: SurfaceRecord, incoming: SurfaceRecord) => MergeOutcome | null>> = {
  "newest-wins": newestWins,
  "confidence-wins": confidenceWins,
  "corroboration-wins": corroborationWins,
  "split-versions": splitVersions,
  "conservative-merge": conservativeMerge,
  quarantine: quarantineIncoming,
  "evidence-weighted": evidenceWeighted,
  "decayed-corroboration": decayedCorroboration,
  "protect-decisions": protectDecisions,
  "promote-fresh": promoteFresh,
};
