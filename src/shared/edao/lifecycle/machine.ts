/**
 * lifecycle/machine.ts — The ephemeral lifecycle state machine (capability 5).
 *
 * Every agent instance in EDAO lives inside this machine. The machine is a
 * strict allow-list: `LIFECYCLE_TRANSITIONS` enumerates the ONLY legal
 * (from, to) edges, each with its canonical reason. Anything not in the
 * table is a violation and the {@link TransitionEngine} answers with a
 * structured refusal instead of mutating state.
 *
 * The state space (8 states, 18 edges):
 *
 * ```
 *              activate                     idle_timeout
 * provisioning ───────▶ active ─────────────────▶ idle
 *      │                   │ ▲                     │ ▲    │
 *   cancel                │ │ activity            │ │    │ hibernate
 *      ▼                 crash│                 evict│ │    ▼
 * terminated ◀──────────────┐│                      │ │ hibernating
 *      ▲                   ││                      │ │    │    │
 *      │                   └┴──────────────────────┘ │    │    │ awaken
 *      │ terminate (also idle/hibernating/draining)  │    │    ▼
 *      │                                              │    └──▶ active
 *      └── crash (provisioning/active/draining) ──▶ failed
 * evicted ◀── evict (active/idle)
 * ```
 *
 * Terminal states (`terminated`, `failed`, `evicted`) have no outgoing
 * edges: an agent dies exactly once. Every successful transition is
 * recorded into a per-agent history ring capped at {@link HISTORY_CAP}
 * records and is published on the bus with the event name derived from
 * the edge (`transitionEventName`) and the actor derived from the `by`
 * parameter (`actorFor`).
 */

import type {
  AgentEventName,
  EventBusService,
  EventActor,
  Iso8601,
  LifecycleEventRecord,
  LifecycleState,
  LifecycleTransition,
  PrefixedId,
  SwarmClock,
} from '../types';
import { newId, nextSeq } from '../core';

// ---------------------------------------------------------------------------
// The state space
// ---------------------------------------------------------------------------

/** All lifecycle states in canonical (life-story) order. */
export const LIFECYCLE_STATES: readonly LifecycleState[] = [
  'provisioning',
  'active',
  'idle',
  'hibernating',
  'draining',
  'terminated',
  'failed',
  'evicted',
] as const;

/** States from which no transition ever leaves. */
export const TERMINAL_STATES: readonly LifecycleState[] = ['terminated', 'failed', 'evicted'] as const;

/** The complement of {@link TERMINAL_STATES} in canonical order. */
export const NON_TERMINAL_STATES: readonly LifecycleState[] = [
  'provisioning',
  'active',
  'idle',
  'hibernating',
  'draining',
] as const;

/** Fast membership sets (both directions of the terminal question). */
const TERMINAL_SET: ReadonlySet<LifecycleState> = new Set(TERMINAL_STATES);
const NON_TERMINAL_SET: ReadonlySet<LifecycleState> = new Set(NON_TERMINAL_STATES);
const ALL_STATES_SET: ReadonlySet<LifecycleState> = new Set(LIFECYCLE_STATES);

/** Is `state` one of the eight legal lifecycle states? */
export function isLifecycleState(state: string): state is LifecycleState {
  return ALL_STATES_SET.has(state as LifecycleState);
}

/** Is `state` terminal (no outgoing edges, agent is dead)? */
export function isTerminalState(state: LifecycleState): boolean {
  return TERMINAL_SET.has(state);
}

/** Is `state` non-terminal (the agent is still somewhere in its life)? */
export function isNonTerminalState(state: LifecycleState): boolean {
  return NON_TERMINAL_SET.has(state);
}

// ---------------------------------------------------------------------------
// The legal-edge table
// ---------------------------------------------------------------------------

/**
 * The exact legal transition table. Edges are unique by (from, to) and
 * each carries its canonical reason. This array is the single source of
 * truth for `isLegalTransition`, `legalTargets`, `canonicalReason` and
 * the transition engine.
 */
export const LIFECYCLE_TRANSITIONS: readonly LifecycleTransition[] = [
  // birth
  { from: 'provisioning', to: 'active', reason: 'activate' },
  // the activity cycle
  { from: 'active', to: 'idle', reason: 'idle_timeout' },
  { from: 'idle', to: 'active', reason: 'activity' },
  // hibernation
  { from: 'idle', to: 'hibernating', reason: 'hibernate' },
  { from: 'hibernating', to: 'active', reason: 'awaken' },
  // graceful shutdown
  { from: 'active', to: 'draining', reason: 'drain' },
  { from: 'idle', to: 'draining', reason: 'drain' },
  { from: 'hibernating', to: 'draining', reason: 'drain' },
  // death: terminate
  { from: 'active', to: 'terminated', reason: 'terminate' },
  { from: 'idle', to: 'terminated', reason: 'terminate' },
  { from: 'hibernating', to: 'terminated', reason: 'terminate' },
  { from: 'draining', to: 'terminated', reason: 'terminate' },
  // death: cancel before activation
  { from: 'provisioning', to: 'terminated', reason: 'cancel' },
  // death: crash
  { from: 'provisioning', to: 'failed', reason: 'crash' },
  { from: 'active', to: 'failed', reason: 'crash' },
  { from: 'draining', to: 'failed', reason: 'crash' },
  // death: eviction under capacity pressure
  { from: 'active', to: 'evicted', reason: 'evict' },
  { from: 'idle', to: 'evicted', reason: 'evict' },
] as const;

/** Total number of legal edges (audit constant). */
export const LIFECYCLE_EDGE_COUNT = LIFECYCLE_TRANSITIONS.length;

/** `from → to → edge` index built once at module load. */
const EDGE_INDEX: ReadonlyMap<string, ReadonlyMap<string, LifecycleTransition>> = (() => {
  const index = new Map<string, Map<string, LifecycleTransition>>();
  for (const edge of LIFECYCLE_TRANSITIONS) {
    let targets = index.get(edge.from);
    if (targets === undefined) {
      targets = new Map<string, LifecycleTransition>();
      index.set(edge.from, targets);
    }
    targets.set(edge.to, edge);
  }
  return index;
})();

/** Edge key helper for the index maps. */
function edgeKey(from: LifecycleState, to: LifecycleState): string {
  return `${from}>${to}`;
}

/** Is (from → to) a legal edge of the machine? */
export function isLegalTransition(from: LifecycleState, to: LifecycleState): boolean {
  const targets = EDGE_INDEX.get(from);
  if (targets === undefined) return false;
  return targets.has(to);
}

/** The legal targets out of `from`, in canonical state order. */
export function legalTargets(from: LifecycleState): readonly LifecycleState[] {
  const targets = EDGE_INDEX.get(from);
  if (targets === undefined) return [];
  return LIFECYCLE_STATES.filter((state) => targets.has(state));
}

/** The canonical reason for the (from → to) edge, or null when illegal. */
export function canonicalReason(from: LifecycleState, to: LifecycleState): LifecycleTransition['reason'] | null {
  const edge = EDGE_INDEX.get(from)?.get(to);
  return edge === undefined ? null : edge.reason;
}

/** Every edge leaving `from` (empty for terminal states). */
export function edgesFrom(from: LifecycleState): readonly LifecycleTransition[] {
  return LIFECYCLE_TRANSITIONS.filter((edge) => edge.from === from);
}

/** Every edge entering `to` (empty for `provisioning`). */
export function edgesTo(to: LifecycleState): readonly LifecycleTransition[] {
  return LIFECYCLE_TRANSITIONS.filter((edge) => edge.to === to);
}

/**
 * Can `from` EVER reach `to` through a chain of legal edges? Reachability
 * is transitive: `provisioning` can reach `evicted` (via `active`) even
 * though no direct edge exists. Terminal states reach nothing (not even
 * themselves — death is final).
 */
export function canReach(from: LifecycleState, to: LifecycleState): boolean {
  return shortestLegalPath(from, to).length > 0;
}

/**
 * Shortest chain of legal edges from `from` to `to` (BFS over the edge
 * table). Returns `[from]` when from === to, `[]` when unreachable.
 * Deterministic: neighbours are explored in canonical state order.
 */
export function shortestLegalPath(from: LifecycleState, to: LifecycleState): readonly LifecycleState[] {
  if (from === to) return [from];
  const queue: LifecycleState[] = [from];
  const seen = new Set<LifecycleState>([from]);
  const parent = new Map<LifecycleState, LifecycleState>();
  while (queue.length > 0) {
    const current = queue.shift() as LifecycleState;
    for (const next of legalTargets(current)) {
      if (seen.has(next)) continue;
      seen.add(next);
      parent.set(next, current);
      if (next === to) {
        const path: LifecycleState[] = [to];
        let walk: LifecycleState = to;
        while (parent.has(walk)) {
          walk = parent.get(walk) as LifecycleState;
          path.unshift(walk);
        }
        return path;
      }
      queue.push(next);
    }
  }
  return [];
}

// ---------------------------------------------------------------------------
// Event-name mapping
// ---------------------------------------------------------------------------

/**
 * The bus event name for one transition edge. Every legal (from, to)
 * pair maps to exactly one lifecycle event — the reason string never
 * changes the event kind (it is carried inside the payload instead).
 */
const TRANSITION_EVENT_BY_EDGE: Readonly<Record<string, AgentEventName>> = {
  'provisioning>active': 'agent.activated',
  'active>idle': 'agent.idle',
  'idle>active': 'agent.resumed',
  'idle>hibernating': 'agent.hibernated',
  'hibernating>active': 'agent.awakened',
  'active>draining': 'agent.draining_started',
  'idle>draining': 'agent.draining_started',
  'hibernating>draining': 'agent.draining_started',
  'active>terminated': 'agent.terminated',
  'idle>terminated': 'agent.terminated',
  'hibernating>terminated': 'agent.terminated',
  'draining>terminated': 'agent.terminated',
  'provisioning>terminated': 'agent.terminated',
  'provisioning>failed': 'agent.failed',
  'active>failed': 'agent.failed',
  'draining>failed': 'agent.failed',
  'active>evicted': 'agent.evicted',
  'idle>evicted': 'agent.evicted',
};

/** The bus event name for a legal (from, to) edge, or null when illegal. */
export function transitionEventName(from: LifecycleState, to: LifecycleState): AgentEventName | null {
  return TRANSITION_EVENT_BY_EDGE[edgeKey(from, to)] ?? null;
}

/** Every lifecycle transition event the machine can ever publish. */
export const TRANSITION_EVENT_NAMES: readonly AgentEventName[] = [
  'agent.activated',
  'agent.idle',
  'agent.resumed',
  'agent.hibernated',
  'agent.awakened',
  'agent.draining_started',
  'agent.terminated',
  'agent.failed',
  'agent.evicted',
] as const;

/**
 * Map the audit `by` role onto a bus actor. The `by` enum carries no
 * identity beyond the role itself, so the operator actor uses the
 * platform-default operator id and the reaper (a platform subsystem)
 * publishes as `system`.
 */
export function actorFor(by: LifecycleEventRecord['by'], agentId: PrefixedId): EventActor {
  switch (by) {
    case 'agent':
      return { kind: 'agent', agentId };
    case 'operator':
      return { kind: 'operator', operatorId: 'operator' };
    case 'orchestrator':
      return { kind: 'orchestrator' };
    case 'clock':
      return { kind: 'clock' };
    case 'reaper':
    case 'system':
      return { kind: 'system' };
  }
}

// ---------------------------------------------------------------------------
// The transition engine
// ---------------------------------------------------------------------------

/** Per-agent history ring capacity (audit trail keeps the newest records). */
export const HISTORY_CAP = 500;

/** Refusal log capacity (structured refusals are kept for diagnostics). */
export const REFUSAL_CAP = 256;

/** A structured refusal for an illegal transition attempt. */
export interface TransitionRefusal {
  readonly code: 'EDAO_ILLEGAL_TRANSITION';
  readonly agentId: PrefixedId;
  readonly from: LifecycleState;
  readonly to: LifecycleState;
  readonly reason: string;
  readonly detail: string;
  readonly at: Iso8601;
}

/** The bus payload for one published lifecycle transition event. */
export interface TransitionEventPayload {
  readonly agentId: PrefixedId;
  readonly displayName: string;
  readonly from: LifecycleState;
  readonly to: LifecycleState;
  readonly reason: string;
  readonly at: Iso8601;
  readonly recordId: PrefixedId;
  readonly legalTargets: readonly LifecycleState[];
}

/** Input for one {@link TransitionEngine.attempt} call. */
export interface TransitionAttempt {
  readonly agentId: PrefixedId;
  readonly from: LifecycleState;
  readonly to: LifecycleState;
  /** Free-form cause (recorded + published; the edge decides legality). */
  readonly reason: string;
  readonly by: LifecycleEventRecord['by'];
  /** Display name folded into the event payload (dashboards). */
  readonly displayName: string;
  /** Tenant the published event belongs to. */
  readonly tenantId: string;
  /** Extra string/number/boolean payload fields merged into the event. */
  readonly extra?: Readonly<Record<string, string | number | boolean | null>>;
}

/** Result of a transition attempt: success record or structured refusal. */
export type TransitionOutcome =
  | { readonly ok: true; readonly record: LifecycleEventRecord; readonly eventName: AgentEventName }
  | { readonly ok: false; readonly refusal: TransitionRefusal };

/** Constructor dependencies of {@link TransitionEngine}. */
export interface TransitionEngineDeps {
  readonly clock: SwarmClock;
  readonly bus: EventBusService;
}

/**
 * The transition engine: validates edges against the legal table, records
 * the audit ring, and publishes exactly one bus event per successful
 * transition. Illegal attempts never mutate history and never publish;
 * they answer with a {@link TransitionRefusal} and are logged into a
 * bounded refusal ring for diagnostics.
 */
export class TransitionEngine {
  private readonly clock: SwarmClock;
  private readonly bus: EventBusService;
  /** agentId → audit ring (newest last), capped at {@link HISTORY_CAP}. */
  private readonly history = new Map<PrefixedId, LifecycleEventRecord[]>();
  /** Bounded ring of recent refusals (newest last). */
  private readonly refusals: TransitionRefusal[] = [];
  private totalRecords = 0;
  private totalRefusals = 0;

  /** Construct over the shared clock and bus. */
  constructor(deps: TransitionEngineDeps) {
    this.clock = deps.clock;
    this.bus = deps.bus;
  }

  /** Legal-edge predicate (delegates to the shared table). */
  canTransition(from: LifecycleState, to: LifecycleState): boolean {
    return isLegalTransition(from, to);
  }

  /** Legal targets out of `from` (delegates to the shared table). */
  legalTargetsOf(from: LifecycleState): readonly LifecycleState[] {
    return legalTargets(from);
  }

  /**
   * Attempt one transition. On success: append the audit record (ring
   * capped at {@link HISTORY_CAP}), publish the edge's event with the
   * actor derived from `by`, and return the record. On an illegal edge:
   * log the refusal, publish nothing, return the refusal.
   */
  attempt(input: TransitionAttempt): TransitionOutcome {
    const at = this.clock.now();
    if (!isLegalTransition(input.from, input.to)) {
      const refusal: TransitionRefusal = {
        code: 'EDAO_ILLEGAL_TRANSITION',
        agentId: input.agentId,
        from: input.from,
        to: input.to,
        reason: input.reason,
        detail: `illegal lifecycle edge ${input.from} → ${input.to}`
          + ` (legal targets: ${legalTargets(input.from).join(', ') || 'none'})`,
        at,
      };
      this.noteRefusal(refusal);
      return { ok: false, refusal };
    }
    const eventName = transitionEventName(input.from, input.to);
    if (eventName === null) {
      // Unreachable: the edge table and the event table cover each other.
      const refusal: TransitionRefusal = {
        code: 'EDAO_ILLEGAL_TRANSITION',
        agentId: input.agentId,
        from: input.from,
        to: input.to,
        reason: input.reason,
        detail: `edge ${input.from} → ${input.to} has no event mapping`,
        at,
      };
      this.noteRefusal(refusal);
      return { ok: false, refusal };
    }
    const record: LifecycleEventRecord = {
      recordId: newId('journal', nextSeq()),
      agentId: input.agentId,
      from: input.from,
      to: input.to,
      reason: input.reason,
      at,
      by: input.by,
    };
    const ring = this.history.get(input.agentId) ?? [];
    ring.push(record);
    if (ring.length > HISTORY_CAP) ring.splice(0, ring.length - HISTORY_CAP);
    this.history.set(input.agentId, ring);
    this.totalRecords += 1;

    const payload: TransitionEventPayload = {
      agentId: input.agentId,
      displayName: input.displayName,
      from: input.from,
      to: input.to,
      reason: input.reason,
      at,
      recordId: record.recordId,
      legalTargets: legalTargets(input.to),
      ...(input.extra ?? {}),
    };
    this.bus.publish<TransitionEventPayload>(eventName, payload, {
      actor: actorFor(input.by, input.agentId),
      tenantId: input.tenantId,
    });
    return { ok: true, record, eventName };
  }

  /** The audit ring for one agent (newest last); empty when unknown. */
  historyOf(agentId: PrefixedId): readonly LifecycleEventRecord[] {
    return [...(this.history.get(agentId) ?? [])];
  }

  /** The newest audit record for one agent, or null. */
  latestOf(agentId: PrefixedId): LifecycleEventRecord | null {
    const ring = this.history.get(agentId);
    if (ring === undefined || ring.length === 0) return null;
    return ring[ring.length - 1] ?? null;
  }

  /** All audit records for one agent that satisfy a predicate. */
  historyWhere(agentId: PrefixedId, predicate: (record: LifecycleEventRecord) => boolean): readonly LifecycleEventRecord[] {
    return this.historyOf(agentId).filter(predicate);
  }

  /** Records with `to === state` for one agent (arrival count). */
  arrivalsAt(agentId: PrefixedId, state: LifecycleState): readonly LifecycleEventRecord[] {
    return this.historyWhere(agentId, (record) => record.to === state);
  }

  /** Total successful records across all agents. */
  totalCount(): number {
    return this.totalRecords;
  }

  /** Total illegal attempts across all agents. */
  totalRefusalCount(): number {
    return this.totalRefusals;
  }

  /** The bounded refusal ring (newest last). */
  refusalLog(): readonly TransitionRefusal[] {
    return [...this.refusals];
  }

  /** Agent count that has at least one audit record. */
  agentCount(): number {
    return this.history.size;
  }

  /**
   * Engine bookkeeping for dashboards: record/refusal totals, ring usage
   * and the refusal rate over all attempts.
   */
  snapshot(): {
    readonly edges: number;
    readonly agents: number;
    readonly records: number;
    readonly refusals: number;
    readonly attempts: number;
    readonly refusalRate: number;
    readonly historyCapacity: number;
  } {
    const attempts = this.totalRecords + this.totalRefusals;
    return {
      edges: LIFECYCLE_EDGE_COUNT,
      agents: this.history.size,
      records: this.totalRecords,
      refusals: this.totalRefusals,
      attempts,
      refusalRate: attempts === 0 ? 0 : this.totalRefusals / attempts,
      historyCapacity: HISTORY_CAP,
    };
  }

  /** Append to the bounded refusal ring. */
  private noteRefusal(refusal: TransitionRefusal): void {
    this.refusals.push(refusal);
    if (this.refusals.length > REFUSAL_CAP) this.refusals.splice(0, this.refusals.length - REFUSAL_CAP);
    this.totalRefusals += 1;
  }

  /** Reset all engine state (tests only). */
  clear(): void {
    this.history.clear();
    this.refusals.length = 0;
    this.totalRecords = 0;
    this.totalRefusals = 0;
  }
}

/**
 * Render one refusal as a deterministic single-line diagnosis for logs
 * and operator consoles.
 */
export function describeRefusal(refusal: TransitionRefusal): string {
  return `refused ${refusal.agentId}: ${refusal.from} → ${refusal.to}`
    + ` (${refusal.reason}) — ${refusal.detail} at ${refusal.at}`;
}

/**
 * Render the legal-edge table as a deterministic adjacency listing for
 * dashboards and operator documentation.
 */
export function describeMachine(): string {
  return LIFECYCLE_STATES
    .map((from) => {
      const targets = legalTargets(from);
      const edges = targets.map((to) => `${to}(${canonicalReason(from, to)})`).join(' ');
      return `${from} → ${edges.length > 0 ? edges : '∅ (terminal)'}`;
    })
    .join('\n');
}
