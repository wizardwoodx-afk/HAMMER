// Message routing policies (MASS): how drafts/critiques propagate between
// roles. Policies are pure planners — they compute the next recipient set
// from graph structure, load, and message kind; the bus executes sends.

import type { TeamMessage, TeamTopology } from '../types.js';
import { downstreamOf, entryRoles } from './role-graph.js';
import type { RoleGraph } from './role-graph.js';

export type RoutingPolicyKind = 'downstream' | 'broadcast' | 'round-robin' | 'capability' | 'supervisor';

export interface RoutingDecision {
  readonly recipients: readonly string[];
  readonly policy: RoutingPolicyKind;
  readonly skippedBecause?: readonly string[];
}

export interface RoutingOptions {
  readonly policy: RoutingPolicyKind;
  /** Round-robin cursor state (mutated by the caller between calls). */
  readonly cursor?: number;
  /** Capability tags per role for 'capability' policy. */
  readonly capabilities?: Readonly<Record<string, readonly string[]>>;
  /** Required capability for 'capability' policy. */
  readonly requiredCapability?: string;
  /** Supervisor role name for 'supervisor' policy. */
  readonly supervisor?: string;
  /** Roles currently saturated by token load — skipped where safe. */
  readonly saturated?: readonly string[];
}

/**
 * Compute recipients for a message from `from`. Pure: never mutates state.
 * Falls back to downstream neighbors when a policy yields no targets.
 */
export function routeMessage(
  graph: RoleGraph,
  topology: TeamTopology,
  from: string,
  kind: TeamMessage['kind'],
  options: RoutingOptions,
): RoutingDecision {
  const skip = (list: readonly string[]) => {
    const sat = new Set(options.saturated ?? []);
    const kept = list.filter((r) => !sat.has(r) && r !== from);
    return { kept, skipped: list.filter((r) => sat.has(r) || r === from) };
  };

  const fallback = (): RoutingDecision => {
    const { kept, skipped } = skip(downstreamOf(graph, from));
    return { recipients: kept, policy: options.policy, skippedBecause: skipped };
  };

  switch (options.policy) {
    case 'downstream':
      return fallback();

    case 'broadcast': {
      const { kept, skipped } = skip(graph.nodes);
      return { recipients: kept, policy: options.policy, skippedBecause: skipped };
    }

    case 'round-robin': {
      const pool = downstreamOf(graph, from);
      if (pool.length === 0) return fallback();
      const cursor = ((options.cursor ?? 0) % pool.length + pool.length) % pool.length;
      return { recipients: [pool[cursor]!], policy: options.policy };
    }

    case 'capability': {
      if (!options.requiredCapability) return fallback();
      const caps = options.capabilities ?? {};
      const matched = graph.nodes.filter((n) =>
        (caps[n] ?? []).includes(options.requiredCapability!),
      );
      const { kept, skipped } = skip(matched);
      if (kept.length > 0) {
        return { recipients: kept, policy: options.policy, skippedBecause: skipped };
      }
      return fallback();
    }

    case 'supervisor': {
      if (!options.supervisor) return fallback();
      const { kept, skipped } = skip([options.supervisor]);
      if (kept.length > 0) {
        return { recipients: kept, policy: options.policy, skippedBecause: skipped };
      }
      return fallback();
    }

    default: {
      const exhaustive: never = options.policy;
      void exhaustive;
      return fallback();
    }
  }
}

/**
 * Fan-out plan for one round: for every role with pending work, decide its
 * recipients. Used by team runners to schedule a whole round deterministically.
 */
export function planRound(
  graph: RoleGraph,
  topology: TeamTopology,
  options: RoutingOptions,
  activeRoles?: readonly string[],
): ReadonlyArray<{ from: string; decision: RoutingDecision }> {
  const actors = activeRoles ?? graph.nodes;
  const plan: Array<{ from: string; decision: RoutingDecision }> = [];
  for (const from of actors) {
    const decision = routeMessage(graph, topology, from, 'draft', options);
    if (decision.recipients.length > 0) plan.push({ from, decision });
  }
  // Entry roles always act even if their downstream is saturated downstream-wise
  if (plan.length === 0) {
    for (const entry of entryRoles(graph)) {
      const decision = routeMessage(graph, topology, entry, 'task', options);
      if (decision.recipients.length > 0) plan.push({ from: entry, decision });
    }
  }
  return plan;
}

/**
 * Load balancing: distribute round-robin sends across downstream roles
 * proportional to remaining token headroom. Returns ordered target list.
 */
export function balanceTargets(
  targets: readonly string[],
  tokenUsed: Readonly<Record<string, number>>,
  perRoleBudget: number,
): readonly string[] {
  const headroom = (r: string) => Math.max(0, perRoleBudget - (tokenUsed[r] ?? 0));
  return [...targets].sort((a, b) => headroom(b) - headroom(a));
}

/** Message-kind based priority: answers/synthesis outrank drafts/critiques. */
export function messagePriority(kind: TeamMessage['kind']): number {
  switch (kind) {
    case 'answer': return 0;
    case 'synthesis': return 1;
    case 'plan': return 2;
    case 'draft': return 3;
    case 'critique': return 4;
    case 'task': return 5;
    case 'system': return 6;
    default: return 9;
  }
}
