/**
 * Value vocabulary for the typed memory-surface layer: records for facts,
 * decisions, open loops, and the other surface kinds, each carrying a
 * confidence score and a freshness stamp. Callers query surfaces with
 * reliability ratings instead of raw notes.
 */

import { sha256HexUtf8 } from "@co-think/contracts";

/** Milliseconds since the UNIX epoch. */
export type EpochMs = number;

/** Short deterministic fragment used for locally generated ids. */
export function stableHash(input: string): string {
  return sha256HexUtf8(input).slice(0, 12);
}

// ---------------------------------------------------------------------------
// Identifiers and kinds
// ---------------------------------------------------------------------------

export type SurfaceId = string;
export type SurfaceKey = string;

/** The typed surface kinds the layer understands. */
export const SurfaceKind = {
  Decision: "decision",
  Fact: "fact",
  OpenLoop: "open-loop",
  ProjectState: "project-state",
  Preference: "preference",
  Commitment: "commitment",
  Deadline: "deadline",
  Risk: "risk",
  Lesson: "lesson",
  Owner: "owner",
  Budget: "budget",
  HealthNote: "health-note",
  RelationshipNote: "relationship-note",
  Logistics: "logistics",
  Plan: "plan",
  Measurement: "measurement",
  Idea: "idea",
  Question: "question",
  Tradeoff: "tradeoff",
  Milestone: "milestone",
  Constraint: "constraint",
  Availability: "availability",
  Habit: "habit",
  Purchase: "purchase",
  // Memory-record kinds: the persistent memory layer's own record types also
  // live on surfaces, so a recalled memory and a stated fact share one query
  // path.
  Episode: "episode",
  Person: "person",
  Place: "place",
  Insight: "insight",
  Procedure: "procedure",
} as const;

export type SurfaceKindValue = (typeof SurfaceKind)[keyof typeof SurfaceKind];

/** Whether a string names a known surface kind. */
export function isSurfaceKind(value: unknown): value is SurfaceKindValue {
  return typeof value === "string" && (Object.values(SurfaceKind) as readonly string[]).includes(value);
}

/** Where a record came from; feeds the confidence prior. */
export const SurfaceSource = {
  UserSaid: "user-said",
  Document: "document",
  Calendar: "calendar",
  Message: "message",
  Capture: "capture",
  Inference: "inference",
} as const;

export type SurfaceSourceValue = (typeof SurfaceSource)[keyof typeof SurfaceSource];

// ---------------------------------------------------------------------------
// Confidence
// ---------------------------------------------------------------------------

/** Confidence in a record, 0..1, with a letter grade. */
export interface ConfidenceScore {
  readonly value: number;
  readonly grade: "A" | "B" | "C" | "D" | "E";
  readonly basis: string;
}

/** Letter grade for a 0..1 confidence value. */
export function confidenceGrade(value: number): "A" | "B" | "C" | "D" | "E" {
  if (value >= 0.9) return "A";
  if (value >= 0.75) return "B";
  if (value >= 0.55) return "C";
  if (value >= 0.35) return "D";
  return "E";
}

/** Build a ConfidenceScore with its grade. */
export function confidence(value: number, basis: string): ConfidenceScore {
  return { value: Math.max(0, Math.min(1, value)), grade: confidenceGrade(value), basis };
}

// ---------------------------------------------------------------------------
// Freshness
// ---------------------------------------------------------------------------

/** Staleness tiers. */
export const FreshnessTier = {
  Fresh: "fresh",
  Recent: "recent",
  Aging: "aging",
  Stale: "stale",
  Expired: "expired",
} as const;

export type FreshnessTierValue = (typeof FreshnessTier)[keyof typeof FreshnessTier];

/** Recency stamp for a record. */
export interface FreshnessStamp {
  readonly tier: FreshnessTierValue;
  readonly consumed: number;
  readonly halfLifeDays: number;
  readonly basis: string;
}

/** Tier for a consumed fraction of the half-life. */
export function freshnessTier(consumed: number): FreshnessTierValue {
  if (consumed < 0.25) return FreshnessTier.Fresh;
  if (consumed < 0.5) return FreshnessTier.Recent;
  if (consumed < 1) return FreshnessTier.Aging;
  if (consumed < 2) return FreshnessTier.Stale;
  return FreshnessTier.Expired;
}

/** Build a FreshnessStamp from a half-life and an age. */
export function freshness(halfLifeDays: number, ageDays: number, basis: string): FreshnessStamp {
  const consumed = halfLifeDays > 0 ? ageDays / halfLifeDays : 0;
  return { tier: freshnessTier(consumed), consumed: Math.round(consumed * 100) / 100, halfLifeDays, basis };
}

// ---------------------------------------------------------------------------
// Reliability
// ---------------------------------------------------------------------------

/** How reliable a hit is when a caller queries. */
export const ReliabilityRating = {
  Trusted: "trusted",
  Usable: "usable",
  Weak: "weak",
  Quarantined: "quarantined",
} as const;

export type ReliabilityValue = (typeof ReliabilityRating)[keyof typeof ReliabilityRating];

/** Combine confidence and freshness into a reliability rating. */
export function reliabilityOf(conf: ConfidenceScore, fresh: FreshnessStamp): ReliabilityValue {
  if (conf.grade === "E" || fresh.tier === FreshnessTier.Expired) return ReliabilityRating.Quarantined;
  if (conf.value >= 0.75 && (fresh.tier === FreshnessTier.Fresh || fresh.tier === FreshnessTier.Recent)) {
    return ReliabilityRating.Trusted;
  }
  if (conf.value >= 0.5 && fresh.consumed < 1.5) return ReliabilityRating.Usable;
  return ReliabilityRating.Weak;
}

/** Alias used by hosts that import the rating set as `Reliability`. */
export const Reliability = ReliabilityRating;

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

/** One typed record on a surface. */
export interface SurfaceRecord {
  readonly id: SurfaceId;
  readonly kind: SurfaceKindValue;
  readonly statement: string;
  readonly source: SurfaceSourceValue;
  readonly at: EpochMs;
  readonly confidence: ConfidenceScore;
  readonly freshness: FreshnessStamp;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly corroborates: readonly SurfaceId[];
  readonly contradicts: readonly SurfaceId[];
  readonly quarantined: boolean;
  readonly domain: string;
  /** Derived facts survive a one-tap day delete. */
  readonly derived?: boolean;
}

/** A record being written, before the store grades it. */
export interface SurfaceWrite {
  readonly kind: SurfaceKindValue;
  readonly statement: string;
  readonly source: SurfaceSourceValue;
  readonly at: EpochMs;
  readonly payload?: Readonly<Record<string, unknown>>;
  readonly domain?: string;
  readonly corroborates?: readonly SurfaceId[];
  /** Mark a distilled fact that must outlive its source day. */
  readonly derived?: boolean;
}

// ---------------------------------------------------------------------------
// Queries and hits
// ---------------------------------------------------------------------------

/** A query against the store. */
export interface SurfaceQuery {
  readonly text: string;
  readonly kinds?: readonly SurfaceKindValue[];
  readonly since?: EpochMs;
  readonly until?: EpochMs;
  readonly minReliability?: ReliabilityValue;
  readonly limit?: number;
}

/** One query result with its reliability. */
export interface SurfaceHit {
  readonly record: SurfaceRecord;
  readonly reliability: ReliabilityValue;
  readonly score: number;
  readonly reason: string;
}

// ---------------------------------------------------------------------------
// Contradictions and merges
// ---------------------------------------------------------------------------

/** A detected contradiction between two records. */
export interface Contradiction {
  readonly a: SurfaceId;
  readonly b: SurfaceId;
  readonly kind: SurfaceKindValue;
  readonly statement: string;
  readonly resolution: "newest-won" | "confidence-won" | "corroboration-won" | "split" | "quarantined" | "needs-human";
}

/** The outcome of a merge attempt. */
export interface MergeOutcome {
  readonly strategy: string;
  readonly kept: SurfaceId;
  readonly superseded: readonly SurfaceId[];
  readonly note: string;
}

// ---------------------------------------------------------------------------
// Kind schemas
// ---------------------------------------------------------------------------

/** One field in a kind's schema. */
export interface KindField {
  readonly name: string;
  readonly type: "string" | "number" | "boolean" | "string[]" | "date" | "record";
  readonly required: boolean;
  readonly description: string;
}

/** The schema and rules for one surface kind. */
export interface SurfaceKindSchema {
  readonly kind: SurfaceKindValue;
  readonly name: string;
  readonly domain: string;
  readonly description: string;
  readonly fields: readonly KindField[];
  /** Confidence prior by source class. */
  readonly priors: Readonly<Record<SurfaceSourceValue, number>>;
  /** Freshness half-life in days. */
  readonly halfLifeDays: number;
  readonly seasonRule: string;
  readonly mergeDefault: string;
  readonly contradictionPolicy: "newest-wins" | "confidence-wins" | "ask-user" | "quarantine" | "split-versions";
  readonly seeds: readonly SurfaceWrite[];
}

/** Reconciliation strategy contract. */
export interface ReconcileStrategy {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly whenToUse: string;
  readonly resolve: (existing: SurfaceRecord, incoming: SurfaceRecord) => MergeOutcome | null;
}

// ---------------------------------------------------------------------------
// Store diagnostics
// ---------------------------------------------------------------------------

export interface SurfaceDiagnostics {
  readonly records: number;
  readonly byKind: Readonly<Record<string, number>>;
  readonly quarantined: number;
  readonly contradictions: number;
  readonly oldestDays: number;
}
