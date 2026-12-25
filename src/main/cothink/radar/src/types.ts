/** Types for the opportunity and constraint radar: sources, finds, and ranking. */

/** Milliseconds since the UNIX epoch. */
export type EpochMs = number;

export type SourceId = string;
export type FindId = string;

/** What a sweep looks for. */
export const SweepIntent = {
  Opportunity: 'opportunity',
  Constraint: 'constraint',
  Both: 'both',
} as const;

export type SweepIntentValue = (typeof SweepIntent)[keyof typeof SweepIntent];

/** A source the host consults and reports back about. */
export interface RadarSource {
  readonly id: SourceId;
  readonly name: string;
  readonly description: string;
  /** How often the source is worth sweeping, in minutes. */
  readonly cadenceMin: number;
  readonly yields: readonly string[];
  /** What the source cannot see, stated so it is not over-trusted. */
  readonly blindSpots: readonly string[];
  readonly example: string;
}

/** One find reported from a source. */
export interface RadarFind {
  readonly id: FindId;
  readonly sourceId: SourceId;
  readonly at: EpochMs;
  readonly kind: 'opportunity' | 'constraint';
  readonly title: string;
  readonly detail: string;
  /** Expected value, 0..1: how much it matters if it lands. */
  readonly expectedValue: number;
  /** Energy cost, 0..1: how much acting on it costs. */
  readonly energyCost: number;
  /** Deadline, if any. */
  readonly windowClosesAt?: EpochMs;
  /** Which goals this find aligns with. */
  readonly alignsWith: readonly string[];
}

/** One ranked entry in the surfacing queue. */
export interface SurfacingEntry {
  readonly find: RadarFind;
  readonly rank: number;
  readonly reason: string;
}

/** One sweep's report. The radar returns this; it never acts on a find. */
export interface SweepReport {
  readonly at: EpochMs;
  readonly intent: SweepIntentValue;
  readonly consulted: readonly SourceId[];
  readonly finds: readonly RadarFind[];
  readonly deduped: number;
  readonly ranked: readonly SurfacingEntry[];
  readonly surfaced: readonly SurfacingEntry[];
  readonly held: readonly SurfacingEntry[];
}

/** Weight knobs for a ranking profile. */
export interface RankProfile {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly valueWeight: number;
  readonly costWeight: number;
  readonly urgencyWeight: number;
  readonly alignmentWeight: number;
  /** How many finds may surface per sweep. */
  readonly surfaceBudget: number;
}

/** Counts over the sweeps held. */
export interface RadarDiagnostics {
  readonly sources: number;
  readonly sweeps: number;
  readonly finds: number;
  readonly deduped: number;
  readonly surfaced: number;
  readonly held: number;
}

/** Stable string hash for find ids. */
export function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
