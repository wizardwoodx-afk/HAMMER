/**
 * Vocabulary for the persistent memory core: typed memory records, the
 * writes and queries over them, and the options that tune decay,
 * reinforcement, and consolidation.
 *
 * Everything here is data and constants. Behavior lives in decay.ts,
 * reinforcement.ts, consolidation.ts, processors.ts, pipeline.ts and
 * store.ts; storage lives behind the persistence port in store.ts.
 */

/** Milliseconds since the UNIX epoch. */
export type EpochMs = number;

/** Stable identifier of one memory record. */
export type MemoryId = string;

// ---------------------------------------------------------------------------
// Kinds and sources
// ---------------------------------------------------------------------------

/** The record kinds persistent memory holds. */
export const MemoryKind = {
  Episode: "episode",
  Fact: "fact",
  Preference: "preference",
  Person: "person",
  Place: "place",
  Commitment: "commitment",
  Insight: "insight",
  Procedure: "procedure",
} as const;

export type MemoryKindValue = (typeof MemoryKind)[keyof typeof MemoryKind];

/** Every kind, in registry order. */
export const MEMORY_KINDS: readonly MemoryKindValue[] = Object.values(MemoryKind);

/** Whether a value names a memory kind. */
export function isMemoryKind(value: unknown): value is MemoryKindValue {
  return typeof value === "string" && (MEMORY_KINDS as readonly string[]).includes(value);
}

/** Where a memory came from. */
export const MemorySource = {
  UserSaid: "user-said",
  Document: "document",
  Message: "message",
  Capture: "capture",
  Inference: "inference",
  Tool: "tool",
} as const;

export type MemorySourceValue = (typeof MemorySource)[keyof typeof MemorySource];

/** Every source, in registry order. */
export const MEMORY_SOURCES: readonly MemorySourceValue[] = Object.values(MemorySource);

/** Whether a value names a memory source. */
export function isMemorySource(value: unknown): value is MemorySourceValue {
  return typeof value === "string" && (MEMORY_SOURCES as readonly string[]).includes(value);
}

/** Lifecycle of a record: active, parked for review, or archived by expiry. */
export const MemoryStatus = {
  Active: "active",
  Quarantined: "quarantined",
  Archived: "archived",
} as const;

export type MemoryStatusValue = (typeof MemoryStatus)[keyof typeof MemoryStatus];

// ---------------------------------------------------------------------------
// Kind traits
// ---------------------------------------------------------------------------

/** One kind's decay and salience personality. */
export interface MemoryKindTraits {
  readonly kind: MemoryKindValue;
  readonly description: string;
  readonly domain: string;
  /** Salience a fresh record of this kind starts with. */
  readonly baseSalience: number;
  /** Decay stability in days: after this long, salience halves. */
  readonly baseStabilityDays: number;
  /** Freshness half-life used when bridging to a typed surface. */
  readonly halfLifeDays: number;
}

/** The trait table, one entry per kind. */
export const MEMORY_KIND_TRAITS: Readonly<Record<MemoryKindValue, MemoryKindTraits>> = {
  episode: {
    kind: "episode",
    description: "Something that happened, in the user's own story.",
    domain: "personal",
    baseSalience: 0.4,
    baseStabilityDays: 14,
    halfLifeDays: 21,
  },
  fact: {
    kind: "fact",
    description: "Something stated as true about the world, the user, or their context.",
    domain: "general",
    baseSalience: 0.6,
    baseStabilityDays: 60,
    halfLifeDays: 120,
  },
  preference: {
    kind: "preference",
    description: "A stated like, dislike, or standing taste.",
    domain: "personal",
    baseSalience: 0.8,
    baseStabilityDays: 120,
    halfLifeDays: 240,
  },
  person: {
    kind: "person",
    description: "Someone the user knows, with the context they appeared in.",
    domain: "social",
    baseSalience: 0.7,
    baseStabilityDays: 150,
    halfLifeDays: 300,
  },
  place: {
    kind: "place",
    description: "A location that matters to the user's life.",
    domain: "personal",
    baseSalience: 0.5,
    baseStabilityDays: 90,
    halfLifeDays: 180,
  },
  commitment: {
    kind: "commitment",
    description: "Something the user promised to do, with any due date.",
    domain: "general",
    baseSalience: 0.9,
    baseStabilityDays: 21,
    halfLifeDays: 45,
  },
  insight: {
    kind: "insight",
    description: "A conclusion drawn from experience; may hold an open question.",
    domain: "general",
    baseSalience: 0.65,
    baseStabilityDays: 60,
    halfLifeDays: 120,
  },
  procedure: {
    kind: "procedure",
    description: "How to do something, kept as ordered steps.",
    domain: "general",
    baseSalience: 0.75,
    baseStabilityDays: 90,
    halfLifeDays: 180,
  },
};

/** Traits for a kind. */
export function traitsOf(kind: MemoryKindValue): MemoryKindTraits {
  return MEMORY_KIND_TRAITS[kind];
}

/** Starting salience for a kind. */
export function defaultSalience(kind: MemoryKindValue): number {
  return MEMORY_KIND_TRAITS[kind].baseSalience;
}

/** Starting stability for a kind, in days. */
export function defaultStabilityDays(kind: MemoryKindValue): number {
  return MEMORY_KIND_TRAITS[kind].baseStabilityDays;
}

/** Starting confidence for a source. */
export function defaultConfidence(source: MemorySourceValue): number {
  switch (source) {
    case MemorySource.UserSaid: return 0.9;
    case MemorySource.Document: return 0.8;
    case MemorySource.Tool: return 0.8;
    case MemorySource.Message: return 0.75;
    case MemorySource.Capture: return 0.6;
    case MemorySource.Inference: return 0.4;
    default: return 0.5;
  }
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

/** One stored memory. Immutable: every change produces a new record. */
export interface MemoryRecord {
  readonly id: MemoryId;
  readonly kind: MemoryKindValue;
  readonly content: string;
  /** When the memory was first written. */
  readonly createdAt: EpochMs;
  /** When the memory last changed (reinforcement, merge, archive). */
  readonly updatedAt: EpochMs;
  readonly source: MemorySourceValue;
  /** Base salience 0..1, before decay. Reinforcement raises it. */
  readonly salience: number;
  /** Confidence 0..1 in the content's truth. */
  readonly confidence: number;
  /** Decay resistance in days: larger means the memory fades slower. */
  readonly stabilityDays: number;
  /** How many times the memory has been recalled and reinforced. */
  readonly recallCount: number;
  readonly lastRecalledAt?: EpochMs;
  /** Ids of related records. */
  readonly links: readonly MemoryId[];
  readonly tags: readonly string[];
  readonly payload: Readonly<Record<string, unknown>>;
  /** Normalized-content digest; equal fingerprints are exact duplicates. */
  readonly fingerprint: string;
  readonly status: MemoryStatusValue;
  /** Ids this record absorbed during consolidation. */
  readonly mergedFrom: readonly MemoryId[];
  readonly archivedAt?: EpochMs;
}

/** A write into memory, before the store grades it. */
export interface MemoryWrite {
  readonly kind: MemoryKindValue;
  readonly content: string;
  readonly source: MemorySourceValue;
  readonly at: EpochMs;
  readonly salience?: number;
  readonly confidence?: number;
  readonly stabilityDays?: number;
  readonly links?: readonly MemoryId[];
  readonly tags?: readonly string[];
  readonly payload?: Readonly<Record<string, unknown>>;
  readonly status?: MemoryStatusValue;
}

/** The outcome of one write: a new record, or reinforcement of an existing one. */
export interface MemoryWriteResult {
  readonly record: MemoryRecord;
  readonly outcome: "created" | "reinforced";
}

// ---------------------------------------------------------------------------
// Queries and recall
// ---------------------------------------------------------------------------

/** A recall query. Empty text matches everything the filters allow. */
export interface MemoryQuery {
  readonly text: string;
  readonly kinds?: readonly MemoryKindValue[];
  readonly since?: EpochMs;
  readonly until?: EpochMs;
  /** Minimum effective salience after decay. */
  readonly minSalience?: number;
  readonly limit?: number;
  /** Include archived records (default false). */
  readonly includeArchived?: boolean;
}

/** One recall hit with the evidence behind its rank. */
export interface RecallHit {
  readonly record: MemoryRecord;
  readonly score: number;
  /** Effective salience at recall time, after decay. */
  readonly effectiveSalience: number;
  readonly matchedOn: readonly string[];
}

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

/** Tuning for decay, reinforcement, and consolidation. */
export interface MemoryOptions {
  /** Decay stability for kinds without a trait entry, in days. */
  readonly fallbackStabilityDays: number;
  /** Hard floor salience can decay to: memories fade, they do not vanish. */
  readonly salienceFloor: number;
  /** Salience gained per recall, as a fraction of the remaining headroom. */
  readonly recallReinforcement: number;
  /** Stability gained per recall, in days. */
  readonly stabilityGrowthDays: number;
  /** Stability ceiling, in days. */
  readonly maxStabilityDays: number;
  /** Recall count beyond which reinforcement stops counting in review ladders. */
  readonly maxReinforcedRecalls: number;
  /** Token-overlap threshold above which two records consolidate. */
  readonly consolidationSimilarity: number;
  /** Effective salience at or below which a record expires into the archive. */
  readonly expiryFloor: number;
  /** Maximum hits one recall returns. */
  readonly maxRecallHits: number;
}

/** Defaults: slow decay for durable kinds, fast reinforcement, conservative merges. */
export const DEFAULT_MEMORY_OPTIONS: MemoryOptions = {
  fallbackStabilityDays: 30,
  salienceFloor: 0.02,
  recallReinforcement: 0.08,
  stabilityGrowthDays: 7,
  maxStabilityDays: 365,
  maxReinforcedRecalls: 20,
  consolidationSimilarity: 0.86,
  expiryFloor: 0.05,
  maxRecallHits: 24,
};

/** Fill missing options with defaults. */
export function resolveMemoryOptions(options: Partial<MemoryOptions> | undefined): MemoryOptions {
  return { ...DEFAULT_MEMORY_OPTIONS, ...(options ?? {}) };
}

// ---------------------------------------------------------------------------
// Consolidation and diagnostics
// ---------------------------------------------------------------------------

/** One merge performed by consolidation. */
export interface ConsolidationOutcome {
  readonly kept: MemoryId;
  readonly merged: MemoryId;
  readonly at: EpochMs;
  readonly similarity: number;
  readonly reason: "duplicate" | "near-duplicate";
}

/** The result of one consolidation pass. */
export interface ConsolidationReport {
  readonly records: readonly MemoryRecord[];
  readonly merged: readonly ConsolidationOutcome[];
  readonly expired: readonly MemoryId[];
}

/** One explicit purge, kept for audit. */
export interface PurgeEntry {
  readonly id: MemoryId;
  readonly at: EpochMs;
  readonly reason: string;
}

/** Diagnostics over the whole store. */
export interface MemoryDiagnostics {
  readonly total: number;
  readonly active: number;
  readonly quarantined: number;
  readonly archived: number;
  readonly byKind: Readonly<Record<string, number>>;
  readonly writes: number;
  readonly recalls: number;
  readonly consolidations: number;
  readonly expirations: number;
  readonly purges: number;
  /** Mean effective salience of active records at the current clock time. */
  readonly meanEffectiveSalience: number;
}

// ---------------------------------------------------------------------------
// Snapshots and persistence
// ---------------------------------------------------------------------------

/** Serialized store state. Storage backends round-trip exactly this shape. */
export interface MemorySnapshot {
  readonly version: number;
  readonly savedAt: EpochMs;
  readonly records: readonly MemoryRecord[];
  readonly purgeLog: readonly PurgeEntry[];
}

/** The current snapshot format version. */
export const MEMORY_SNAPSHOT_VERSION = 1;

/**
 * Storage port. The memory core never touches the filesystem: a host supplies
 * this port (a file store, a database, the app's memory engine) and the core
 * stays pure and testable.
 */
export interface MemoryPersistencePort {
  load(): Promise<MemorySnapshot | null>;
  save(snapshot: MemorySnapshot): Promise<void>;
}

// ---------------------------------------------------------------------------
// Pipeline vocabulary
// ---------------------------------------------------------------------------

/** The stages of the memory pipeline, in execution order. */
export const MemoryStage = {
  Extract: "extract",
  Score: "score",
  Reconcile: "reconcile",
} as const;

export type MemoryStageValue = (typeof MemoryStage)[keyof typeof MemoryStage];

/** Raw material entering the pipeline. */
export interface MemoryInput {
  readonly text: string;
  readonly at: EpochMs;
  readonly source: MemorySourceValue;
  readonly tags?: readonly string[];
  readonly payload?: Readonly<Record<string, unknown>>;
}

/** What a reconciler decided should happen to a candidate. */
export const CandidateDecision = {
  Create: "create",
  Merge: "merge",
  Quarantine: "quarantine",
} as const;

export type CandidateDecisionValue = (typeof CandidateDecision)[keyof typeof CandidateDecision];

/** A candidate record moving through the pipeline. */
export interface MemoryCandidate {
  readonly kind: MemoryKindValue;
  readonly content: string;
  readonly at: EpochMs;
  readonly source: MemorySourceValue;
  readonly salience: number;
  readonly confidence: number;
  readonly stabilityDays: number;
  readonly links: readonly MemoryId[];
  readonly tags: readonly string[];
  readonly payload: Readonly<Record<string, unknown>>;
  /** Id of the extractor that produced it. */
  readonly origin: string;
  readonly decision: CandidateDecisionValue;
  /** Target record when decision is merge. */
  readonly mergeInto?: MemoryId;
  /** Why each stage did what it did, oldest first. */
  readonly notes: readonly string[];
}
