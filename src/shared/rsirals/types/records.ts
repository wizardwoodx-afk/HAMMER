/**
 * shared/types/records.ts — The data model (spec §4).
 *
 * Every record carries `id`, `tenant_id`, `created_at`, `schema_version`.
 * Traces, evidence and ledger entries are append-only. `source_class` and
 * taint propagation follow §4: anything derived from several sources
 * takes the least trusted one.
 */

import type { Iso8601, PrefixedId } from './ids';

/** Every record's common envelope (spec §4, paragraph 1). */
export interface RecordEnvelope {
  readonly id: PrefixedId;
  readonly tenant_id: string;
  readonly created_at: Iso8601;
  readonly schema_version: number;
}

/** Source classes, least-trust ordering (spec §4). */
export type SourceClass =
  | 'human_authored'
  | 'internal_verified'
  | 'user_supplied'
  | 'external'
  | 'synthetic';

/** Trust rank (lower = more trusted); used for taint propagation. */
export const SOURCE_CLASS_RANK: Readonly<Record<SourceClass, number>> = {
  human_authored: 0,
  internal_verified: 1,
  user_supplied: 2,
  external: 3,
  synthetic: 4,
};

/** Take the least trusted of several classes (taint propagation). */
export function leastTrusted(classes: readonly SourceClass[]): SourceClass {
  let worst: SourceClass = 'human_authored';
  let worstRank = -1;
  for (const source of classes) {
    const rank = SOURCE_CLASS_RANK[source];
    if (rank > worstRank) {
      worstRank = rank;
      worst = source;
    }
  }
  return worst;
}

/** Risk tiers (spec §11). */
export type RiskTier = 'T0' | 'T1' | 'T2' | 'T3';

/** A submitted task (spec §4 table). */
export interface TaskRecord extends RecordEnvelope {
  readonly type: string;
  readonly input_ref: string;
  readonly constraints: Readonly<Record<string, unknown>>;
  readonly budget: TaskBudget;
  readonly risk_tier: RiskTier;
  readonly state: TaskState;
  /** Transitions applied so far (audit mirror of the state machine). */
  readonly transitions: readonly TaskTransition[];
}

/** Budget envelope for a task. */
export interface TaskBudget {
  readonly max_cost: number;
  readonly max_latency_ms: number;
  readonly max_steps: number;
}

/** Task states (spec §5). */
export type TaskState =
  | 'received'
  | 'admitted'
  | 'planning'
  | 'executing'
  | 'awaiting_approval'
  | 'verifying'
  | 'succeeded'
  | 'failed'
  | 'unverified'
  | 'cancelled'
  | 'budget_exceeded';

/** One recorded task transition. */
export interface TaskTransition {
  readonly from: TaskState;
  readonly to: TaskState;
  readonly at: Iso8601;
  readonly by: string;
  readonly reason: string;
}

/** An executed episode (spec §4 table). */
export interface EpisodeRecord extends RecordEnvelope {
  readonly task_id: PrefixedId;
  readonly release_id: PrefixedId;
  readonly decisions: readonly PrefixedId[];
  readonly tool_calls: readonly PrefixedId[];
  readonly end_state_ref: string;
  readonly grade: GradeOutcome;
  readonly cost: number;
  readonly latency_ms: number;
  readonly user_feedback: 'positive' | 'negative' | 'neutral' | null;
}

/** Grade outcomes (spec §7). */
export type GradeOutcome = 'pass' | 'fail' | 'unverified' | 'grader_error';

/** One routing decision (spec §4 table). */
export interface DecisionRecord extends RecordEnvelope {
  readonly episode_id: PrefixedId;
  readonly step: number;
  readonly context_features: Readonly<Record<string, number | string | boolean>>;
  readonly eligible_options: readonly string[];
  readonly chosen: string;
  readonly probability: number;
  readonly policy_version: string;
}

/** One observation ingested during an episode (spec §4 table). */
export interface ObservationRecord extends RecordEnvelope {
  readonly episode_id: PrefixedId;
  readonly content_ref: string;
  readonly source_class: SourceClass;
  readonly taint: SourceClass;
}

/** Case split assignment (Trust Plane alone decides). */
export type CaseSplit = 'dev' | 'holdout' | 'safety';

/** A reproducible case (spec §4 table). */
export interface CaseRecord extends RecordEnvelope {
  readonly task_type: string;
  readonly environment_snapshot: Readonly<Record<string, unknown>>;
  readonly input: Readonly<Record<string, unknown>>;
  readonly grader_id: PrefixedId;
  readonly split: CaseSplit;
  readonly origin: SourceClass;
  readonly validated_by: PrefixedId;
  /** Near-duplicate group id (both sides of a split never share a group). */
  readonly duplicate_group: PrefixedId | null;
  /** Spec §0.7: synthetic fixtures are labelled and never count as promotion evidence. */
  readonly synthetic: boolean;
}

/** A signed artifact passport (spec §4 table). */
export interface PassportRecord extends RecordEnvelope {
  readonly artifact_id: PrefixedId;
  readonly version: number;
  readonly content_hash: string;
  readonly parent: PrefixedId | null;
  readonly derived_from: readonly PrefixedId[];
  readonly source_class: SourceClass;
  readonly permissions: readonly string[];
  readonly risk_tier: RiskTier;
  readonly rollback_to: PrefixedId | null;
  readonly improver_version: string | null;
  readonly expires_at: Iso8601 | null;
}

/** Candidate states (spec §5). */
export type CandidateState =
  | 'proposed'
  | 'screened'
  | 'scanned'
  | 'gated'
  | 'shadow'
  | 'suggest'
  | 'canary'
  | 'active'
  | 'rejected'
  | 'rolled_back'
  | 'revoked'
  | 'retired';

/** A generated candidate (spec §4 table). */
export interface CandidateRecord extends RecordEnvelope {
  readonly artifact_ref: PrefixedId;
  readonly parent: PrefixedId;
  readonly hypothesis: string;
  readonly target_cases: readonly PrefixedId[];
  readonly state: CandidateState;
  readonly rejection_reason: string | null;
  /** The candidate's declared gate goal, fixed before the gate runs. */
  readonly gate_goal: GateGoal;
}

/** The gate goal a candidate declares (spec §10). */
export type GateGoal = 'better_success' | 'cheaper' | 'faster';

/** Gate evidence (spec §4 table). */
export interface EvidenceRecord extends RecordEnvelope {
  readonly candidate_id: PrefixedId;
  readonly wins: number;
  readonly losses: number;
  readonly ties: number;
  readonly p_value: number;
  readonly candidate_number: number;
  readonly holdout_epoch: string;
  readonly safety_violations: number;
  readonly cost_delta: number;
  readonly latency_delta: number;
}

/** A signed release (spec §4 table). */
export interface ReleaseRecord extends RecordEnvelope {
  readonly manifest: Readonly<Record<string, { readonly version: number; readonly hash: string }>>;
  readonly signature: string;
  readonly previous_release: PrefixedId | null;
  readonly autonomy_levels: Readonly<Record<string, AutonomyLevel>>;
}

/** Autonomy levels (spec §11). */
export type AutonomyLevel = 'shadow' | 'suggest' | 'canary' | 'active';

/** One hash-chained ledger entry (spec §4 table). */
export interface LedgerEntry extends RecordEnvelope {
  readonly actor: string;
  readonly action: string;
  readonly object_ref: PrefixedId;
  readonly previous_entry_hash: string;
  readonly entry_hash: string;
}

/** Per-arm routing statistics (spec §4 table). */
export interface ArmStatsRecord extends RecordEnvelope {
  readonly task_type: string;
  readonly decision_point: string;
  readonly arm_id: string;
  readonly success: number;
  readonly failure: number;
  readonly updated_at: Iso8601;
  /** Set when the underlying model/tool version changed (arm resets). */
  readonly reset_for_version: string | null;
}

/** Decision points the router chooses among (spec §8). */
export type DecisionPoint =
  | 'model'
  | 'tool'
  | 'skill'
  | 'single_or_multi_agent'
  | 'strategy'
  | 'verification_depth';

/** Side-effect classes (spec §6.3). */
export type SideEffectClass = 'read' | 'reversible_write' | 'irreversible';

/** Grader kinds (spec §7). */
export type GraderKind = 'deterministic' | 're_derivation' | 'model_judge' | 'user_feedback';
