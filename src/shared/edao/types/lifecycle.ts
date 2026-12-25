/**
 * shared/types/lifecycle.ts — Ephemeral lifecycle contracts (capability 5).
 */

import type { Iso8601, PrefixedId } from './ids';

/** The lifecycle state machine. */
export type LifecycleState =
  | 'provisioning'
  | 'active'
  | 'idle'
  | 'hibernating'
  | 'draining'
  | 'terminated'
  | 'failed'
  | 'evicted';

/** Legal transitions (from → to). Anything else is a violation. */
export interface LifecycleTransition {
  readonly from: LifecycleState;
  readonly to: LifecycleState;
  readonly reason: 'activate' | 'idle_timeout' | 'activity' | 'hibernate' | 'awaken' | 'drain'
    | 'ttl_expired' | 'evict' | 'terminate' | 'crash' | 'restore' | 'cancel';
}

/** A recorded transition (audit trail). */
export interface LifecycleEventRecord {
  readonly recordId: PrefixedId;
  readonly agentId: PrefixedId;
  readonly from: LifecycleState;
  readonly to: LifecycleState;
  readonly reason: string;
  readonly at: Iso8601;
  readonly by: 'reaper' | 'agent' | 'operator' | 'orchestrator' | 'clock' | 'system';
}

/** One named lifecycle policy (templates reference by key). */
export interface LifecyclePolicy {
  readonly policyId: string;
  readonly description: string;
  readonly maxLifetimeMs: number;
  readonly idleAfterMs: number;
  readonly hibernateAfterMs: number;
  readonly awakenable: boolean;
  readonly drainGraceMs: number;
  readonly tombstoneRetentionMs: number;
  readonly keepCheckpoint: boolean;
}

/** A hibernation checkpoint: the agent's restorable state snapshot. */
export interface Checkpoint {
  readonly checkpointId: PrefixedId;
  readonly agentId: PrefixedId;
  readonly at: Iso8601;
  readonly state: Readonly<Record<string, string>>;
  readonly countersSnapshot: Readonly<Record<string, number>>;
  readonly stateHash: string;
}

/** What remains after an agent dies. */
export interface Tombstone {
  readonly tombstoneId: PrefixedId;
  readonly agentId: PrefixedId;
  readonly displayName: string;
  readonly templateSlug: string;
  readonly rootId: PrefixedId;
  readonly depth: number;
  readonly finalState: LifecycleState;
  readonly reason: string;
  readonly bornAt: Iso8601;
  readonly diedAt: Iso8601;
  readonly livedMs: number;
  readonly counters: Readonly<Record<string, number>>;
  readonly orphanedChildren: readonly PrefixedId[];
  readonly purgedAt: Iso8601 | null;
}

/** Reaper sweep configuration. */
export interface ReaperPolicy {
  readonly sweepIntervalMs: number;
  readonly maxActionsPerSweep: number;
  readonly order: 'oldest_first' | 'highest_cost' | 'deepest_first';
}

/** Result of one reaper sweep. */
export interface ReaperSweepResult {
  readonly sweptAt: Iso8601;
  readonly examined: number;
  readonly idled: number;
  readonly hibernated: number;
  readonly expired: number;
  readonly evicted: number;
  readonly terminated: number;
  readonly tombstonesPurged: number;
  readonly actions: readonly PrefixedId[];
}

/** Aggregate lifecycle metrics for the dashboard. */
export interface LifecycleMetrics {
  readonly byState: Readonly<Record<LifecycleState, number>>;
  readonly bornToday: number;
  readonly diedToday: number;
  readonly averageLifetimeMs: number;
  readonly hibernatingCount: number;
  readonly tombstoneCount: number;
  readonly oldestActiveAt: Iso8601 | null;
}
