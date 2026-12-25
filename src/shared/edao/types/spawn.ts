/**
 * shared/types/spawn.ts — Spawn requests, grants and the recursive plane
 * contracts (capabilities 2 and 4).
 */

import type { Iso8601, PrefixedId } from './ids';
import type { AgentSpec, SpawnPolicy } from './agent';

/** Who asked for the spawn. */
export type SpawnOrigin =
  | { readonly kind: 'task'; readonly taskId: PrefixedId; readonly subtaskId: PrefixedId | null }
  | { readonly kind: 'trigger'; readonly triggerId: PrefixedId; readonly fireId: PrefixedId }
  | { readonly kind: 'agent'; readonly parentAgentId: PrefixedId }
  | { readonly kind: 'operator'; readonly operatorId: string }
  | { readonly kind: 'system'; readonly component: string };

/** A request to create one agent. */
export interface SpawnRequest {
  readonly requestId: PrefixedId;
  readonly origin: SpawnOrigin;
  readonly spec: AgentSpec;
  readonly mission: SpawnMission;
  readonly requestedSpawnPolicy: SpawnPolicy;
  readonly requestedAt: Iso8601;
  readonly priority: 'P0' | 'P1' | 'P2' | 'P3';
  readonly tenantId: string;
  readonly correlationId: PrefixedId | null;
}

/** The mission handed to the spawned agent. */
export interface SpawnMission {
  readonly instruction: string;
  readonly context: Readonly<Record<string, string>>;
  readonly successCriteria: readonly string[];
}

/** Why a spawn request was denied. */
export type SpawnDenialReason =
  | 'depth_exceeded'
  | 'fanout_exceeded'
  | 'descendant_quota_exceeded'
  | 'global_quota_exceeded'
  | 'template_not_spawnable'
  | 'child_template_forbidden'
  | 'budget_insufficient'
  | 'ancestor_cycle'
  | 'duplicate_signature'
  | 'lifecycle_capacity'
  | 'invalid_spec'
  | 'tenant_cap';

/** Structured denial. */
export interface SpawnDenial {
  readonly reason: SpawnDenialReason;
  readonly detail: string;
  readonly policySnapshot: Readonly<Record<string, number | string>>;
}

/** A granted spawn, ready for realization. */
export interface SpawnGrant {
  readonly grantId: PrefixedId;
  readonly request: SpawnRequest;
  readonly parentAgentId: PrefixedId | null;
  readonly effectivePolicy: SpawnPolicy;
  readonly childTokenBudget: number;
  readonly childCostBudget: number;
  readonly grantedAt: Iso8601;
  readonly realizeBy: Iso8601;
}

/** Union result of the recursion guard. */
export type SpawnDecision =
  | { readonly ok: true; readonly grant: SpawnGrant }
  | { readonly ok: false; readonly denial: SpawnDenial };

/** One edge in the spawn forest (audit record). */
export interface SpawnEdge {
  readonly edgeId: PrefixedId;
  readonly parentAgentId: PrefixedId | null;
  readonly childAgentId: PrefixedId;
  readonly grantId: PrefixedId | null;
  readonly at: Iso8601;
  readonly depth: number;
}

/** Platform-wide recursion ceilings. */
export interface RecursionPolicy {
  readonly maxDepth: number;
  readonly maxFanout: number;
  readonly maxDescendantsPerRoot: number;
  readonly maxConcurrentAgents: number;
  readonly maxSpawnsPerMinute: number;
  readonly cycleSignatureThreshold: number;
  readonly mode: 'permissive' | 'standard' | 'strict';
}

/** A detected spawn cycle (same signature chain). */
export interface CycleDetectionRecord {
  readonly recordId: PrefixedId;
  readonly rootId: PrefixedId;
  readonly signatures: readonly string[];
  readonly threshold: number;
  readonly detectedAt: Iso8601;
  readonly terminatedAgentIds: readonly PrefixedId[];
}
