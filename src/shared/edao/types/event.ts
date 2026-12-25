/**
 * shared/types/event.ts — The event spine contracts.
 *
 * EDAO is event-driven at its core: every capability (spawning, triggering,
 * lifecycle, orchestration) communicates through this bus contract. An
 * `AgentEvent` is an immutable fact that happened; consumers react. The
 * event vocabulary below is the platform's public protocol; `custom.*`
 * names are free for module domains (validated, not enumerated).
 */

import type { Iso8601, PrefixedId } from './ids';

export type { Iso8601 };

/** Delivery priority on the bus; higher priority drains first. */
export type EventPriority = 'signal' | 'standard' | 'urgent' | 'critical';

/** Who or what caused an event. */
export type EventActor =
  | { readonly kind: 'system' }
  | { readonly kind: 'agent'; readonly agentId: PrefixedId; readonly templateId?: string }
  | { readonly kind: 'trigger'; readonly triggerId: PrefixedId }
  | { readonly kind: 'orchestrator' }
  | { readonly kind: 'operator'; readonly operatorId: string }
  | { readonly kind: 'webhook'; readonly source: string }
  | { readonly kind: 'clock' }
  | { readonly kind: 'simulation'; readonly scenarioId: PrefixedId };

/**
 * The platform event vocabulary, grouped by producing subsystem.
 * `custom.` names are free for module domains.
 */
export type AgentEventName =
  // --- agent lifecycle ---
  | 'agent.provisioning_started'
  | 'agent.activated'
  | 'agent.idle'
  | 'agent.resumed'
  | 'agent.hibernated'
  | 'agent.awakened'
  | 'agent.draining_started'
  | 'agent.terminated'
  | 'agent.failed'
  | 'agent.evicted'
  | 'agent.ttl_expired'
  | 'agent.checkpoint_written'
  | 'agent.restored'
  | 'agent.tombstoned'
  | 'agent.purged'
  // --- templates ---
  | 'template.registered'
  | 'template.versioned'
  | 'template.deprecated'
  | 'template.revived'
  | 'spec.compiled'
  | 'spec.rejected'
  // --- spawning ---
  | 'spawn.requested'
  | 'spawn.granted'
  | 'spawn.denied'
  | 'spawn.completed'
  | 'spawn.failed'
  | 'spawn.cancelled'
  | 'recursion.depth_exceeded'
  | 'recursion.fanout_exceeded'
  | 'recursion.quota_exhausted'
  | 'recursion.cycle_detected'
  // --- tasks ---
  | 'task.submitted'
  | 'task.decomposed'
  | 'task.assigned'
  | 'task.started'
  | 'task.progressed'
  | 'task.completed'
  | 'task.failed'
  | 'task.cancelled'
  // --- triggers ---
  | 'trigger.registered'
  | 'trigger.updated'
  | 'trigger.removed'
  | 'trigger.fired'
  | 'trigger.suppressed'
  | 'trigger.cooldown_blocked'
  | 'trigger.dedup_blocked'
  | 'cron.tick'
  | 'webhook.ingressed'
  // --- orchestration ---
  | 'queue.enqueued'
  | 'queue.dequeued'
  | 'queue.dropped'
  | 'worker.claimed'
  | 'worker.released'
  | 'worker.crashed'
  | 'lease.granted'
  | 'lease.expired'
  | 'lease.revoked'
  // --- kernel / tools / budget ---
  | 'run.started'
  | 'run.step'
  | 'run.completed'
  | 'run.failed'
  | 'tool.called'
  | 'tool.denied'
  | 'tool.failed'
  | 'budget.granted'
  | 'budget.charged'
  | 'budget.exhausted'
  | 'budget.released'
  // --- platform ---
  | 'bus.dead_lettered'
  | 'journal.snapshot'
  | 'incident.opened'
  | 'incident.resolved'
  | 'alert.raised'
  | 'alert.cleared'
  | 'simulation.started'
  | 'simulation.progressed'
  | 'simulation.finished'
  | `custom.${string}`;

/** An immutable fact published on the bus. */
export interface AgentEvent<P = unknown> {
  readonly id: PrefixedId;
  readonly name: AgentEventName;
  readonly at: Iso8601;
  readonly seq: number;
  readonly actor: EventActor;
  readonly payload: P;
  readonly correlationId: PrefixedId | null;
  readonly causedBy: readonly PrefixedId[];
  readonly priority: EventPriority;
  readonly tenantId: string;
}

/** Envelope used for durable transport: event + delivery metadata. */
export interface EventEnvelope {
  readonly envelopeId: PrefixedId;
  readonly event: AgentEvent;
  readonly attempts: number;
  readonly firstAt: Iso8601;
  readonly lastAttemptAt: Iso8601;
  readonly nextBackoffMs: number;
  readonly settled: boolean;
  readonly settleReason: 'acked' | 'max_attempts' | 'poison' | 'cancelled' | null;
}

/** Why an event landed in the dead-letter queue. */
export type DeadLetterReason = 'max_attempts' | 'poison_payload' | 'handler_error' | 'schema_violation' | 'backpressure_drop';

/** A dead-lettered event with its full delivery history. */
export interface DeadLetterRecord {
  readonly deadLetterId: PrefixedId;
  readonly envelope: EventEnvelope;
  readonly reason: DeadLetterReason;
  readonly diagnosis: string;
  readonly inspected: boolean;
  readonly inspectedBy: string | null;
}

/** A subscription registration on the bus. */
export interface EventSubscription {
  readonly subscriptionId: PrefixedId;
  readonly pattern: string;
  readonly subscriber: string;
  readonly tenantId: string | null;
  readonly maxInFlight: number;
  readonly createdAt: Iso8601;
}

/** Delivery policy for a subscriber class. */
export interface DeliveryPolicy {
  readonly maxAttempts: number;
  readonly baseBackoffMs: number;
  readonly maxBackoffMs: number;
  readonly neverDropBelow: EventPriority | null;
}

/** Bus health counters, published on the dashboard. */
export interface BusHealth {
  readonly published: number;
  readonly delivered: number;
  readonly failed: number;
  readonly deadLettered: number;
  readonly inFlight: number;
  readonly subscriptions: number;
  readonly journalLength: number;
  readonly oldestSeq: number;
  readonly newestSeq: number;
}
