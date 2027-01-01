/**
 * Typed memory surfaces: the memory layer's record kinds expressed as
 * surface kind schemas, plus the bridge from a memory record to a graded
 * surface record and the reconciliation call for two memory records.
 *
 * The surface layer already owns confidence, freshness, reliability, and
 * merge strategies; this module maps memory's vocabulary onto it instead of
 * re-deriving any of that math.
 */

import {
  BUILTIN_STRATEGIES,
  SurfaceKind,
  confidence,
  freshness,
  reliabilityOf,
} from "@co-think/surfaces";
import type {
  ConfidenceScore,
  FreshnessStamp,
  KindField,
  MergeOutcome,
  ReliabilityValue,
  SurfaceKindSchema,
  SurfaceKindValue,
  SurfaceRecord,
  SurfaceSourceValue,
} from "@co-think/surfaces";
import { ageDays, effectiveSalience, round4 } from "./decay.js";
import { MEMORY_KIND_TRAITS, MEMORY_KINDS } from "./types.js";
import type { MemoryKindValue, MemoryRecord, MemorySourceValue } from "./types.js";

// ---------------------------------------------------------------------------
// Kind mapping
// ---------------------------------------------------------------------------

/** The surface kind a memory kind lands on. */
export function surfaceKindOf(kind: MemoryKindValue): SurfaceKindValue {
  switch (kind) {
    case "episode": return SurfaceKind.Episode;
    case "fact": return SurfaceKind.Fact;
    case "preference": return SurfaceKind.Preference;
    case "person": return SurfaceKind.Person;
    case "place": return SurfaceKind.Place;
    case "commitment": return SurfaceKind.Commitment;
    case "insight": return SurfaceKind.Insight;
    case "procedure": return SurfaceKind.Procedure;
  }
}

/** The surface source a memory source reads as. */
export function surfaceSourceOf(source: MemorySourceValue): SurfaceSourceValue {
  switch (source) {
    case "user-said": return "user-said";
    case "document": return "document";
    case "message": return "message";
    case "capture": return "capture";
    case "inference": return "inference";
    // Tool output is documentary evidence on a surface.
    case "tool": return "document";
  }
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

/** Shared priors; per-kind tweaks below keep the calibration honest. */
const SHARED_PRIORS: Readonly<Record<SurfaceSourceValue, number>> = {
  "user-said": 0.9,
  document: 0.8,
  calendar: 0.3,
  message: 0.75,
  capture: 0.6,
  inference: 0.4,
};

/** Per-kind override of the shared priors. */
const KIND_PRIOR_TWEAKS: Readonly<Partial<Record<MemoryKindValue, Partial<Record<SurfaceSourceValue, number>>>>> = {
  commitment: { "user-said": 0.95, inference: 0.35 },
  preference: { "user-said": 0.95, inference: 0.3 },
  procedure: { document: 0.85, inference: 0.45 },
  person: { inference: 0.45 },
  place: { inference: 0.3 },
};

/** Field schemas per memory kind, kept small and typed. */
const MEMORY_FIELDS: Readonly<Record<MemoryKindValue, readonly KindField[]>> = {
  episode: [
    { name: "occurredAt", type: "date", required: false, description: "When the episode happened." },
    { name: "participants", type: "string[]", required: false, description: "People or places involved." },
  ],
  fact: [
    { name: "subject", type: "string", required: false, description: "What the fact is about." },
    { name: "verifiedBy", type: "string", required: false, description: "How it was checked, if it was." },
  ],
  preference: [
    { name: "polarity", type: "string", required: true, description: "like or dislike." },
    { name: "scope", type: "string", required: false, description: "Where the preference applies." },
  ],
  person: [
    { name: "name", type: "string", required: false, description: "The person's name." },
    { name: "role", type: "string", required: false, description: "Relationship or role." },
  ],
  place: [
    { name: "name", type: "string", required: false, description: "The place's name." },
  ],
  commitment: [
    { name: "dueText", type: "string", required: false, description: "The due date as stated." },
    { name: "hasDueDate", type: "boolean", required: false, description: "Whether a date was named." },
  ],
  insight: [
    { name: "openQuestion", type: "boolean", required: false, description: "True when this is an unanswered question." },
    { name: "question", type: "string", required: false, description: "The question text, if any." },
  ],
  procedure: [
    { name: "steps", type: "string[]", required: true, description: "Ordered steps." },
  ],
};

/** Priors for one memory kind on a surface. */
export function priorsFor(kind: MemoryKindValue): Readonly<Record<SurfaceSourceValue, number>> {
  return { ...SHARED_PRIORS, ...(KIND_PRIOR_TWEAKS[kind] ?? {}) };
}

/** The surface schema for one memory kind. */
export function surfaceSchemaOf(kind: MemoryKindValue): SurfaceKindSchema {
  const traits = MEMORY_KIND_TRAITS[kind];
  return {
    kind: surfaceKindOf(kind),
    name: kind.charAt(0).toUpperCase() + kind.slice(1),
    domain: traits.domain,
    description: traits.description,
    fields: MEMORY_FIELDS[kind],
    priors: priorsFor(kind),
    halfLifeDays: traits.halfLifeDays,
    seasonRule: `Memory ${kind}: salience decays against a ${traits.baseStabilityDays}d stability; surface freshness uses a ${traits.halfLifeDays}d half-life.`,
    mergeDefault: kind === "commitment" ? "conservative-merge" : "evidence-weighted",
    contradictionPolicy: kind === "commitment" ? "quarantine" : "ask-user",
    seeds: [],
  };
}

/** Every memory kind's surface schema, keyed by memory kind. */
export const MEMORY_SURFACE_KINDS: Readonly<Record<MemoryKindValue, SurfaceKindSchema>> = Object.fromEntries(
  MEMORY_KINDS.map((kind) => [kind, surfaceSchemaOf(kind)]),
) as Readonly<Record<MemoryKindValue, SurfaceKindSchema>>;

/** Every memory surface schema, in registry order. */
export const MEMORY_SURFACE_KIND_LIST: readonly SurfaceKindSchema[] = MEMORY_KINDS.map((kind) => MEMORY_SURFACE_KINDS[kind]);

/** Schema for a memory kind. */
export function memorySurfaceKindFor(kind: MemoryKindValue): SurfaceKindSchema {
  return MEMORY_SURFACE_KINDS[kind];
}

// ---------------------------------------------------------------------------
// Grading bridge
// ---------------------------------------------------------------------------

/** One memory record graded on the surface scale. */
export interface GradedMemory {
  readonly surface: SurfaceRecord;
  readonly reliability: ReliabilityValue;
  readonly effectiveSalience: number;
}

/** Grade a memory record as a surface record at `now`. */
export function memoryToSurface(record: MemoryRecord, now: number): GradedMemory {
  const schema = MEMORY_SURFACE_KINDS[record.kind];
  const conf = confidence(record.confidence, `memory ${record.id} (${record.source}, ${record.recallCount} recall(s))`);
  const fresh = freshness(schema.halfLifeDays, ageDays(record.createdAt, now), schema.seasonRule);
  const surface: SurfaceRecord = {
    id: record.id,
    kind: schema.kind,
    statement: record.content,
    source: surfaceSourceOf(record.source),
    at: record.createdAt,
    confidence: conf,
    freshness: fresh,
    payload: record.payload,
    corroborates: record.links,
    contradicts: [],
    quarantined: record.status === "quarantined",
    domain: schema.domain,
    // Insights and procedures are distilled, so they survive a source-day delete.
    derived: record.kind === "insight" || record.kind === "procedure",
  };
  return {
    surface,
    reliability: reliabilityOf(conf, fresh),
    effectiveSalience: effectiveSalience(record, now),
  };
}

/** Just the confidence and freshness of a memory record. */
export function gradeMemory(record: MemoryRecord, now: number): { readonly confidence: ConfidenceScore; readonly freshness: FreshnessStamp; readonly reliability: ReliabilityValue } {
  const graded = memoryToSurface(record, now);
  return { confidence: graded.surface.confidence, freshness: graded.surface.freshness, reliability: graded.reliability };
}

/**
 * Reconcile two memory records with their kind's default surface strategy
 * (or an explicit one). Returns null when the strategy steps aside.
 */
export function reconcileMemory(
  existing: MemoryRecord,
  incoming: MemoryRecord,
  now: number,
  strategyKey?: string,
): MergeOutcome | null {
  const a = memoryToSurface(existing, now).surface;
  const b = memoryToSurface(incoming, now).surface;
  const key = strategyKey ?? MEMORY_SURFACE_KINDS[existing.kind].mergeDefault;
  const strategy = BUILTIN_STRATEGIES[key] ?? BUILTIN_STRATEGIES["newest-wins"]!;
  return strategy(a, b);
}

/** A compact health summary of a memory record set as a surface would show it. */
export interface MemorySurfaceSummary {
  readonly records: number;
  readonly byKind: Readonly<Record<string, number>>;
  readonly byReliability: Readonly<Record<string, number>>;
  readonly quarantined: number;
  readonly meanSalience: number;
}

/** Summarize memory records by kind, reliability, quarantine, and salience. */
export function memorySurfaceSummary(records: readonly MemoryRecord[], now: number): MemorySurfaceSummary {
  const byKind: Record<string, number> = {};
  const byReliability: Record<string, number> = {};
  let quarantined = 0;
  let salienceSum = 0;
  for (const record of records) {
    const graded = memoryToSurface(record, now);
    byKind[record.kind] = (byKind[record.kind] ?? 0) + 1;
    byReliability[graded.reliability] = (byReliability[graded.reliability] ?? 0) + 1;
    if (record.status === "quarantined") quarantined++;
    salienceSum += graded.effectiveSalience;
  }
  return {
    records: records.length,
    byKind,
    byReliability,
    quarantined,
    meanSalience: records.length === 0 ? 0 : round4(salienceSum / records.length),
  };
}
