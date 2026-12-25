/**
 * shared/core/event-bus.ts — The in-process event spine with journaling.
 */

import type {
  AgentEvent, AgentEventName, BusHealth, DeadLetterRecord, DeadLetterReason,
  DeliveryPolicy, EventBusService, EventPriority, EventSubscription,
  PublishOptions, SubscribeOptions, SwarmClock,
} from '../types';
import { newId, nextSeq, shortHash } from './ids';

type Handler = (event: AgentEvent) => void;

/** Default delivery policy (overridable per subscription). */
export const DEFAULT_DELIVERY: DeliveryPolicy = {
  maxAttempts: 3,
  baseBackoffMs: 50,
  maxBackoffMs: 5_000,
  neverDropBelow: null,
};

interface Registration {
  readonly subscription: EventSubscription;
  readonly handler: Handler;
  readonly policy: DeliveryPolicy;
  inFlight: number;
}

/** In-process bus implementation with journal, dead letters and replay. */
export class InProcessEventBus implements EventBusService {
  private readonly registrations: Registration[] = [];
  private readonly journal: AgentEvent[] = [];
  private readonly dead: DeadLetterRecord[] = [];
  private readonly counters = { published: 0, delivered: 0, failed: 0, deadLettered: 0 };
  private seq = 0;
  private readonly journalCapacity: number;

  constructor(private readonly clock: SwarmClock, options?: { readonly journalCapacity?: number }) {
    this.journalCapacity = options?.journalCapacity ?? 20_000;
  }

  publish<P>(name: AgentEventName, payload: P, options?: PublishOptions): AgentEvent<P> {
    this.seq += 1;
    const event: AgentEvent<P> = {
      id: newId('event', nextSeq()),
      name,
      at: this.clock.now(),
      seq: this.seq,
      actor: options?.actor ?? { kind: 'system' },
      payload,
      correlationId: options?.correlationId ?? null,
      causedBy: options?.causedBy ?? [],
      priority: options?.priority ?? 'standard',
      tenantId: options?.tenantId ?? 'default',
    };
    this.journal.push(event);
    if (this.journal.length > this.journalCapacity) this.journal.shift();
    this.counters.published += 1;
    this.deliver(event);
    return event;
  }

  /** Deliver one event to all matching registrations. */
  private deliver(event: AgentEvent): void {
    for (const reg of this.registrations) {
      if (!this.matches(reg.subscription.pattern, event)) continue;
      if (reg.subscription.tenantId !== null && reg.subscription.tenantId !== event.tenantId) continue;
      if (reg.subscription.maxInFlight > 0 && reg.inFlight >= reg.subscription.maxInFlight) {
        this.deadLetter(event, 'backpressure_drop', `subscriber ${reg.subscription.subscriber} at capacity (${reg.subscription.maxInFlight})`);
        continue;
      }
      reg.inFlight += 1;
      try {
        reg.handler(event);
        this.counters.delivered += 1;
      } catch (error) {
        this.counters.failed += 1;
        const message = error instanceof Error ? error.message : String(error);
        this.deadLetter(event, 'handler_error', `handler ${reg.subscription.subscriber} failed: ${message}`);
      } finally {
        reg.inFlight -= 1;
      }
    }
  }

  /** Route an event to the dead-letter queue. */
  private deadLetter(event: AgentEvent, reason: DeadLetterReason, diagnosis: string): void {
    this.counters.deadLettered += 1;
    this.dead.push({
      deadLetterId: newId('deadLetter', nextSeq()),
      envelope: {
        envelopeId: newId('envelope', nextSeq()),
        event,
        attempts: 1,
        firstAt: event.at,
        lastAttemptAt: this.clock.now(),
        nextBackoffMs: 0,
        settled: true,
        settleReason: reason === 'handler_error' ? 'poison' : 'max_attempts',
      },
      reason,
      diagnosis,
      inspected: false,
      inspectedBy: null,
    });
    if (this.dead.length > 5_000) this.dead.shift();
  }

  /** Pattern match: exact, `module.*` prefix wildcard, or `*`. */
  private matches(pattern: string, event: AgentEvent): boolean {
    if (pattern === '*' || pattern === event.name) return true;
    if (pattern.endsWith('*')) {
      const prefix = pattern.slice(0, -1);
      return event.name.startsWith(prefix);
    }
    return false;
  }

  subscribe(
    pattern: AgentEventName | string,
    subscriber: string,
    handler: (event: AgentEvent) => void,
    options?: SubscribeOptions,
  ): () => void {
    const subscription: EventSubscription = {
      subscriptionId: newId('event', nextSeq()),
      pattern,
      subscriber,
      tenantId: options?.tenantId ?? null,
      maxInFlight: options?.maxInFlight ?? 0,
      createdAt: this.clock.now(),
    };
    const reg: Registration = {
      subscription,
      handler,
      policy: { ...DEFAULT_DELIVERY, ...options?.delivery },
      inFlight: 0,
    };
    this.registrations.push(reg);
    return () => {
      const index = this.registrations.indexOf(reg);
      if (index >= 0) this.registrations.splice(index, 1);
    };
  }

  replay(fromSeq: number, pattern: string, limit: number): readonly AgentEvent[] {
    const out: AgentEvent[] = [];
    for (const event of this.journal) {
      if (event.seq < fromSeq) continue;
      if (!this.matches(pattern, event)) continue;
      out.push(event);
      if (out.length >= limit) break;
    }
    return out;
  }

  recent(limit: number, pattern?: string): readonly AgentEvent[] {
    if (pattern === undefined) return this.journal.slice(-limit);
    return this.journal.filter((e) => this.matches(pattern, e)).slice(-limit);
  }

  health(): BusHealth {
    return {
      published: this.counters.published,
      delivered: this.counters.delivered,
      failed: this.counters.failed,
      deadLettered: this.counters.deadLettered,
      inFlight: this.registrations.reduce((sum, r) => sum + r.inFlight, 0),
      subscriptions: this.registrations.length,
      journalLength: this.journal.length,
      oldestSeq: this.journal.length > 0 ? (this.journal[0]?.seq ?? 0) : 0,
      newestSeq: this.seq,
    };
  }

  subscriptions(): readonly EventSubscription[] {
    return this.registrations.map((r) => r.subscription);
  }

  deadLetters(limit: number): readonly DeadLetterRecord[] {
    return this.dead.slice(-limit);
  }

  inspectDeadLetter(deadLetterId: string, requeue: boolean, operatorId: string): DeadLetterRecord | null {
    const record = this.dead.find((d) => d.deadLetterId === deadLetterId) ?? null;
    if (record === null) return null;
    const patched: DeadLetterRecord = { ...record, inspected: true, inspectedBy: operatorId };
    const index = this.dead.indexOf(record);
    this.dead[index] = patched;
    if (requeue) this.deliver(patched.envelope.event);
    return patched;
  }

  journalSnapshot(): readonly AgentEvent[] {
    return [...this.journal];
  }

  restoreJournal(events: readonly AgentEvent[]): void {
    this.journal.length = 0;
    for (const event of events) this.journal.push(event);
    this.seq = events.length > 0 ? (events[events.length - 1]?.seq ?? 0) : 0;
  }

  clear(): void {
    this.journal.length = 0;
    this.dead.length = 0;
    this.counters.published = 0;
    this.counters.delivered = 0;
    this.counters.failed = 0;
    this.counters.deadLettered = 0;
  }
}

/** Priority ranking for floor comparisons. */
function priorityRank(priority: EventPriority): number {
  switch (priority) {
    case 'critical': return 3;
    case 'urgent': return 2;
    case 'standard': return 1;
    case 'signal': return 0;
  }
}

/** Build a correlation id for a logical flow. */
export function newCorrelationId(): string {
  return `cor_${shortHash(`cor:${nextSeq()}`)}`;
}
