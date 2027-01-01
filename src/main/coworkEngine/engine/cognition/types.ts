// Local contracts, math helpers and frozen defaults for the cognition module.
//
// The Result envelope re-pins the shared error channel onto DomainError. All
// algorithms in this module are pure: callers supply the clock, storage and
// identifier allocation.

import type { DomainError } from '../shared/wireErrors';
import type { Result as SharedResult } from '../shared/result';

/** Result envelope whose error channel defaults to DomainError. */
export type Result<T, E = DomainError> = SharedResult<T, E>;
export { err, ok } from '../shared/result';
export type { Err, Ok } from '../shared/result';
export { domainError, Errors } from '../shared/wireErrors';
export type { DomainError, ErrorCode } from '../shared/wireErrors';

/** A JSON-safe object. */
export type JsonObject = Record<string, unknown>;

/** Wall-clock milliseconds since the epoch. */
export type Millis = number;

/* ------------------------------------------------------------------------- */
/* Small math helpers                                                        */
/* ------------------------------------------------------------------------- */

/** Clamp into [0, 1]; non-finite input becomes zero. */
export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** Clamp into [min, max]; non-finite input collapses to min. */
export function clampRange(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return value < min ? min : value > max ? max : value;
}

/** Round to a fixed number of decimals for stable JSON values. */
export function roundTo(value: number, decimals: number = 4): number {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

/* ------------------------------------------------------------------------- */
/* Vocabularies                                                               */
/* ------------------------------------------------------------------------- */

/** The four memory kinds. */
export type CognitionNodeKind = 'episodic' | 'semantic' | 'procedural' | 'narrative';

export const COGNITION_NODE_KINDS: readonly CognitionNodeKind[] = Object.freeze([
  'episodic',
  'semantic',
  'procedural',
  'narrative',
]);

/** Lifecycle of a memory node. */
export type CognitionNodeStatus = 'active' | 'weakened' | 'archived' | 'forgotten';

export const COGNITION_NODE_STATUSES: readonly CognitionNodeStatus[] = Object.freeze([
  'active',
  'weakened',
  'archived',
  'forgotten',
]);

/** Statuses that participate in retrieval by default. */
export const LIVE_NODE_STATUSES: readonly CognitionNodeStatus[] = Object.freeze([
  'active',
  'weakened',
]);

/** True when a value names a memory kind. */
export function isCognitionNodeKind(value: unknown): value is CognitionNodeKind {
  return typeof value === 'string' && (COGNITION_NODE_KINDS as readonly string[]).includes(value);
}

/** True when a value names a node status. */
export function isCognitionNodeStatus(value: unknown): value is CognitionNodeStatus {
  return typeof value === 'string' && (COGNITION_NODE_STATUSES as readonly string[]).includes(value);
}

/** Lifecycle of a learned procedure. */
export type SkillStatus = 'candidate' | 'active' | 'mastered' | 'demoted' | 'retired';

export const SKILL_STATUSES: readonly SkillStatus[] = Object.freeze([
  'candidate',
  'active',
  'mastered',
  'demoted',
  'retired',
]);

/** The five salience signals. */
export type SalienceSignalName = 'novelty' | 'emotion' | 'recency' | 'entity' | 'goal';

export const SALIENCE_SIGNAL_NAMES: readonly SalienceSignalName[] = Object.freeze([
  'novelty',
  'emotion',
  'recency',
  'entity',
  'goal',
]);

/** Weight table for the salience blend. */
export interface SalienceWeights {
  readonly novelty: number;
  readonly emotion: number;
  readonly recency: number;
  readonly entity: number;
  readonly goal: number;
}

/** Frozen default weights (sum = 1). */
export const DEFAULT_SALIENCE_WEIGHTS: Readonly<SalienceWeights> = Object.freeze({
  novelty: 0.18,
  emotion: 0.16,
  recency: 0.22,
  entity: 0.12,
  goal: 0.32,
});

/** Compression strategies. */
export type CompressionStrategy = 'head' | 'tail' | 'extractive' | 'hierarchical';

export const COMPRESSION_STRATEGIES: readonly CompressionStrategy[] = Object.freeze([
  'head',
  'tail',
  'extractive',
  'hierarchical',
]);

/* ------------------------------------------------------------------------- */
/* Sparse vectors and document frequencies                                   */
/* ------------------------------------------------------------------------- */

/** A fixed-dimension sparse float vector with L2-normalized weights. */
export interface SparseVector {
  readonly dim: number;
  readonly entries: readonly SparseEntry[];
}

/** One nonzero bucket of a sparse vector. */
export interface SparseEntry {
  readonly index: number;
  readonly weight: number;
}

/** Minimal document-frequency surface needed for embedding. */
export interface IdfLookup {
  docFreq(token: string): number;
  totalDocs(): number;
}

/** Document-frequency table with an ingest method. */
export interface IdfTable extends IdfLookup {
  bumpDocFreq(tokens: readonly string[], docs?: number): void;
}

/** Create an in-memory document-frequency table for callers without storage. */
export function createIdfTable(): IdfTable {
  const freq = new Map<string, number>();
  let docs = 0;
  return {
    docFreq(token) {
      return freq.get(token) ?? 0;
    },
    totalDocs() {
      return docs;
    },
    bumpDocFreq(tokens, count = 1) {
      docs += Math.max(0, count);
      const unique = new Set(tokens);
      for (const token of unique) freq.set(token, (freq.get(token) ?? 0) + Math.max(0, count));
    },
  };
}

/* ------------------------------------------------------------------------- */
/* Node record                                                                */
/* ------------------------------------------------------------------------- */

/** Alternate name for the canonical memory node record used by graph helpers. */
export type MemoryNode = CognitionNode;

/** One memory node with its retention metadata. */
export interface CognitionNode {
  readonly id: string;
  readonly kind: CognitionNodeKind;
  readonly status: CognitionNodeStatus;
  readonly text: string;
  readonly salience: number;
  /** Ebbinghaus stability half-life in millis. */
  readonly stabilityMs: number;
  /** Last reinforcement (anchor for retention). */
  readonly retentionAt: Millis;
  readonly createdAt: Millis;
  readonly updatedAt: Millis;
  readonly accessCount: number;
  readonly meta: JsonObject;
}

/* ------------------------------------------------------------------------- */
/* Configuration                                                              */
/* ------------------------------------------------------------------------- */

/** Decay thresholds and stability anchors. */
export interface DecayConfig {
  readonly weakenRetention: number;
  readonly archiveRetention: number;
  readonly forgetRetention: number;
  readonly forgetArchiveAgeMs: number;
  readonly reinforceGain: number;
  readonly reinforceMaxRatio: number;
  readonly reinforceRepBonus: number;
  readonly reviewTargetRetention: number;
  readonly episodicBaseStabilityMs: number;
  readonly semanticBaseStabilityMs: number;
  readonly narrativeBaseStabilityMs: number;
  readonly proceduralBaseStabilityMs: number;
}

/** Retrieval blend weights. */
export interface RetrievalSignalWeights {
  readonly lexical: number;
  readonly recency: number;
  readonly frequency: number;
  readonly salience: number;
  readonly association: number;
}

/** Fully-defaulted module configuration. */
export interface CognitionConfig {
  readonly embedDim: number;
  readonly embedSeeds: readonly [number, number];
  readonly embedMaxTokens: number;
  readonly salienceWeights: Readonly<SalienceWeights>;
  readonly salienceRecencyHalfLifeMs: number;
  readonly decay: Readonly<DecayConfig>;
  readonly retrievalWeights: Readonly<RetrievalSignalWeights>;
  /** Temporal window in which two memories can form an association edge. */
  readonly associationTemporalWindowMs: number;
  /** Minimum token Jaccard for a co-occurrence edge. */
  readonly associationCooccurMinSimilarity: number;
  /** Shared entity count required for an entity edge. */
  readonly associationEntityMinShared: number;
  /** Edge cap per node. */
  readonly associationMaxPerNode: number;
  readonly wilsonZ: number;
  readonly skillPromoteObservations: number;
  readonly skillPromoteConfidence: number;
  readonly skillMasterObservations: number;
  readonly skillMasterConfidence: number;
  readonly skillDemoteObservations: number;
  readonly skillDemoteSuccessRate: number;
  readonly compressionDefaultBudget: number;
  readonly maxQueryLength: number;
}

/** Partial overrides accepted by mergeCognitionConfig. */
export interface CognitionConfigPatch {
  readonly embedDim?: number;
  readonly embedSeeds?: readonly [number, number];
  readonly embedMaxTokens?: number;
  readonly salienceWeights?: Partial<SalienceWeights>;
  readonly salienceRecencyHalfLifeMs?: number;
  readonly decay?: Partial<DecayConfig>;
  readonly retrievalWeights?: Partial<RetrievalSignalWeights>;
  readonly associationTemporalWindowMs?: number;
  readonly associationCooccurMinSimilarity?: number;
  readonly associationEntityMinShared?: number;
  readonly associationMaxPerNode?: number;
  readonly wilsonZ?: number;
  readonly skillPromoteObservations?: number;
  readonly skillPromoteConfidence?: number;
  readonly skillMasterObservations?: number;
  readonly skillMasterConfidence?: number;
  readonly skillDemoteObservations?: number;
  readonly skillDemoteSuccessRate?: number;
  readonly compressionDefaultBudget?: number;
  readonly maxQueryLength?: number;
}

/** Frozen production defaults. */
export const DEFAULT_COGNITION_CONFIG: Readonly<CognitionConfig> = Object.freeze({
  embedDim: 256,
  embedSeeds: Object.freeze([0x811c9dc5, 0x9747b28c]) as readonly [number, number],
  embedMaxTokens: 512,
  salienceWeights: DEFAULT_SALIENCE_WEIGHTS,
  salienceRecencyHalfLifeMs: 6 * 60 * 60 * 1000,
  decay: Object.freeze({
    weakenRetention: 0.45,
    archiveRetention: 0.18,
    forgetRetention: 0.05,
    forgetArchiveAgeMs: 30 * 86_400_000,
    reinforceGain: 0.6,
    reinforceMaxRatio: 4,
    reinforceRepBonus: 0.05,
    reviewTargetRetention: 0.7,
    episodicBaseStabilityMs: 3 * 86_400_000,
    semanticBaseStabilityMs: 30 * 86_400_000,
    narrativeBaseStabilityMs: 45 * 86_400_000,
    proceduralBaseStabilityMs: 60 * 86_400_000,
  }),
  retrievalWeights: Object.freeze({
    lexical: 0.34,
    recency: 0.16,
    frequency: 0.12,
    salience: 0.2,
    association: 0.18,
  }),
  associationTemporalWindowMs: 5 * 60_000,
  associationCooccurMinSimilarity: 0.18,
  associationEntityMinShared: 1,
  associationMaxPerNode: 24,
  wilsonZ: 1.96,
  skillPromoteObservations: 5,
  skillPromoteConfidence: 0.75,
  skillMasterObservations: 10,
  skillMasterConfidence: 0.9,
  skillDemoteObservations: 5,
  skillDemoteSuccessRate: 0.4,
  compressionDefaultBudget: 512,
  maxQueryLength: 512,
});

function num(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

/** Apply a partial patch to the defaults, keeping nested groups shallow. */
export function mergeCognitionConfig(patch: CognitionConfigPatch = {}): CognitionConfig {
  const base = DEFAULT_COGNITION_CONFIG;
  return Object.freeze({
    embedDim: Math.max(2, Math.floor(num(patch.embedDim, base.embedDim, 2, 4096))),
    embedSeeds: patch.embedSeeds ?? base.embedSeeds,
    embedMaxTokens: Math.max(1, Math.floor(num(patch.embedMaxTokens, base.embedMaxTokens, 1, 100_000))),
    salienceWeights: Object.freeze({ ...base.salienceWeights, ...patch.salienceWeights }),
    salienceRecencyHalfLifeMs: num(
      patch.salienceRecencyHalfLifeMs,
      base.salienceRecencyHalfLifeMs,
      1,
      86_400_000 * 365,
    ),
    decay: Object.freeze({ ...base.decay, ...patch.decay }),
    retrievalWeights: Object.freeze({ ...base.retrievalWeights, ...patch.retrievalWeights }),
    associationTemporalWindowMs: num(
      patch.associationTemporalWindowMs,
      base.associationTemporalWindowMs,
      1,
      86_400_000,
    ),
    associationCooccurMinSimilarity: num(
      patch.associationCooccurMinSimilarity,
      base.associationCooccurMinSimilarity,
      0,
      1,
    ),
    associationEntityMinShared: Math.floor(num(patch.associationEntityMinShared, base.associationEntityMinShared, 1, 100)),
    associationMaxPerNode: Math.floor(num(patch.associationMaxPerNode, base.associationMaxPerNode, 1, 1000)),
    wilsonZ: num(patch.wilsonZ, base.wilsonZ, 0, 10),
    skillPromoteObservations: Math.floor(num(patch.skillPromoteObservations, base.skillPromoteObservations, 1, 1000)),
    skillPromoteConfidence: num(patch.skillPromoteConfidence, base.skillPromoteConfidence, 0, 1),
    skillMasterObservations: Math.floor(num(patch.skillMasterObservations, base.skillMasterObservations, 1, 1000)),
    skillMasterConfidence: num(patch.skillMasterConfidence, base.skillMasterConfidence, 0, 1),
    skillDemoteObservations: Math.floor(num(patch.skillDemoteObservations, base.skillDemoteObservations, 1, 1000)),
    skillDemoteSuccessRate: num(patch.skillDemoteSuccessRate, base.skillDemoteSuccessRate, 0, 1),
    compressionDefaultBudget: Math.floor(num(patch.compressionDefaultBudget, base.compressionDefaultBudget, 8, 100_000)),
    maxQueryLength: Math.floor(num(patch.maxQueryLength, base.maxQueryLength, 16, 100_000)),
  });
}

/** Base stability for a memory kind, in millis. */
export function baseStabilityMs(kind: CognitionNodeKind, config: CognitionConfig): number {
  switch (kind) {
    case 'episodic':
      return config.decay.episodicBaseStabilityMs;
    case 'semantic':
      return config.decay.semanticBaseStabilityMs;
    case 'procedural':
      return config.decay.proceduralBaseStabilityMs;
    case 'narrative':
      return config.decay.narrativeBaseStabilityMs;
  }
}
