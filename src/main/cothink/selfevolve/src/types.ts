/**
 * Vocabulary for bounded self-evolution: the dimensions a system may tune,
 * the hard bounds that contain them, reversible change proposals, and the
 * weekly review cycle. Nothing here may exceed its bounds; the bounds are
 * the whole point.
 */

/** Milliseconds since the UNIX epoch. */
export type EpochMs = number;
export type DimensionId = string;
export type ChangeId = string;

/** A dimension the system may tune inside a safe range. */
export interface EvolutionDimension {
  readonly id: DimensionId;
  readonly name: string;
  readonly description: string;
  /** Proposals outside this range are refused. */
  readonly safeRange: { readonly lo: number; readonly hi: number };
  /** Current value, always inside the safe range. */
  readonly current: number;
  /** How many changes per week this dimension allows. */
  readonly rateLimitPerWeek: number;
  /** What moves when this dimension changes. */
  readonly affects: readonly string[];
  /** How to measure whether the change helped. */
  readonly assayMetric: string;
  /** What returning to the previous value restores. */
  readonly rollbackNote: string;
}

/** Hard bounds for the whole loop, set by the owner of the system. */
export interface EvolutionBounds {
  /** Max changes enacted per week across all dimensions. */
  readonly maxChangesPerWeek: number;
  /** Dimensions frozen entirely. */
  readonly frozenDimensions: readonly string[];
  /** Require a weekly review before a proposal is enacted. */
  readonly requireWeeklyReview: boolean;
  /** Changes must be reversible; irreversible edits are refused. */
  readonly reversibleOnly: boolean;
}

export const DEFAULT_EVOLUTION_BOUNDS: EvolutionBounds = {
  maxChangesPerWeek: 3,
  frozenDimensions: [],
  requireWeeklyReview: true,
  reversibleOnly: true,
};

/** One proposed change. */
export interface ChangeProposal {
  readonly id: ChangeId;
  readonly dimensionId: DimensionId;
  readonly from: number;
  readonly to: number;
  readonly hypothesis: string;
  readonly expectedEffect: string;
  readonly assayWindowDays: number;
  readonly createdAt: EpochMs;
  readonly status: 'draft' | 'queued' | 'enacted' | 'reverted' | 'rejected';
  readonly reversible: boolean;
}

/** The result of validating a proposal against every bound. */
export interface ProposalCheck {
  readonly ok: boolean;
  readonly refusals: readonly string[];
}

/** A review item for the weekly cycle. */
export interface ReviewItem {
  readonly proposal: ChangeProposal;
  readonly evidence: readonly string[];
  readonly recommendation: 'keep' | 'revert' | 'extend-window';
  readonly reason: string;
}

/** The L0-L5 ladder. */
export const EvolutionLevel = {
  L0Manual: 'L0-manual',
  L1Suggest: 'L1-suggest',
  L2SuggestWithRationale: 'L2-suggest-with-rationale',
  L3EnactAfterReview: 'L3-enact-after-review',
  L4EnactSmallAuto: 'L4-enact-small-auto',
  L5BoundedSelfRevision: 'L5-bounded-self-revision',
} as const;

export type EvolutionLevelValue = (typeof EvolutionLevel)[keyof typeof EvolutionLevel];

/** What a level permits. */
export function levelPermits(level: EvolutionLevelValue): { propose: boolean; enact: boolean; autoEnact: boolean } {
  switch (level) {
    case 'L0-manual':
      return { propose: false, enact: false, autoEnact: false };
    case 'L1-suggest':
    case 'L2-suggest-with-rationale':
      return { propose: true, enact: false, autoEnact: false };
    case 'L3-enact-after-review':
      return { propose: true, enact: true, autoEnact: false };
    case 'L4-enact-small-auto':
    case 'L5-bounded-self-revision':
      return { propose: true, enact: true, autoEnact: true };
    default:
      return { propose: false, enact: false, autoEnact: false };
  }
}

/** Diagnostics for the loop. */
export interface EvolutionDiagnostics {
  readonly dimensions: number;
  readonly frozen: number;
  readonly proposals: number;
  readonly enacted: number;
  readonly reverted: number;
  readonly rejectionRate: number;
}

/** Stable, dependency-free string hash used for engine-local ids. */
export function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
