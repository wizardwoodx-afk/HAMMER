/**
 * recursion/guard.ts — The recursion guard and the spawner service for
 * capability 4 (recursive agent spawning).
 *
 * `RecursionGuard.decide(request)` is the platform's single choke point
 * for every spawn. Checks run in a FIXED ORDER and the first failure
 * denies with a structured `SpawnDenial` whose `policySnapshot` records
 * the exact numbers that decided the verdict:
 *
 *  0. `invalid_spec` — structural sanity of the spec (+ parent
 *     existence/liveness for agent origins);
 *  1. `template_not_spawnable` — origin rules per mode: operator,
 *     system and task origins always bypass; trigger origins respect
 *     the template's `canSpawn` (permissive mode bypasses too); agent
 *     origins need the parent's effective `childrenCanSpawn` (strict
 *     mode denies agent origins entirely);
 *  2. `child_template_forbidden` — the parent's effective
 *     `allowedChildTemplateIds` must admit the requested template
 *     ('any' passes; roots pass — no parent, no list);
 *  3. `ancestor_cycle` — the parent's ancestry chain must be intact
 *     (a duplicated id means the chain is cycle-corrupted);
 *  4. `depth_exceeded` — the child's would-be depth
 *     (`parent.depth + 1`) must not exceed `maxDepth`
 *     (equivalently: parent chain length ≥ maxDepth);
 *  5. `fanout_exceeded` — the parent's ACTIVE children must stay under
 *     the effective `maxFanout` (policy ∩ template ∩ chain mins);
 *  6. `descendant_quota_exceeded` — the parent's root subtree must
 *     stay under the effective descendant quota;
 *  7. `global_quota_exceeded` (limitKind `concurrent`) — platform-wide
 *     active agents (via the lifecycle plane) under
 *     `maxConcurrentAgents`;
 *  8. `tenant_cap` — per-tenant concurrent agent caps (when
 *     configured) counted over the guard's realized-agent registry;
 *  9. `global_quota_exceeded` (limitKind `rate_minute`) — grants in
 *     the last 60_000 sim-ms under `maxSpawnsPerMinute`;
 * 10. `budget_insufficient` — the child's projected budget
 *     (`floor(parent remaining tokens × effective share)`) must reach
 *     {@link MIN_VIABLE_CHILD_TOKENS} (agent origins only; roots draw
 *     fresh budgets within the budget plane's ceilings);
 * 11. `duplicate_signature` — the same templateId + mission hash
 *     granted for the same parent within
 *     {@link DUPLICATE_SIGNATURE_WINDOW_MS} sim-ms (agent origins
 *     only; triggers own their dedup pipeline);
 * 12. `lifecycle_capacity` — the injected `capacityConstrained`
 *     callback reports the lifecycle pool at capacity.
 *
 * Policies intersect — `intersectPolicies(request ∩ template ∩ every
 * ancestor instance)` — by MINs for numbers and ANDs for booleans, so
 * an intersection can never be wider than any input. Grants carry the
 * effective policy, the projected child budgets (floor math) and a
 * `realizeBy` deadline, and are published as `spawn.granted`; denials
 * as `spawn.denied`.
 *
 * `SpawnerServiceImpl` sits on top: `spawn` = decide → realize;
 * `realize` mints the `AgentInstance` (display-name slug numbering,
 * ancestry chain, budget issue root/child, lifecycle adopt, forest
 * edge, `agent.provisioning_started`, then the activation transition
 * when legal) and notes the mission signature into the cycle
 * detector; `createRoot` spawns with an operator origin (global caps
 * still apply); `stats` aggregates the guard counters with live
 * forest/lifecycle counts.
 */

import type {
  AgentAncestry,
  AgentInstance,
  CycleDetectionRecord,
  Iso8601,
  PrefixedId,
  RecursionPolicy,
  SpawnDecision,
  SpawnDenial,
  SpawnDenialReason,
  SpawnEdge,
  SpawnGrant,
  SpawnMission,
  SpawnPolicy,
  SpawnRequest,
  SpawnerStats,
} from '../types';
import type {
  BudgetService,
  EventBusService,
  LifecycleService,
  SpawnerService,
  SwarmClock,
} from '../types';
import { EdaoError } from '../types';
import { newId, nextSeq, shortHash, slugify, stableStringify } from '../core';
import { CycleDetector } from './cycles';
import { SpawnForest } from './ancestry';

// ---------------------------------------------------------------------------
// Tunables (exported for tests and dashboards)
// ---------------------------------------------------------------------------

/** A child spawn must project at least this many tokens to be viable. */
export const MIN_VIABLE_CHILD_TOKENS = 500;

/** Grants must be realized within this many sim-ms. */
export const REALIZE_WINDOW_MS = 120_000;

/** The per-minute throttle window. */
export const THROTTLE_WINDOW_MS = 60_000;

/** Identical (template, mission) pairs for one parent collide inside this window. */
export const DUPLICATE_SIGNATURE_WINDOW_MS = 60_000;

/** Lifecycle states that end an agent's life (fan-out counts skip them). */
export const TERMINAL_LIFECYCLE_STATES: ReadonlySet<string> = new Set(['terminated', 'failed', 'evicted']);

/** The platform-default recursion policy. */
export const DEFAULT_RECURSION_POLICY: RecursionPolicy = {
  maxDepth: 4,
  maxFanout: 4,
  maxDescendantsPerRoot: 24,
  maxConcurrentAgents: 64,
  maxSpawnsPerMinute: 12,
  cycleSignatureThreshold: 3,
  mode: 'standard',
};

// ---------------------------------------------------------------------------
// Event payloads
// ---------------------------------------------------------------------------

/** Payload of `spawn.granted`. */
export interface SpawnGrantedPayload {
  readonly grantId: PrefixedId;
  readonly requestId: PrefixedId;
  readonly templateId: PrefixedId;
  readonly templateSlug: string;
  readonly parentAgentId: PrefixedId | null;
  readonly rootId: PrefixedId | null;
  readonly depth: number;
  readonly childTokenBudget: number;
  readonly childCostBudget: number;
  readonly realizeBy: Iso8601;
}

/** Payload of `spawn.denied`. */
export interface SpawnDeniedPayload {
  readonly requestId: PrefixedId;
  readonly templateSlug: string;
  readonly reason: SpawnDenialReason;
  readonly detail: string;
}

/** Payload of `agent.provisioning_started`. */
export interface ProvisioningStartedPayload {
  readonly agentId: PrefixedId;
  readonly displayName: string;
  readonly templateId: PrefixedId;
  readonly templateSlug: string;
  readonly parentId: PrefixedId | null;
  readonly rootId: PrefixedId;
  readonly depth: number;
  readonly spawnRequestId: PrefixedId;
  readonly tokenBudget: number;
  readonly costBudget: number;
}

/** Payload of `spawn.failed` (realization faults after a grant). */
export interface SpawnFailedPayload {
  readonly grantId: PrefixedId;
  readonly requestId: PrefixedId;
  readonly reason: string;
}

// ---------------------------------------------------------------------------
// Guard types
// ---------------------------------------------------------------------------

/** Guard dependencies (interfaces only, injected by the container). */
export interface RecursionGuardDeps {
  /** The platform clock — every window and timestamp flows from it. */
  readonly clock: SwarmClock;
  /** The bus — `spawn.granted` / `spawn.denied` are published here. */
  readonly bus: EventBusService;
  /** The spawn forest — ancestry, fan-out and subtree queries. */
  readonly forest: SpawnForest;
  /** The lifecycle plane — parent lookups and active counts. */
  readonly lifecycle: LifecycleService;
  /** The budget plane — parent remaining budgets. */
  readonly budgets: BudgetService;
  /** The platform recursion ceilings. */
  readonly policy: RecursionPolicy;
  /** Optional per-tenant concurrent agent caps (`tenantId → cap`). */
  readonly tenantCaps?: Readonly<Record<string, number>>;
  /** Optional lifecycle capacity callback (check 12). */
  readonly capacityConstrained?: () => boolean;
}

/** Guard decision counters (surfaced through the spawner's stats). */
export interface GuardCounters {
  readonly totalRequests: number;
  readonly granted: number;
  readonly denied: number;
  readonly denialsByReason: Readonly<Record<string, number>>;
}

// ---------------------------------------------------------------------------
// Policy algebra
// ---------------------------------------------------------------------------

/**
 * Intersect spawn policies: numeric fields take the MIN, boolean
 * fields AND, and template-allow-lists intersect ('any' is neutral —
 * it passes the other side through; an intersection that empties a
 * concrete list stays empty: allow nothing). The result is never
 * wider than any input policy.
 */
export function intersectPolicies(...policies: readonly SpawnPolicy[]): SpawnPolicy {
  if (policies.length === 0) {
    throw new EdaoError('EDAO_INVALID', 'intersectPolicies requires at least one policy', {});
  }
  let maxFanout = Number.POSITIVE_INFINITY;
  let maxDescendants = Number.POSITIVE_INFINITY;
  let childBudgetShare = Number.POSITIVE_INFINITY;
  let canSpawn = true;
  let childrenCanSpawn = true;
  const concreteLists: (readonly string[])[] = [];
  for (const policy of policies) {
    maxFanout = Math.min(maxFanout, policy.maxFanout);
    maxDescendants = Math.min(maxDescendants, policy.maxDescendants);
    childBudgetShare = Math.min(childBudgetShare, policy.childBudgetShare);
    canSpawn = canSpawn && policy.canSpawn;
    childrenCanSpawn = childrenCanSpawn && policy.childrenCanSpawn;
    if (policy.allowedChildTemplateIds !== 'any') concreteLists.push(policy.allowedChildTemplateIds);
  }
  let allowedChildTemplateIds: readonly string[] | 'any' = 'any';
  if (concreteLists.length > 0) {
    const [first, ...rest] = concreteLists;
    const allowed = new Set<string>(first ?? []);
    for (const list of rest) {
      for (const candidate of [...allowed]) {
        if (!list.includes(candidate)) allowed.delete(candidate);
      }
    }
    allowedChildTemplateIds = [...allowed];
  }
  return {
    canSpawn,
    allowedChildTemplateIds,
    maxFanout,
    maxDescendants,
    childBudgetShare,
    childrenCanSpawn,
  };
}

/** Validate a recursion policy; throws `EDAO_INVALID` on bad shape. */
export function validateRecursionPolicy(policy: RecursionPolicy): void {
  const problems: string[] = [];
  if (!Number.isInteger(policy.maxDepth) || policy.maxDepth < 1) problems.push(`maxDepth must be an integer ≥ 1 (${JSON.stringify(policy.maxDepth)})`);
  if (!Number.isInteger(policy.maxFanout) || policy.maxFanout < 1) problems.push(`maxFanout must be an integer ≥ 1 (${JSON.stringify(policy.maxFanout)})`);
  if (!Number.isInteger(policy.maxDescendantsPerRoot) || policy.maxDescendantsPerRoot < 1) {
    problems.push(`maxDescendantsPerRoot must be an integer ≥ 1 (${JSON.stringify(policy.maxDescendantsPerRoot)})`);
  }
  if (!Number.isInteger(policy.maxConcurrentAgents) || policy.maxConcurrentAgents < 1) {
    problems.push(`maxConcurrentAgents must be an integer ≥ 1 (${JSON.stringify(policy.maxConcurrentAgents)})`);
  }
  if (!Number.isInteger(policy.maxSpawnsPerMinute) || policy.maxSpawnsPerMinute < 1) {
    problems.push(`maxSpawnsPerMinute must be an integer ≥ 1 (${JSON.stringify(policy.maxSpawnsPerMinute)})`);
  }
  if (!Number.isInteger(policy.cycleSignatureThreshold) || policy.cycleSignatureThreshold < 2) {
    problems.push(`cycleSignatureThreshold must be an integer ≥ 2 (${JSON.stringify(policy.cycleSignatureThreshold)})`);
  }
  if (policy.mode !== 'permissive' && policy.mode !== 'standard' && policy.mode !== 'strict') {
    problems.push(`mode must be permissive|standard|strict (${JSON.stringify(policy.mode)})`);
  }
  if (problems.length > 0) {
    throw new EdaoError('EDAO_INVALID', `invalid recursion policy: ${problems.join('; ')}`, { problems });
  }
}

/**
 * The mission signature used by the guard's duplicate check — the same
 * formula as the cycle detector (`shortHash(template + instruction +
 * stable context)`), so guard windows and detector windows tell one
 * coherent story.
 */
export function missionSignatureOf(templateId: string, mission: SpawnMission): string {
  return shortHash(`${templateId}\u241f${mission.instruction}\u241f${stableStringify(mission.context)}`);
}

// ---------------------------------------------------------------------------
// The recursion guard
// ---------------------------------------------------------------------------

/**
 * The spawn choke point: every `SpawnRequest` is decided here, in a
 * fixed check order, with structured denials and exact policy
 * snapshots. The guard also keeps the platform's spawn-rate throttle
 * log, the per-parent duplicate-signature window and the per-tenant
 * realized-agent registry (fed by the spawner's realize step).
 */
export class RecursionGuard {
  private readonly clock: SwarmClock;
  private readonly bus: EventBusService;
  private readonly forest: SpawnForest;
  private readonly lifecycle: LifecycleService;
  private readonly budgets: BudgetService;
  private readonly tenantCaps: Readonly<Record<string, number>>;
  private readonly capacityConstrained: (() => boolean) | undefined;
  private policy: RecursionPolicy;

  /** Grant timestamps (sim-ms) for the per-minute throttle. */
  private readonly grantLog: number[] = [];
  /** Per-parent duplicate window: parent → { templateId, missionHash, atMs }. */
  private readonly duplicateWindow = new Map<PrefixedId, { readonly templateId: string; readonly missionHash: string; readonly atMs: number }[]>();
  /** Per-tenant realized agents (liveness-checked lazily). */
  private readonly tenantAgents = new Map<string, PrefixedId[]>();
  private counters: { totalRequests: number; granted: number; denied: number } = { totalRequests: 0, granted: 0, denied: 0 };
  private denialCounts: Record<string, number> = {};

  /** Construct with injected interfaces and the initial policy. */
  constructor(deps: RecursionGuardDeps) {
    this.clock = deps.clock;
    this.bus = deps.bus;
    this.forest = deps.forest;
    this.lifecycle = deps.lifecycle;
    this.budgets = deps.budgets;
    this.tenantCaps = deps.tenantCaps ?? {};
    this.capacityConstrained = deps.capacityConstrained;
    validateRecursionPolicy(deps.policy);
    this.policy = deps.policy;
  }

  // -------------------------------------------------------------------------
  // Policy access
  // -------------------------------------------------------------------------

  /** The active recursion policy. */
  policyValue(): RecursionPolicy {
    return this.policy;
  }

  /**
   * Replace the recursion policy (validated). Windows and the tenant
   * registry are KEPT — they roll on their own; a `custom.config_changed`
   * event records the operator action.
   */
  setPolicy(policy: RecursionPolicy, operatorId: string): void {
    validateRecursionPolicy(policy);
    this.policy = policy;
    this.bus.publish('custom.config_changed', {
      component: 'recursion_guard',
      operatorId,
      maxDepth: policy.maxDepth,
      maxFanout: policy.maxFanout,
      maxDescendantsPerRoot: policy.maxDescendantsPerRoot,
      maxConcurrentAgents: policy.maxConcurrentAgents,
      maxSpawnsPerMinute: policy.maxSpawnsPerMinute,
      cycleSignatureThreshold: policy.cycleSignatureThreshold,
      mode: policy.mode,
    });
  }

  /** Decision counters (live copy). */
  countersSnapshot(): GuardCounters {
    return {
      totalRequests: this.counters.totalRequests,
      granted: this.counters.granted,
      denied: this.counters.denied,
      denialsByReason: { ...this.denialCounts },
    };
  }

  /** Grants inside the current throttle window and their per-minute rate. */
  recentGrantRate(): { readonly recentSpawns: number; readonly windowMs: number; readonly perMinute: number } {
    const nowMs = this.clock.rawMs();
    while (this.grantLog.length > 0 && nowMs - (this.grantLog[0] as number) > THROTTLE_WINDOW_MS) {
      this.grantLog.shift();
    }
    return {
      recentSpawns: this.grantLog.length,
      windowMs: THROTTLE_WINDOW_MS,
      perMinute: this.grantLog.length,
    };
  }

  /** Register a realized agent for tenant-cap accounting (spawner hook). */
  noteRealized(tenantId: string, agentId: PrefixedId): void {
    const list = this.tenantAgents.get(tenantId) ?? [];
    if (!list.includes(agentId)) list.push(agentId);
    this.tenantAgents.set(tenantId, list);
  }

  /** Clear the throttle log, duplicate windows and tenant registry (tests). */
  resetWindows(): void {
    this.grantLog.length = 0;
    this.duplicateWindow.clear();
    this.tenantAgents.clear();
  }

  // -------------------------------------------------------------------------
  // Liveness helpers
  // -------------------------------------------------------------------------

  /** Is an agent currently alive (present + non-terminal lifecycle state)? */
  isAgentAlive(agentId: PrefixedId): boolean {
    const instance = this.lifecycle.instance(agentId);
    return instance !== null && !TERMINAL_LIFECYCLE_STATES.has(instance.lifecycleState);
  }

  /** Platform-wide active (non-terminal) agent count via the lifecycle plane. */
  activeAgentCount(): number {
    return this.lifecycle.instances().filter((instance) => !TERMINAL_LIFECYCLE_STATES.has(instance.lifecycleState)).length;
  }

  /** Living-agent count for one tenant (lazy pruning of dead ids). */
  tenantActiveCount(tenantId: string): number {
    const list = this.tenantAgents.get(tenantId) ?? [];
    const alive = list.filter((agentId) => this.isAgentAlive(agentId));
    this.tenantAgents.set(tenantId, alive);
    return alive.length;
  }

  // -------------------------------------------------------------------------
  // The decision pipeline
  // -------------------------------------------------------------------------

  /**
   * Decide one spawn request: run the fixed check order, then either
   * publish `spawn.granted` with a `SpawnGrant` or `spawn.denied` with
   * a structured `SpawnDenial`. See the file header for the check
   * order and the exact `policySnapshot` keys per denial reason.
   */
  decide(request: SpawnRequest): SpawnDecision {
    this.counters = { ...this.counters, totalRequests: this.counters.totalRequests + 1 };
    const spec = request.spec;
    const mode = this.policy.mode;

    // ---- check 0: structural sanity -------------------------------------
    const structuralProblem = this.validateSpecShape(request);
    if (structuralProblem !== null) {
      return this.deny(request, 'invalid_spec', structuralProblem, { mode, problem: structuralProblem });
    }

    let parent: AgentInstance | null = null;
    let parentChainPolicies: readonly SpawnPolicy[] = [];
    let parentEffective: SpawnPolicy | null = null;

    if (request.origin.kind === 'agent') {
      const parentAgentId = request.origin.parentAgentId;
      parent = this.lifecycle.instance(parentAgentId);
      if (parent === null) {
        const problem = `parent agent ${parentAgentId} not found (never realized or garbage-collected)`;
        return this.deny(request, 'invalid_spec', problem, { mode, problem: 'parent_agent_not_found' });
      }
      if (TERMINAL_LIFECYCLE_STATES.has(parent.lifecycleState)) {
        const problem = `parent agent ${parentAgentId} is terminal (${parent.lifecycleState}); terminal agents cannot spawn`;
        return this.deny(request, 'invalid_spec', problem, { mode, problem: 'parent_agent_not_active' });
      }
      parentChainPolicies = this.chainPoliciesOf(parentAgentId);
      parentEffective = parentChainPolicies.length > 0 ? intersectPolicies(...parentChainPolicies) : null;
    }

    // ---- check 1: origin rules ------------------------------------------
    const originKind = request.origin.kind;
    const specCanSpawn = spec.resolved.spawnPolicy.canSpawn ? 1 : 0;
    const parentChildrenCanSpawn = parentEffective === null ? 1 : parentEffective.childrenCanSpawn ? 1 : 0;
    if (originKind === 'agent' && mode === 'strict') {
      return this.deny(
        request,
        'template_not_spawnable',
        'strict mode denies agent-origin spawns entirely; only task/trigger/operator/system origins may spawn',
        { mode, origin: originKind, canSpawn: specCanSpawn, childrenCanSpawn: parentChildrenCanSpawn },
      );
    }
    if (originKind === 'trigger' && mode !== 'permissive' && !spec.resolved.spawnPolicy.canSpawn) {
      return this.deny(
        request,
        'template_not_spawnable',
        `template ${spec.templateSlug} is not spawnable (spawnPolicy.canSpawn is false) and trigger origins must respect it in ${mode} mode`,
        { mode, origin: originKind, canSpawn: 0, childrenCanSpawn: parentChildrenCanSpawn },
      );
    }
    if (originKind === 'agent' && (parentEffective === null || !parentEffective.childrenCanSpawn)) {
      return this.deny(
        request,
        'template_not_spawnable',
        'the parent chain does not grant childrenCanSpawn — this agent may not spawn subagents',
        { mode, origin: originKind, canSpawn: specCanSpawn, childrenCanSpawn: 0 },
      );
    }

    // ---- check 2: child template allowed --------------------------------
    if (originKind === 'agent' && parentEffective !== null) {
      const allowed = parentEffective.allowedChildTemplateIds;
      if (allowed !== 'any' && !allowed.includes(spec.templateId)) {
        return this.deny(
          request,
          'child_template_forbidden',
          `parent ${request.origin.kind === 'agent' ? request.origin.parentAgentId : ''} allows child templates [${allowed.join(', ')}] but the request uses ${spec.templateId} (${spec.templateSlug})`,
          {
            mode,
            requestedTemplateId: spec.templateId,
            parentTemplateSlug: parent?.spec.templateSlug ?? 'unknown',
            allowedChildTemplates: allowed.join(','),
          },
        );
      }
    }

    // ---- effective policy (request ∩ spec ∩ chain) ----------------------
    const effectivePolicy = intersectPolicies(request.requestedSpawnPolicy, spec.resolved.spawnPolicy, ...parentChainPolicies);

    if (originKind === 'agent' && parent !== null) {
      const parentAgentId = request.origin.kind === 'agent' ? request.origin.parentAgentId : '';

      // ---- check 3: ancestry chain integrity ----------------------------
      const chain = parent.ancestry.chain;
      const uniqueChain = new Set(chain).size;
      if (uniqueChain !== chain.length) {
        return this.deny(
          request,
          'ancestor_cycle',
          `parent ${parentAgentId} has a corrupted ancestry chain (${chain.length} entries, ${uniqueChain} unique) — spawning through it could close a cycle`,
          { mode, parentAgentId, chainLength: chain.length, uniqueChainLength: uniqueChain },
        );
      }

      // ---- check 4: depth ------------------------------------------------
      const parentDepth = parent.ancestry.depth;
      const childDepth = parentDepth + 1;
      if (childDepth > this.policy.maxDepth) {
        return this.deny(
          request,
          'depth_exceeded',
          `child would sit at depth ${childDepth} (parent depth ${parentDepth}, chain length ${chain.length}) beyond maxDepth ${this.policy.maxDepth}`,
          { mode, maxDepth: this.policy.maxDepth, parentDepth, childDepth },
        );
      }

      // ---- check 5: fan-out ----------------------------------------------
      const activeChildren = this.forest.activeChildrenOf(parentAgentId, (id) => this.isAgentAlive(id)).length;
      const maxFanout = Math.min(this.policy.maxFanout, effectivePolicy.maxFanout);
      if (activeChildren >= maxFanout) {
        return this.deny(
          request,
          'fanout_exceeded',
          `parent ${parentAgentId} already has ${activeChildren} active children (effective maxFanout ${maxFanout} = min(policy ${this.policy.maxFanout}, effective ${effectivePolicy.maxFanout}))`,
          { mode, maxFanout, activeChildren },
        );
      }

      // ---- check 6: descendant quota -------------------------------------
      const rootId = parent.ancestry.rootId;
      const descendants = this.forest.descendantCount(rootId);
      const maxDescendants = Math.min(this.policy.maxDescendantsPerRoot, effectivePolicy.maxDescendants);
      if (descendants >= maxDescendants) {
        return this.deny(
          request,
          'descendant_quota_exceeded',
          `root ${rootId} already has ${descendants} descendants (effective quota ${maxDescendants} = min(policy ${this.policy.maxDescendantsPerRoot}, effective ${effectivePolicy.maxDescendants}))`,
          { mode, maxDescendants, descendants },
        );
      }
    }

    // ---- check 7: global concurrent --------------------------------------
    const activeAgents = this.activeAgentCount();
    if (activeAgents >= this.policy.maxConcurrentAgents) {
      return this.deny(
        request,
        'global_quota_exceeded',
        `platform already runs ${activeAgents} active agents (maxConcurrentAgents ${this.policy.maxConcurrentAgents})`,
        { mode, limitKind: 'concurrent', activeAgents, maxConcurrentAgents: this.policy.maxConcurrentAgents },
      );
    }

    // ---- check 8: tenant caps --------------------------------------------
    const tenantCap = this.tenantCaps[request.tenantId];
    if (tenantCap !== undefined) {
      const activeForTenant = this.tenantActiveCount(request.tenantId);
      if (activeForTenant >= tenantCap) {
        return this.deny(
          request,
          'tenant_cap',
          `tenant ${request.tenantId} already runs ${activeForTenant} active agents (cap ${tenantCap})`,
          { mode, tenantId: request.tenantId, cap: tenantCap, activeForTenant },
        );
      }
    }

    // ---- check 9: per-minute throttle ------------------------------------
    const nowMs = this.clock.rawMs();
    while (this.grantLog.length > 0 && nowMs - (this.grantLog[0] as number) > THROTTLE_WINDOW_MS) {
      this.grantLog.shift();
    }
    const recentSpawns = this.grantLog.length;
    if (recentSpawns >= this.policy.maxSpawnsPerMinute) {
      return this.deny(
        request,
        'global_quota_exceeded',
        `${recentSpawns} spawns were granted in the last ${THROTTLE_WINDOW_MS} sim-ms (maxSpawnsPerMinute ${this.policy.maxSpawnsPerMinute})`,
        { mode, limitKind: 'rate_minute', recentSpawns, maxSpawnsPerMinute: this.policy.maxSpawnsPerMinute, windowMs: THROTTLE_WINDOW_MS },
      );
    }

    // ---- check 10: budget sufficiency ------------------------------------
    let childTokenBudget = spec.resolved.quotas.tokenBudget;
    let childCostBudget = spec.resolved.quotas.costBudget;
    if (request.origin.kind === 'agent' && parent !== null) {
      const parentGrant = this.budgets.grantOf(request.origin.parentAgentId);
      if (parentGrant === null) {
        return this.deny(
          request,
          'budget_insufficient',
          `parent ${request.origin.parentAgentId} has no budget grant to carve from`,
          {
            mode,
            parentRemainingTokens: 0,
            childBudgetShare: effectivePolicy.childBudgetShare,
            projectedChildTokens: 0,
            minViableTokens: MIN_VIABLE_CHILD_TOKENS,
          },
        );
      }
      const remainingTokens = Math.max(0, parentGrant.tokenBudget - parentGrant.tokenSpent);
      const remainingCost = Math.max(0, parentGrant.costBudget - parentGrant.costSpent);
      const share = effectivePolicy.childBudgetShare;
      childTokenBudget = Math.floor(remainingTokens * share);
      childCostBudget = Math.floor(remainingCost * share);
      if (childTokenBudget < MIN_VIABLE_CHILD_TOKENS) {
        return this.deny(
          request,
          'budget_insufficient',
          `projected child budget ${childTokenBudget} tokens (parent remaining ${remainingTokens} × share ${share}) is below the minimum viable ${MIN_VIABLE_CHILD_TOKENS}`,
          {
            mode,
            parentRemainingTokens: remainingTokens,
            childBudgetShare: share,
            projectedChildTokens: childTokenBudget,
            minViableTokens: MIN_VIABLE_CHILD_TOKENS,
          },
        );
      }
    }

    // ---- check 11: duplicate signature ------------------------------------
    if (request.origin.kind === 'agent') {
      const missionHash = missionSignatureOf(spec.templateId, request.mission);
      const window = this.duplicateWindow.get(request.origin.parentAgentId) ?? [];
      const lastHit = [...window]
        .reverse()
        .find((entry) => entry.templateId === spec.templateId && entry.missionHash === missionHash);
      if (lastHit !== undefined && nowMs - lastHit.atMs < DUPLICATE_SIGNATURE_WINDOW_MS) {
        const sinceLastGrantMs = nowMs - lastHit.atMs;
        return this.deny(
          request,
          'duplicate_signature',
          `parent ${request.origin.parentAgentId} already spawned an identical mission (template ${spec.templateId}, mission ${missionHash}) ${sinceLastGrantMs} sim-ms ago`,
          { mode, templateId: spec.templateId, missionHash, windowMs: DUPLICATE_SIGNATURE_WINDOW_MS, sinceLastGrantMs },
        );
      }
    }

    // ---- check 12: lifecycle capacity -------------------------------------
    if (this.capacityConstrained !== undefined && this.capacityConstrained()) {
      return this.deny(
        request,
        'lifecycle_capacity',
        `the lifecycle pool reports capacity pressure (${activeAgents} active agents, maxConcurrentAgents ${this.policy.maxConcurrentAgents})`,
        { mode, capacityConstrained: 1, activeAgents, maxConcurrentAgents: this.policy.maxConcurrentAgents },
      );
    }

    // ---- grant ------------------------------------------------------------
    const parentAgentId = request.origin.kind === 'agent' ? request.origin.parentAgentId : null;
    const grant: SpawnGrant = {
      grantId: newId('grant', nextSeq()),
      request,
      parentAgentId,
      effectivePolicy,
      childTokenBudget,
      childCostBudget,
      grantedAt: this.clock.now(),
      realizeBy: new Date(this.clock.rawMs() + REALIZE_WINDOW_MS).toISOString(),
    };

    this.grantLog.push(nowMs);
    if (request.origin.kind === 'agent') {
      const window = this.duplicateWindow.get(request.origin.parentAgentId) ?? [];
      window.push({ templateId: spec.templateId, missionHash: missionSignatureOf(spec.templateId, request.mission), atMs: nowMs });
      this.duplicateWindow.set(request.origin.parentAgentId, window);
    }
    this.counters = { ...this.counters, granted: this.counters.granted + 1 };

    const rootId = parent === null ? null : parent.ancestry.rootId;
    this.bus.publish<SpawnGrantedPayload>(
      'spawn.granted',
      {
        grantId: grant.grantId,
        requestId: request.requestId,
        templateId: spec.templateId,
        templateSlug: spec.templateSlug,
        parentAgentId,
        rootId,
        depth: parent === null ? 0 : parent.ancestry.depth + 1,
        childTokenBudget,
        childCostBudget,
        realizeBy: grant.realizeBy,
      },
      { tenantId: request.tenantId },
    );
    return { ok: true, grant };
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /** Structural spec validation (check 0); returns the problem or null. */
  private validateSpecShape(request: SpawnRequest): string | null {
    const spec = request.spec;
    if (typeof spec.templateId !== 'string' || spec.templateId.trim().length === 0) {
      return 'spec.templateId is empty';
    }
    if (typeof spec.templateSlug !== 'string' || spec.templateSlug.trim().length === 0) {
      return 'spec.templateSlug is empty';
    }
    const policy = spec.resolved.spawnPolicy;
    if (typeof policy.childBudgetShare !== 'number' || policy.childBudgetShare <= 0 || policy.childBudgetShare > 1) {
      return `spec.spawnPolicy.childBudgetShare must lie in (0, 1] (got ${JSON.stringify(policy.childBudgetShare)})`;
    }
    if (!Number.isFinite(policy.maxFanout) || policy.maxFanout < 1) {
      return `spec.spawnPolicy.maxFanout must be ≥ 1 (got ${JSON.stringify(policy.maxFanout)})`;
    }
    if (!Number.isFinite(policy.maxDescendants) || policy.maxDescendants < 0) {
      return `spec.spawnPolicy.maxDescendants must be ≥ 0 (got ${JSON.stringify(policy.maxDescendants)})`;
    }
    if (request.origin.kind === 'agent' && typeof request.origin.parentAgentId !== 'string') {
      return 'agent-origin request carries no parentAgentId';
    }
    return null;
  }

  /**
   * The spawn policies of every LIVE ancestor of the parent, ROOT
   * FIRST, parent last. Dead ancestors contribute nothing (their
   * children were reparented by the forest); the parent itself must be
   * alive (check 0 guarantees it).
   */
  private chainPoliciesOf(parentAgentId: PrefixedId): readonly SpawnPolicy[] {
    const chain = [...this.forest.ancestorsOf(parentAgentId), parentAgentId];
    const policies: SpawnPolicy[] = [];
    for (const id of chain) {
      const instance = this.lifecycle.instance(id);
      if (instance === null) continue; // dead ancestors cannot be consulted
      policies.push(instance.spec.resolved.spawnPolicy);
    }
    return policies;
  }

  /** Record a denial: counters, per-reason tally and `spawn.denied` event. */
  private deny(
    request: SpawnRequest,
    reason: SpawnDenialReason,
    detail: string,
    policySnapshot: Readonly<Record<string, number | string>>,
  ): SpawnDecision {
    this.counters = { ...this.counters, denied: this.counters.denied + 1 };
    this.denialCounts[reason] = (this.denialCounts[reason] ?? 0) + 1;
    const denial: SpawnDenial = { reason, detail, policySnapshot };
    this.bus.publish<SpawnDeniedPayload>(
      'spawn.denied',
      {
        requestId: request.requestId,
        templateSlug: request.spec.templateSlug,
        reason,
        detail,
      },
      { tenantId: request.tenantId },
    );
    return { ok: false, denial };
  }
}

/** Factory: build a recursion guard over injected interfaces. */
export function createRecursionGuard(deps: RecursionGuardDeps): RecursionGuard {
  return new RecursionGuard(deps);
}

/** Render a recursion policy as one deterministic summary line. */
export function describeRecursionPolicy(policy: RecursionPolicy): string {
  return (
    `recursion policy [${policy.mode}]: depth ≤ ${policy.maxDepth}, fan-out ≤ ${policy.maxFanout}, ` +
    `descendants/root ≤ ${policy.maxDescendantsPerRoot}, concurrent ≤ ${policy.maxConcurrentAgents}, ` +
    `rate ≤ ${policy.maxSpawnsPerMinute}/min, cycle threshold ${policy.cycleSignatureThreshold}`
  );
}

/**
 * Render a denial as an operator-facing sentence: reason, detail and
 * the sorted policy-snapshot keys with their values. Used by the CLI,
 * the API error body and the dashboard denial feed.
 */
export function explainDenial(denial: SpawnDenial): string {
  const snapshot = Object.keys(denial.policySnapshot)
    .sort()
    .map((key) => `${key}=${String(denial.policySnapshot[key])}`)
    .join(' ');
  return `spawn denied (${denial.reason}): ${denial.detail} [${snapshot}]`;
}

// ---------------------------------------------------------------------------
// The spawner service
// ---------------------------------------------------------------------------

/** Spawner dependencies (interfaces + same-module guard/forest/detector). */
export interface SpawnerDeps {
  readonly clock: SwarmClock;
  readonly bus: EventBusService;
  readonly guard: RecursionGuard;
  readonly forest: SpawnForest;
  readonly budgets: BudgetService;
  readonly lifecycle: LifecycleService;
  readonly detector: CycleDetector;
}

/** Everything the container needs to wire the whole recursion plane. */
export interface SpawnerStackDeps {
  readonly clock: SwarmClock;
  readonly bus: EventBusService;
  readonly budgets: BudgetService;
  readonly lifecycle: LifecycleService;
  readonly policy: RecursionPolicy;
  readonly tenantCaps?: Readonly<Record<string, number>>;
  readonly capacityConstrained?: () => boolean;
  /** Optional pre-built forest (tests inject pre-populated trees). */
  readonly forest?: SpawnForest;
  /** Optional pre-built detector. */
  readonly detector?: CycleDetector;
  /** Optional pre-built guard (tests inject doubles). */
  readonly guard?: RecursionGuard;
}

/** The wired recursion plane: spawner + guard + forest + detector. */
export interface SpawnerStack {
  readonly spawner: SpawnerServiceImpl;
  readonly guard: RecursionGuard;
  readonly forest: SpawnForest;
  readonly detector: CycleDetector;
}

/**
 * The spawner service: decide → realize, root creation, forest and
 * stats delegation. Realization mints the agent id, derives ancestry
 * from the parent instance, issues the budget (root or child), adopts
 * the instance into the lifecycle plane, records the forest edge,
 * publishes `agent.provisioning_started`, notes the mission signature
 * into the cycle detector and finally transitions the instance to
 * `active` when the lifecycle machine allows it.
 */
export class SpawnerServiceImpl implements SpawnerService {
  private readonly clock: SwarmClock;
  private readonly bus: EventBusService;
  private readonly guard: RecursionGuard;
  private readonly forest: SpawnForest;
  private readonly budgets: BudgetService;
  private readonly lifecycle: LifecycleService;
  private readonly detector: CycleDetector;

  /** Per-template display-name counters (slug-1, slug-2, …). */
  private readonly displayNameCounters = new Map<string, number>();
  /** Every realized agent (for stats + max-depth tracking). */
  private readonly realized: PrefixedId[] = [];
  private maxDepthObserved = 0;

  /** Construct over injected guard, forest, budgets, lifecycle, detector. */
  constructor(deps: SpawnerDeps) {
    this.clock = deps.clock;
    this.bus = deps.bus;
    this.guard = deps.guard;
    this.forest = deps.forest;
    this.budgets = deps.budgets;
    this.lifecycle = deps.lifecycle;
    this.detector = deps.detector;
  }

  // -------------------------------------------------------------------------
  // Decisions
  // -------------------------------------------------------------------------

  /** Pure decision (no realization): the guard's verdict for a request. */
  decide(request: SpawnRequest): SpawnDecision {
    return this.guard.decide(request);
  }

  /**
   * Spawn: decide, then realize on grant. Denials return the decision
   * with a null instance. Realization faults (budget carve failures,
   * vanished parents) publish `spawn.failed` and propagate as
   * `EdaoError`s — the grant was already emitted, so callers must treat
   * the throw as a post-grant failure, not a denial.
   */
  spawn(request: SpawnRequest): SpawnDecision & { readonly instance: AgentInstance | null } {
    const decision = this.guard.decide(request);
    if (!decision.ok) return { ...decision, instance: null };
    const instance = this.realize(decision.grant);
    return { ok: true, grant: decision.grant, instance };
  }

  // -------------------------------------------------------------------------
  // Realization
  // -------------------------------------------------------------------------

  /** Next display name for a template slug: `slug-<n>`, n starting at 1. */
  private nextDisplayName(templateSlug: string): string {
    const slug = slugify(templateSlug);
    const next = (this.displayNameCounters.get(slug) ?? 0) + 1;
    this.displayNameCounters.set(slug, next);
    return `${slug}-${next}`;
  }

  /** Mint the ancestry record for a new agent (chain includes the agent). */
  private ancestryFor(agentId: PrefixedId, parent: AgentInstance | null, spawnRequestId: PrefixedId): AgentAncestry {
    if (parent === null) {
      return { parentId: null, rootId: agentId, depth: 0, chain: [agentId], spawnRequestId };
    }
    return {
      parentId: parent.agentId,
      rootId: parent.ancestry.rootId,
      depth: parent.ancestry.depth + 1,
      chain: [...parent.ancestry.chain, agentId],
      spawnRequestId,
    };
  }

  /**
   * Realize a grant: mint the agent instance with numbered display
   * name, derive its ancestry, issue its budget (child carve or fresh
   * root), adopt it into the lifecycle plane, record the forest edge,
   * publish `agent.provisioning_started`, note the mission signature
   * and activate when the lifecycle machine allows. Returns the LIVE
   * instance (post-transition when activation happened).
   */
  realize(grant: SpawnGrant): AgentInstance {
    try {
      const request = grant.request;
      const spec = request.spec;
      const agentId = newId('agent', nextSeq());
      const parent = grant.parentAgentId === null ? null : this.lifecycle.instance(grant.parentAgentId);
      if (grant.parentAgentId !== null && parent === null) {
        throw new EdaoError('EDAO_INVALID', `parent ${grant.parentAgentId} vanished before realization`, {
          grantId: grant.grantId,
          parentAgentId: grant.parentAgentId,
        });
      }
      const ancestry = this.ancestryFor(agentId, parent, request.requestId);

      let budgetGrantId: PrefixedId;
      if (parent !== null) {
        const childGrant = this.budgets.issueChild(agentId, parent.agentId, grant.effectivePolicy.childBudgetShare);
        if (childGrant === null) {
          throw new EdaoError(
            'EDAO_EXHAUSTED',
            `parent ${parent.agentId} budget cannot carve a ${grant.effectivePolicy.childBudgetShare} share for ${agentId}`,
            { grantId: grant.grantId, parentAgentId: parent.agentId },
          );
        }
        budgetGrantId = childGrant.grantId;
      } else {
        const rootGrant = this.budgets.issueRoot(agentId, spec.resolved.quotas.tokenBudget, spec.resolved.quotas.costBudget);
        budgetGrantId = rootGrant.grantId;
      }

      const instance: AgentInstance = {
        agentId,
        spec,
        displayName: this.nextDisplayName(spec.templateSlug),
        createdAt: this.clock.now(),
        ancestry,
        budgetGrantId,
        lifecycleState: 'provisioning',
        lastActiveAt: this.clock.now(),
        counters: {
          runs: 0,
          steps: 0,
          toolCalls: 0,
          tokensIn: 0,
          tokensOut: 0,
          costSpent: 0,
          childrenSpawned: 0,
          checkpoints: 0,
          errors: 0,
        },
        notes: [],
      };

      if (grant.parentAgentId !== null && this.forest.wouldCreateCycle(grant.parentAgentId, agentId)) {
        throw new EdaoError(
          'EDAO_INVALID',
          `realizing grant ${grant.grantId} would create a forest cycle (${grant.parentAgentId} → ${agentId})`,
          { grantId: grant.grantId },
        );
      }
      const edge: SpawnEdge = {
        edgeId: newId('edge', nextSeq()),
        parentAgentId: grant.parentAgentId,
        childAgentId: agentId,
        grantId: grant.grantId,
        at: this.clock.now(),
        depth: ancestry.depth,
      };
      this.forest.record(edge);
      this.lifecycle.adopt(instance);

      this.bus.publish<ProvisioningStartedPayload>(
        'agent.provisioning_started',
        {
          agentId,
          displayName: instance.displayName,
          templateId: spec.templateId,
          templateSlug: spec.templateSlug,
          parentId: grant.parentAgentId,
          rootId: ancestry.rootId,
          depth: ancestry.depth,
          spawnRequestId: request.requestId,
          tokenBudget: grant.childTokenBudget,
          costBudget: grant.childCostBudget,
        },
        { tenantId: request.tenantId },
      );

      this.guard.noteRealized(request.tenantId, agentId);
      this.detector.noteSpawn(ancestry.rootId, spec.templateId, request.mission.instruction, request.mission.context, [agentId]);
      this.realized.push(agentId);
      this.maxDepthObserved = Math.max(this.maxDepthObserved, ancestry.depth);

      if (this.lifecycle.canTransition('provisioning', 'active')) {
        this.lifecycle.transition(agentId, 'active', 'spawn_realized', 'system');
      }
      return this.lifecycle.instance(agentId) ?? instance;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.bus.publish<SpawnFailedPayload>(
        'spawn.failed',
        { grantId: grant.grantId, requestId: grant.request.requestId, reason },
        { tenantId: grant.request.tenantId },
      );
      throw error;
    }
  }

  // -------------------------------------------------------------------------
  // Roots + forest delegation
  // -------------------------------------------------------------------------

  /**
   * Create a root agent with an OPERATOR origin: global caps (concurrent
   * agents, throttle) still apply because the guard decides the
   * request; parent-scoped checks do not (no parent). Throws
   * `EDAO_DENIED` when the guard refuses and post-grant errors as
   * `EDaoError`s from realization.
   */
  createRoot(spec: SpawnRequest['spec'], mission: SpawnMission, createdBy: string): AgentInstance {
    const request: SpawnRequest = {
      requestId: newId('spawn', nextSeq()),
      origin: { kind: 'operator', operatorId: createdBy },
      spec,
      mission,
      requestedSpawnPolicy: spec.resolved.spawnPolicy,
      requestedAt: this.clock.now(),
      priority: spec.resolved.scheduling.priorityBand,
      tenantId: 'default',
      correlationId: null,
    };
    const decision = this.spawn(request);
    if (!decision.ok) {
      throw new EdaoError(
        'EDAO_DENIED',
        `root spawn denied (${decision.denial.reason}): ${decision.denial.detail}`,
        { requestId: request.requestId, reason: decision.denial.reason },
      );
    }
    if (decision.instance === null) {
      throw new EdaoError('EDAO_EXHAUSTED', 'root spawn was granted but realization failed', {
        grantId: decision.grant.grantId,
      });
    }
    return decision.instance;
  }

  /** The full spawn-edge audit log. */
  edges(): readonly SpawnEdge[] {
    return this.forest.snapshotEdges();
  }

  /** Children of an agent (forest topology). */
  childrenOf(agentId: PrefixedId): readonly PrefixedId[] {
    return this.forest.childrenOf(agentId);
  }

  /** Ancestors of an agent, root first (forest topology). */
  ancestorsOf(agentId: PrefixedId): readonly PrefixedId[] {
    return this.forest.ancestorsOf(agentId);
  }

  /** Pre-order subtree walk (forest topology). */
  subtreeOf(rootId: PrefixedId): readonly PrefixedId[] {
    return this.forest.subtreeOf(rootId);
  }

  /** The root of an agent's tree (forest topology). */
  rootOf(agentId: PrefixedId): PrefixedId | null {
    return this.forest.rootOf(agentId);
  }

  /** The most recent cycle detection (detector view for dashboards). */
  lastCycleDetection(): CycleDetectionRecord | null {
    const records = this.detector.recordsOf();
    return records.length === 0 ? null : (records[records.length - 1] as CycleDetectionRecord);
  }

  /** Every agent this spawner realized, in realization order (audit view). */
  realizedAgents(): readonly PrefixedId[] {
    return [...this.realized];
  }

  /** The deepest ancestry depth this spawner has realized so far. */
  maxDepth(): number {
    return this.maxDepthObserved;
  }

  /** Aggregate forest shape (edges, agents, roots, max depth) for the API. */
  forestStats(): Readonly<{ edges: number; agents: number; roots: number; maxDepth: number }> {
    return this.forest.stats();
  }

  // -------------------------------------------------------------------------
  // Policy + stats
  // -------------------------------------------------------------------------

  /** The active recursion policy. */
  policy(): RecursionPolicy {
    return this.guard.policyValue();
  }

  /** Replace the recursion policy (validated) and realign the detector threshold. */
  setPolicy(policy: RecursionPolicy, operatorId: string): void {
    this.guard.setPolicy(policy, operatorId);
    this.detector.setThreshold(policy.cycleSignatureThreshold);
  }

  /** Aggregated spawner stats: guard counters + live forest/lifecycle counts. */
  stats(): SpawnerStats {
    const counters = this.guard.countersSnapshot();
    return {
      totalRequests: counters.totalRequests,
      granted: counters.granted,
      denied: counters.denied,
      activeAgents: this.guard.activeAgentCount(),
      roots: this.forest.roots().length,
      maxDepthObserved: this.maxDepthObserved,
      denialsByReason: counters.denialsByReason,
    };
  }
}

/**
 * Wire the whole recursion plane: forest + detector + guard + spawner.
 * Pre-built components (forest, detector, guard) are honored — the
 * container injects shared instances, tests inject doubles.
 */
export function createSpawnerStack(deps: SpawnerStackDeps): SpawnerStack {
  const forest = deps.forest ?? new SpawnForest({ clock: deps.clock });
  const detector = deps.detector ?? new CycleDetector({ clock: deps.clock, bus: deps.bus, threshold: deps.policy.cycleSignatureThreshold });
  const guard =
    deps.guard ??
    new RecursionGuard({
      clock: deps.clock,
      bus: deps.bus,
      forest,
      lifecycle: deps.lifecycle,
      budgets: deps.budgets,
      policy: deps.policy,
      tenantCaps: deps.tenantCaps,
      capacityConstrained: deps.capacityConstrained,
    });
  const spawner = new SpawnerServiceImpl({
    clock: deps.clock,
    bus: deps.bus,
    guard,
    forest,
    budgets: deps.budgets,
    lifecycle: deps.lifecycle,
    detector,
  });
  return { spawner, guard, forest, detector };
}

/** Factory: build just the spawner (wiring the rest internally). */
export function createSpawner(deps: SpawnerStackDeps): SpawnerServiceImpl {
  return createSpawnerStack(deps).spawner;
}
