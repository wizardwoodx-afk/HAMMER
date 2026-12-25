/**
 * lifecycle/reaper.ts — The reaper: pure sweep planning (capability 5).
 *
 * The reaper is the platform's death-and-sleep department. Every sweep
 * is a two-phase affair, and this module owns the PURE first phase:
 *
 * 1. {@link computeSweepPlan} examines immutable snapshots of the live
 *    fleet and produces a {@link SweepPlan} — an ordered, capped list
 *    of {@link PlannedAction}s plus a tombstone purge list. No clock
 *    reads, no bus calls, no state mutation: the same input plan always
 *    yields the same output plan.
 * 2. The lifecycle service (see `index.ts`) APPLIES the plan through
 *    the transition machine, checkpoints before hibernation, records
 *    tombstones on terminal arrivals, and accounts the results into a
 *    `ReaperSweepResult`.
 *
 * Per-agent classification runs in a FIXED precedence order — drain
 * deadline beats TTL, TTL beats idle, idle beats eviction, eviction
 * beats hibernation — and every threshold is boundary-INCLUSIVE: an
 * agent goes idle AT exactly `idleAfterMs` of silence and dies AT
 * exactly `maxLifetimeMs` of age.
 *
 * Fairness: `maxActionsPerSweep` caps the actions one sweep may take;
 * candidates beyond the cap are counted per kind in `skipped` and stay
 * eligible for the next sweep (the recurring `reaper:sweep` clock
 * timer keeps the cadence honest).
 */

import type {
  AgentCounters,
  AgentInstance,
  Iso8601,
  LifecyclePolicy,
  LifecycleState,
  PrefixedId,
  ReaperPolicy,
} from '../types';
import { isLifecycleState } from './machine';
import { DEFAULT_POLICY_KEY } from './policies';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** The platform-default reaper policy (sweep every sim-minute, ≤ 8 actions). */
export const DEFAULT_REAPER_POLICY: ReaperPolicy = {
  sweepIntervalMs: 60_000,
  maxActionsPerSweep: 8,
  order: 'oldest_first',
};

/** Smallest sane sweep cadence (sub-second reapers are busy-loops). */
export const MIN_SWEEP_INTERVAL_MS = 1_000;

/** Every sweep must be allowed to act at least once. */
export const MIN_ACTIONS_PER_SWEEP = 1;

/** Validation errors for a reaper policy. */
export interface ReaperPolicyError {
  readonly field: string;
  readonly message: string;
}

/** Result of {@link validateReaperPolicy}. */
export type ReaperPolicyValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly errors: readonly ReaperPolicyError[] };

/** Structural validation of a reaper policy at service construction. */
export function validateReaperPolicy(policy: ReaperPolicy): ReaperPolicyValidation {
  const errors: ReaperPolicyError[] = [];
  if (typeof policy.sweepIntervalMs !== 'number' || !Number.isInteger(policy.sweepIntervalMs)
    || policy.sweepIntervalMs < MIN_SWEEP_INTERVAL_MS) {
    errors.push({
      field: 'sweepIntervalMs',
      message: `sweepIntervalMs must be an integer ≥ ${MIN_SWEEP_INTERVAL_MS}`,
    });
  }
  if (typeof policy.maxActionsPerSweep !== 'number' || !Number.isInteger(policy.maxActionsPerSweep)
    || policy.maxActionsPerSweep < MIN_ACTIONS_PER_SWEEP) {
    errors.push({
      field: 'maxActionsPerSweep',
      message: `maxActionsPerSweep must be an integer ≥ ${MIN_ACTIONS_PER_SWEEP}`,
    });
  }
  if (policy.order !== 'oldest_first' && policy.order !== 'highest_cost' && policy.order !== 'deepest_first') {
    errors.push({
      field: 'order',
      message: `order must be one of oldest_first | highest_cost | deepest_first (got '${String(policy.order)}')`,
    });
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------

/** One immutable fleet snapshot the planner examines. */
export interface ReaperSnapshot {
  readonly agentId: PrefixedId;
  readonly displayName: string;
  readonly state: LifecycleState;
  readonly createdAt: Iso8601;
  readonly lastActiveAt: Iso8601;
  readonly depth: number;
  /** Blended spend score used by `highest_cost` eviction ordering. */
  readonly costScore: number;
  /** The lifecycle policy key the instance's compiled spec references. */
  readonly policyKey: string;
  /** Epoch-ms deadline of the running drain, null when not draining. */
  readonly drainDeadlineMs: number | null;
}

/** Options for {@link reaperSnapshotOf}. */
export interface SnapshotOptions {
  readonly drainDeadlineMs?: number | null;
  readonly costScore?: number;
  readonly policyKey?: string;
}

/**
 * Build one planner snapshot from a live instance. Returns null when
 * the instance carries a state string outside the legal state space
 * (defensive: the planner only ever plans over real lifecycle states).
 */
export function reaperSnapshotOf(instance: AgentInstance, options?: SnapshotOptions): ReaperSnapshot | null {
  if (!isLifecycleState(instance.lifecycleState)) return null;
  return {
    agentId: instance.agentId,
    displayName: instance.displayName,
    state: instance.lifecycleState,
    createdAt: instance.createdAt,
    lastActiveAt: instance.lastActiveAt,
    depth: instance.ancestry.depth,
    costScore: options?.costScore ?? costScoreOf(instance.counters),
    policyKey: options?.policyKey ?? instance.spec.resolved.lifecyclePolicy,
    drainDeadlineMs: options?.drainDeadlineMs ?? null,
  };
}

/**
 * The blended spend score of one counter set: real cost first, tokens
 * as the tie dimension (a thousand tokens counts as one cost unit).
 * Pure and deterministic.
 */
export function costScoreOf(counters: AgentCounters): number {
  return counters.costSpent + (counters.tokensIn + counters.tokensOut) / 1_000;
}

/** Epoch-ms of an ISO timestamp (pure convenience over Date.parse). */
function ms(iso: Iso8601): number {
  return Date.parse(iso);
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

/** The immutable context one classification + planning run uses. */
export interface SweepContext {
  readonly nowMs: number;
  /** The full policy registry contents (fallback handled internally). */
  readonly policies: readonly LifecyclePolicy[];
  readonly config: ReaperPolicy;
  /** Whether the capacity probe says the pool is over budget. */
  readonly capacityPressed: boolean;
  /** Depth lookup for `deepest_first` eviction ordering. */
  readonly depthOf: (agentId: PrefixedId) => number;
}

/** What the reaper decided about exactly one agent. */
export type ReaperClassification =
  | {
    readonly kind: 'terminate_drained';
    readonly agentId: PrefixedId;
    readonly deadlineMs: number;
    readonly overdueMs: number;
  }
  | {
    readonly kind: 'terminate_ttl';
    readonly agentId: PrefixedId;
    readonly ageMs: number;
    readonly maxLifetimeMs: number;
    readonly policyKey: string;
  }
  | {
    readonly kind: 'idle';
    readonly agentId: PrefixedId;
    readonly idleMs: number;
    readonly idleAfterMs: number;
    readonly policyKey: string;
  }
  | {
    readonly kind: 'evict_candidate';
    readonly agentId: PrefixedId;
    readonly policyKey: string;
  }
  | {
    readonly kind: 'hibernate';
    readonly agentId: PrefixedId;
    readonly idleMs: number;
    readonly hibernateAfterMs: number;
    readonly policyKey: string;
  }
  | {
    readonly kind: 'none';
    readonly agentId: PrefixedId;
    readonly because: string;
  };

/** Every action kind the reaper can plan, in precedence order. */
export const PLANNED_ACTION_KINDS: readonly PlannedActionKind[] = [
  'terminate_drained',
  'terminate_ttl',
  'idle',
  'evict',
  'hibernate',
] as const;

/** One planned reaper action. */
export type PlannedActionKind =
  | 'terminate_drained'
  | 'terminate_ttl'
  | 'idle'
  | 'evict'
  | 'hibernate';

/** One planned action: kind + target + human explanation. */
export interface PlannedAction {
  readonly kind: PlannedActionKind;
  readonly agentId: PrefixedId;
  readonly policyKey: string;
  readonly reason: string;
  readonly detail: string;
}

/** Index the policy list once per planning run. */
function policyIndex(policies: readonly LifecyclePolicy[]): Map<string, LifecyclePolicy> {
  const index = new Map<string, LifecyclePolicy>();
  for (const policy of policies) index.set(policy.policyId, policy);
  return index;
}

/**
 * Resolve the policy governing one snapshot. Unknown keys fall back to
 * the platform default (`standard`), then to the first registered
 * policy — a typo in a template degrades to documented behaviour
 * instead of failing the sweep.
 */
export function resolveSnapshotPolicy(
  index: Map<string, LifecyclePolicy>,
  policyKey: string,
): LifecyclePolicy {
  return index.get(policyKey)
    ?? index.get(DEFAULT_POLICY_KEY)
    ?? (index.size > 0 ? [...index.values()][0] as LifecyclePolicy : { ...EMPTY_POLICY });
}

/** Emergency shape when a context carries no policies at all. */
const EMPTY_POLICY: LifecyclePolicy = {
  policyId: 'standard',
  description: 'fallback (registry empty)',
  maxLifetimeMs: 14_400_000,
  idleAfterMs: 600_000,
  hibernateAfterMs: 1_800_000,
  awakenable: true,
  drainGraceMs: 60_000,
  tombstoneRetentionMs: 43_200_000,
  keepCheckpoint: true,
};

/**
 * Classify exactly one agent under the FIXED precedence:
 * drain deadline > TTL > idle > evict > hibernate. All thresholds are
 * boundary-inclusive. Terminal agents (never in snapshots in practice)
 * and provisioning agents classify as `none`.
 */
export function classifyAgent(agent: ReaperSnapshot, context: SweepContext): ReaperClassification {
  const index = policyIndex(context.policies);
  const policy = resolveSnapshotPolicy(index, agent.policyKey);

  // Draining agents are the clock's business: only an overdue deadline
  // interrupts them, and nothing else does (not even TTL).
  if (agent.state === 'draining') {
    if (agent.drainDeadlineMs === null) {
      return { kind: 'none', agentId: agent.agentId, because: 'draining_without_deadline' };
    }
    if (agent.drainDeadlineMs <= context.nowMs) {
      return {
        kind: 'terminate_drained',
        agentId: agent.agentId,
        deadlineMs: agent.drainDeadlineMs,
        overdueMs: context.nowMs - agent.drainDeadlineMs,
      };
    }
    return { kind: 'none', agentId: agent.agentId, because: 'drain_grace_running' };
  }

  // Provisioning agents may only be cancelled or crash — never reaped.
  if (agent.state === 'provisioning') {
    return { kind: 'none', agentId: agent.agentId, because: 'provisioning' };
  }

  const ageMs = context.nowMs - ms(agent.createdAt);
  const idleMs = context.nowMs - ms(agent.lastActiveAt);

  // 1. TTL: lifetime ceiling reached (at exactly maxLifetimeMs).
  if (agent.state === 'active' || agent.state === 'idle' || agent.state === 'hibernating') {
    if (ageMs >= policy.maxLifetimeMs) {
      return {
        kind: 'terminate_ttl',
        agentId: agent.agentId,
        ageMs,
        maxLifetimeMs: policy.maxLifetimeMs,
        policyKey: policy.policyId,
      };
    }
  }

  // 2. Idle: an active agent silent for idleAfterMs goes idle.
  if (agent.state === 'active' && idleMs >= policy.idleAfterMs) {
    return {
      kind: 'idle',
      agentId: agent.agentId,
      idleMs,
      idleAfterMs: policy.idleAfterMs,
      policyKey: policy.policyId,
    };
  }

  // 3. Evict: capacity pressure claims active/idle agents. Agents that
  //    already classified higher (TTL, idle) are never evicted.
  if (context.capacityPressed && (agent.state === 'active' || agent.state === 'idle')) {
    return { kind: 'evict_candidate', agentId: agent.agentId, policyKey: policy.policyId };
  }

  // 4. Hibernate: an idle agent past hibernateAfterMs, when restorable.
  if (agent.state === 'idle') {
    if (idleMs >= policy.hibernateAfterMs) {
      if (!policy.awakenable) {
        return { kind: 'none', agentId: agent.agentId, because: 'not_awakenable' };
      }
      return {
        kind: 'hibernate',
        agentId: agent.agentId,
        idleMs,
        hibernateAfterMs: policy.hibernateAfterMs,
        policyKey: policy.policyId,
      };
    }
    return { kind: 'none', agentId: agent.agentId, because: 'idle_within_hibernate_window' };
  }

  if (agent.state === 'hibernating') {
    return { kind: 'none', agentId: agent.agentId, because: 'hibernating' };
  }

  return { kind: 'none', agentId: agent.agentId, because: 'active_within_idle_window' };
}

// ---------------------------------------------------------------------------
// Ordering
// ---------------------------------------------------------------------------

/** Deterministic id tiebreak (ids are unique; this makes orders total). */
function byId(a: ReaperSnapshot, b: ReaperSnapshot): number {
  return a.agentId < b.agentId ? -1 : a.agentId > b.agentId ? 1 : 0;
}

/** `oldest_first`: least-recently-active agents are reaped first. */
function compareOldestFirst(a: ReaperSnapshot, b: ReaperSnapshot): number {
  const left = ms(a.lastActiveAt);
  const right = ms(b.lastActiveAt);
  if (left !== right) return left - right;
  return byId(a, b);
}

/** `highest_cost`: the biggest spenders are reclaimed first. */
function compareHighestCost(a: ReaperSnapshot, b: ReaperSnapshot): number {
  if (a.costScore !== b.costScore) return b.costScore - a.costScore;
  return byId(a, b);
}

/** Build the `deepest_first` comparator from the context's depth lookup. */
function compareDeepestFirst(depthOf: (agentId: PrefixedId) => number): (a: ReaperSnapshot, b: ReaperSnapshot) => number {
  return (a: ReaperSnapshot, b: ReaperSnapshot): number => {
    const left = depthOf(a.agentId);
    const right = depthOf(b.agentId);
    if (left !== right) return right - left;
    return byId(a, b);
  };
}

/** The eviction comparator for one configured order. */
export function evictionComparator(
  order: ReaperPolicy['order'],
  depthOf: (agentId: PrefixedId) => number,
): (a: ReaperSnapshot, b: ReaperSnapshot) => number {
  switch (order) {
    case 'highest_cost':
      return compareHighestCost;
    case 'deepest_first':
      return compareDeepestFirst(depthOf);
    case 'oldest_first':
      return compareOldestFirst;
  }
}

/** Sort a candidate list by the configured eviction order (pure copy). */
export function orderEvictionCandidates(
  candidates: readonly ReaperSnapshot[],
  order: ReaperPolicy['order'],
  depthOf: (agentId: PrefixedId) => number,
): readonly ReaperSnapshot[] {
  return [...candidates].sort(evictionComparator(order, depthOf));
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

/** A live (non-purged) tombstone view the planner may mark for purging. */
export interface TombstoneView {
  readonly tombstoneId: PrefixedId;
  readonly agentId: PrefixedId;
  readonly diedAt: Iso8601;
  readonly finalState: LifecycleState;
}

/** Input of {@link computeSweepPlan}. */
export interface SweepPlanInput {
  readonly context: SweepContext;
  readonly agents: readonly ReaperSnapshot[];
  /** Live tombstones eligible for retention purging. */
  readonly tombstones: readonly TombstoneView[];
  /** Effective retention: nothing dies before any policy's window. */
  readonly tombstoneRetentionMs: number;
}

/** Skipped-action counts per kind (candidates beyond the fairness cap). */
export interface SkippedCounts {
  readonly terminate_drained: number;
  readonly terminate_ttl: number;
  readonly idle: number;
  readonly evict: number;
  readonly hibernate: number;
}

/** Candidate counts per kind BEFORE the fairness cap is applied. */
export interface CandidateCounts extends SkippedCounts {
  readonly none: number;
}

/** The pure output of one planning run. */
export interface SweepPlan {
  readonly nowMs: number;
  readonly examined: number;
  readonly actions: readonly PlannedAction[];
  readonly skipped: SkippedCounts;
  readonly candidates: CandidateCounts;
  readonly tombstonePurges: readonly PrefixedId[];
  readonly tombstoneCutoffMs: number;
  readonly capacityPressed: boolean;
  readonly order: ReaperPolicy['order'];
}

/** Mutable internal counter shape (the public counts are readonly). */
type MutableCounts = {
  terminate_drained: number;
  terminate_ttl: number;
  idle: number;
  evict: number;
  hibernate: number;
  none: number;
};

/** Zeroed skipped/candidate counts (single source for both shapes). */
function zeroCounts(): MutableCounts {
  return { terminate_drained: 0, terminate_ttl: 0, idle: 0, evict: 0, hibernate: 0, none: 0 };
}

/**
 * Compute one sweep plan. Pure: the same input always produces the
 * same plan. Classification buckets the fleet by precedence; each
 * bucket is sorted deterministically (deadline / birth / staleness /
 * configured eviction order / staleness, with agent-id tiebreaks);
 * actions are appended in precedence order until the fairness cap,
 * and every candidate beyond the cap is counted in `skipped`.
 */
export function computeSweepPlan(input: SweepPlanInput): SweepPlan {
  const { context } = input;
  const config = context.config;

  // 1. Classify the fleet.
  const drained: ReaperSnapshot[] = [];
  const ttls: ReaperSnapshot[] = [];
  const idles: ReaperSnapshot[] = [];
  const evictCandidates: ReaperSnapshot[] = [];
  const hibernates: ReaperSnapshot[] = [];
  const candidates = zeroCounts();

  for (const agent of input.agents) {
    const classification = classifyAgent(agent, context);
    switch (classification.kind) {
      case 'terminate_drained':
        drained.push(agent);
        candidates.terminate_drained += 1;
        break;
      case 'terminate_ttl':
        ttls.push(agent);
        candidates.terminate_ttl += 1;
        break;
      case 'idle':
        idles.push(agent);
        candidates.idle += 1;
        break;
      case 'evict_candidate':
        evictCandidates.push(agent);
        candidates.evict += 1;
        break;
      case 'hibernate':
        hibernates.push(agent);
        candidates.hibernate += 1;
        break;
      case 'none':
        candidates.none += 1;
        break;
    }
  }

  // 2. Order each bucket deterministically.
  drained.sort((a, b) => (a.drainDeadlineMs ?? 0) - (b.drainDeadlineMs ?? 0) || byId(a, b));
  ttls.sort((a, b) => ms(a.createdAt) - ms(b.createdAt) || byId(a, b));
  idles.sort(compareOldestFirst);
  const orderedEvictions = orderEvictionCandidates(evictCandidates, config.order, context.depthOf);
  hibernates.sort(compareOldestFirst);

  // 3. Assemble in precedence order under the fairness cap.
  const actions: PlannedAction[] = [];
  const skipped = zeroCounts();
  const take = (
    bucket: readonly ReaperSnapshot[],
    kind: PlannedActionKind,
    reason: string,
    detailOf: (agent: ReaperSnapshot) => string,
  ): void => {
    for (const agent of bucket) {
      if (actions.length >= config.maxActionsPerSweep) {
        skipped[kind] += 1;
        continue;
      }
      actions.push({
        kind,
        agentId: agent.agentId,
        policyKey: agent.policyKey,
        reason,
        detail: detailOf(agent),
      });
    }
  };

  take(drained, 'terminate_drained', 'drain_deadline', (agent) => {
    const deadline = agent.drainDeadlineMs ?? context.nowMs;
    return `${agent.displayName} drain deadline ${new Date(deadline).toISOString()} overdue by ${context.nowMs - deadline}ms`;
  });
  take(ttls, 'terminate_ttl', 'ttl_expired', (agent) => {
    const ageMs = context.nowMs - ms(agent.createdAt);
    return `${agent.displayName} lived ${ageMs}ms of its ${agent.policyKey} lifetime`;
  });
  take(idles, 'idle', 'idle_timeout', (agent) => {
    const idleMs = context.nowMs - ms(agent.lastActiveAt);
    return `${agent.displayName} silent for ${idleMs}ms (idle after ${agent.policyKey} threshold)`;
  });
  take(orderedEvictions, 'evict', 'capacity_eviction', (agent) => {
    return `${agent.displayName} claimed by capacity pressure (order ${config.order})`;
  });
  take(hibernates, 'hibernate', 'hibernate', (agent) => {
    const idleMs = context.nowMs - ms(agent.lastActiveAt);
    return `${agent.displayName} idle for ${idleMs}ms, checkpointing before hibernation`;
  });

  // 4. Tombstone retention purge list (strictly older than the cutoff).
  const tombstoneCutoffMs = context.nowMs - input.tombstoneRetentionMs;
  const tombstonePurges = input.tombstones
    .filter((view) => ms(view.diedAt) < tombstoneCutoffMs)
    .map((view) => view.tombstoneId);

  return {
    nowMs: context.nowMs,
    examined: input.agents.length,
    actions,
    skipped: {
      terminate_drained: skipped.terminate_drained,
      terminate_ttl: skipped.terminate_ttl,
      idle: skipped.idle,
      evict: skipped.evict,
      hibernate: skipped.hibernate,
    },
    candidates,
    tombstonePurges,
    tombstoneCutoffMs,
    capacityPressed: context.capacityPressed,
    order: config.order,
  };
}

// ---------------------------------------------------------------------------
// Descriptions
// ---------------------------------------------------------------------------

/** Render one action as a deterministic one-line explanation. */
export function describeAction(action: PlannedAction): string {
  return `reaper ${action.kind} ${action.agentId} (${action.reason}): ${action.detail}`;
}

/** Render a whole plan as a deterministic multi-line digest for logs. */
export function describePlan(plan: SweepPlan): string {
  const lines: string[] = [
    `reaper plan @${new Date(plan.nowMs).toISOString()}: examined=${plan.examined}`
    + ` actions=${plan.actions.length}/${plan.actions.length + plan.skipped.terminate_drained + plan.skipped.terminate_ttl
      + plan.skipped.idle + plan.skipped.evict + plan.skipped.hibernate}`,
  ];
  for (const action of plan.actions) lines.push(`  ${describeAction(action)}`);
  const skippedEntries = Object.entries(plan.skipped).filter(([, count]) => count > 0);
  if (skippedEntries.length > 0) {
    lines.push(`  skipped: ${skippedEntries.map(([kind, count]) => `${kind}=${count}`).join(' ')}`);
  }
  lines.push(`  tombstone purges: ${plan.tombstonePurges.length} (cutoff ${new Date(plan.tombstoneCutoffMs).toISOString()})`);
  return lines.join('\n');
}

/** Flat per-kind counts of one plan (dashboards, sweep accounting). */
export function planCounts(plan: SweepPlan): Readonly<Record<PlannedActionKind, number>> {
  const out: Record<PlannedActionKind, number> = {
    terminate_drained: 0,
    terminate_ttl: 0,
    idle: 0,
    evict: 0,
    hibernate: 0,
  };
  for (const action of plan.actions) out[action.kind] += 1;
  return out;
}

// ---------------------------------------------------------------------------
// Fleet projections (dashboards + pre-sweep reconnaissance)
// ---------------------------------------------------------------------------

/** Does one action kind end the agent's life? */
export function isTerminalAction(kind: PlannedActionKind): boolean {
  return kind === 'terminate_drained' || kind === 'terminate_ttl' || kind === 'evict';
}

/**
 * Classify a whole fleet without planning a sweep: the per-agent
 * classifications plus a by-kind count. Useful for "what WOULD the
 * reaper do?" previews and for tests that assert classifications over
 * many agents at once.
 */
export function classifyFleet(
  agents: readonly ReaperSnapshot[],
  context: SweepContext,
): {
  readonly classifications: readonly ReaperClassification[];
  readonly counts: Readonly<Record<PlannedActionKind | 'none', number>>;
} {
  const classifications: ReaperClassification[] = [];
  const counts: Record<string, number> = {
    terminate_drained: 0,
    terminate_ttl: 0,
    idle: 0,
    evict: 0,
    hibernate: 0,
    none: 0,
  };
  for (const agent of agents) {
    const classification = classifyAgent(agent, context);
    classifications.push(classification);
    counts[classification.kind] += 1;
  }
  return { classifications, counts: counts as Readonly<Record<PlannedActionKind | 'none', number>> };
}

/** Count snapshots by lifecycle state (canonical state order preserved). */
export function fleetSummary(agents: readonly ReaperSnapshot[]): Readonly<Record<LifecycleState, number>> {
  const out: Record<LifecycleState, number> = {
    provisioning: 0,
    active: 0,
    idle: 0,
    hibernating: 0,
    draining: 0,
    terminated: 0,
    failed: 0,
    evicted: 0,
  };
  for (const agent of agents) out[agent.state] += 1;
  return out;
}

/**
 * The earliest drain deadline in the fleet (epoch ms), or null when no
 * agent is draining — the "next forced termination lands in X ms"
 * gauge. Deadlines in the past still return (they are the most urgent).
 */
export function earliestDrainDeadlineMs(agents: readonly ReaperSnapshot[]): number | null {
  let earliest: number | null = null;
  for (const agent of agents) {
    if (agent.drainDeadlineMs === null) continue;
    if (earliest === null || agent.drainDeadlineMs < earliest) earliest = agent.drainDeadlineMs;
  }
  return earliest;
}
