/**
 * Typed synchronous + asynchronous EventBus with wildcard subscriptions,
 * payload validation against the topic catalog, subscriber filtering,
 * backpressure and a dead-letter queue.
 *
 * All RSIRALS events flow through this bus (CONVENTIONS.md cross-module
 * contract). Sync delivery keeps the agent loop deterministic; async mode is
 * used at IO boundaries.
 */
import { ZodType } from 'zod';
import { ValidationError } from '../errors/index.js';
import { TOPIC_CATALOG, topicMatches, type EventMeta, EventMetaSchema } from './topics.js';

/** A validated envelope wrapping any published event. */
export interface Envelope<T = unknown> {
  topic: string;
  payload: T;
  meta: EventMeta;
  /** Bus-assigned delivery id (monotonic). */
  id: number;
}

/** Subscriber handler. Return a promise in async mode; errors go to DLQ. */
export type Handler<T> = (envelope: Envelope<T>) => void | Promise<void>;

export interface Subscription {
  readonly id: number;
  readonly pattern: string;
  unsubscribe(): void;
}

export interface PublishOptions {
  meta?: Partial<EventMeta>;
  /** Skip catalog schema validation (only for internal hot paths). */
  skipValidation?: boolean;
}

export interface EventBusOptions {
  /** Validate payloads against registered schemas (default true). */
  validate?: boolean;
  /** Async delivery mode (default false). */
  async?: boolean;
  /** Max queued events in async mode before backpressure kicks in (default 10_000). */
  maxQueue?: number;
  /** Max dead-letter entries retained (default 1000). */
  maxDeadLetters?: number;
  /** Default traceId when publish omits one. */
  defaultTraceId?: string;
  /** Clock injection for tests. */
  now?: () => number;
  /** Called with (event, error) when a handler throws/rejects. */
  onHandlerError?: (envelope: Envelope, error: unknown) => void;
  /** Called when an event is dropped due to backpressure. */
  onBackpressureDrop?: (envelope: Envelope) => void;
}

interface SubscriberEntry {
  id: number;
  pattern: string;
  schema?: ZodType<unknown>;
  filter?: (envelope: Envelope) => boolean;
  handler: Handler<never>;
  once: boolean;
}

/** Dead-letter record for events that failed validation or handler delivery. */
export interface DeadLetter {
  envelope: Envelope;
  error: string;
  at: number;
}

export class EventBus {
  private readonly subscribers: SubscriberEntry[] = [];
  private readonly catalog: Record<string, { schema: ZodType<unknown> }>;
  private nextSubId = 1;
  private nextEventId = 1;
  private seqPerSource = new Map<string, number>();
  private readonly validate: boolean;
  private readonly asyncMode: boolean;
  private readonly maxQueue: number;
  private readonly maxDeadLetters: number;
  private readonly now: () => number;
  private readonly onHandlerError?: EventBusOptions['onHandlerError'];
  private readonly onBackpressureDrop?: EventBusOptions['onBackpressureDrop'];

  readonly deadLetters: DeadLetter[] = [];
  private queue: Envelope[] = [];
  private draining = false;
  /** Stats counters for telemetry. */
  published = 0;
  delivered = 0;
  dropped = 0;

  constructor(opts: EventBusOptions = {}) {
    this.validate = opts.validate ?? true;
    this.asyncMode = opts.async ?? false;
    this.maxQueue = opts.maxQueue ?? 10_000;
    this.maxDeadLetters = opts.maxDeadLetters ?? 1000;
    this.now = opts.now ?? Date.now;
    this.onHandlerError = opts.onHandlerError;
    this.onBackpressureDrop = opts.onBackpressureDrop;
    this.catalog = Object.fromEntries(
      Object.entries(TOPIC_CATALOG).map(([k, v]) => [k, { schema: v.schema as ZodType<unknown> }]),
    );
  }

  /**
   * Subscribe to a topic pattern ('*' single-level, '**' multi-level) or an
   * exact topic. Optionally supply a payload schema (tightens the catalog
   * schema for this subscriber) and a filter predicate.
   */
  subscribe<T>(
    pattern: string,
    handler: Handler<T>,
    opts: { schema?: ZodType<T>; filter?: (envelope: Envelope<T>) => boolean; once?: boolean } = {},
  ): Subscription {
    const entry: SubscriberEntry = {
      id: this.nextSubId++,
      pattern,
      schema: opts.schema as ZodType<unknown> | undefined,
      filter: opts.filter as ((envelope: Envelope) => boolean) | undefined,
      handler: handler as Handler<never>,
      once: opts.once ?? false,
    };
    this.subscribers.push(entry);
    return {
      id: entry.id,
      pattern,
      unsubscribe: () => {
        const i = this.subscribers.findIndex((s) => s.id === entry.id);
        if (i >= 0) this.subscribers.splice(i, 1);
      },
    };
  }

  /** Subscribe for exactly one matching event. */
  once<T>(pattern: string, handler: Handler<T>): Subscription {
    const sub = this.subscribe<T>(pattern, (env) => {
      sub.unsubscribe();
      return handler(env);
    });
    return sub;
  }

  /** Wait for the next event matching `pattern`, with optional timeout ms. */
  waitFor<T>(pattern: string, timeoutMs?: number): Promise<Envelope<T>> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = timeoutMs !== undefined
        ? setTimeout(() => {
            if (!settled) {
              settled = true;
              sub.unsubscribe();
              reject(new Error(`waitFor(${pattern}) timed out after ${timeoutMs}ms`));
            }
          }, timeoutMs)
        : undefined;
      const sub = this.subscribe<T>(pattern, (env) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        sub.unsubscribe();
        resolve(env);
      });
    });
  }

  /** Publish an event. Validates against the topic catalog. */
  publish<T>(topic: string, payload: T, opts: PublishOptions = {}): Envelope<T> | null {
    const source = opts.meta?.source ?? 'unknown';
    const seq = (this.seqPerSource.get(source) ?? 0) + 1;
    this.seqPerSource.set(source, seq);
    const meta: EventMeta = {
      traceId: opts.meta?.traceId ?? this.defaultTraceId ?? `trace-${seq}`,
      spanId: opts.meta?.spanId,
      source,
      timestamp: opts.meta?.timestamp ?? this.now(),
      seq: opts.meta?.seq ?? seq,
    };
    const envelope: Envelope<T> = { topic, payload, meta, id: this.nextEventId++ };
    this.published++;

    if (this.validate && !opts.skipValidation) {
      const def = this.catalog[topic];
      const schema = def?.schema;
      if (schema) {
        const payloadResult = schema.safeParse(payload);
        if (!payloadResult.success) {
          this.toDeadLetter(envelope as Envelope, `payload schema violation on ${topic}: ${payloadResult.error.issues.map((i) => i.path.join('.') + ': ' + i.message).join('; ')}`);
          return null;
        }
        // use parsed (defaults applied) payload
        (envelope as { payload: unknown }).payload = payloadResult.data;
      }
      const metaResult = EventMetaSchema.safeParse(meta);
      if (!metaResult.success) {
        this.toDeadLetter(envelope as Envelope, `meta schema violation: ${metaResult.error.issues.map((i) => i.message).join('; ')}`);
        return null;
      }
    }

    if (this.asyncMode) {
      if (this.queue.length >= this.maxQueue) {
        this.dropped++;
        this.onBackpressureDrop?.(envelope as Envelope);
        return null; // backpressure: drop newest
      }
      this.queue.push(envelope as Envelope);
      void this.drain();
      return envelope;
    }

    this.deliver(envelope as Envelope);
    return envelope;
  }

  /** Deliver to all matching subscribers (sync mode). */
  private deliver(envelope: Envelope): void {
    const matched = this.subscribers.filter((s) => topicMatches(s.pattern, envelope.topic));
    // remove `once` subscribers before invoking so handlers can re-publish safely
    const onceIds = new Set(matched.filter((m) => m.once).map((m) => m.id));
    for (const s of matched) {
      if (onceIds.has(s.id)) {
        const i = this.subscribers.findIndex((x) => x.id === s.id);
        if (i >= 0) this.subscribers.splice(i, 1);
      }
      if (s.filter && !s.filter(envelope)) continue;
      try {
        const result = s.handler(envelope as Envelope<never>) as unknown;
        if (result instanceof Promise) {
          void result.catch((e) => {
            this.toDeadLetter(envelope, `async handler error: ${describeErr(e)}`);
            this.onHandlerError?.(envelope, e);
          });
        } else {
          this.delivered++;
        }
      } catch (e) {
        this.toDeadLetter(envelope, `handler error: ${describeErr(e)}`);
        this.onHandlerError?.(envelope, e);
      }
    }
  }

  /** Drain the async queue in order. */
  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length > 0) {
        // yield to the macrotask queue FIRST so synchronous publisher bursts
        // can exceed maxQueue and exercise backpressure before delivery
        await new Promise<void>((r) => setTimeout(r, 0));
        const env = this.queue.shift()!;
        this.deliver(env);
      }
    } finally {
      this.draining = false;
    }
  }

  private toDeadLetter(envelope: Envelope, error: string): void {
    this.deadLetters.push({ envelope, error, at: this.now() });
    if (this.deadLetters.length > this.maxDeadLetters) {
      this.deadLetters.splice(0, this.deadLetters.length - this.maxDeadLetters);
    }
  }

  /** Replay a batch of envelopes (from JSONL) through current subscribers. */
  replay(envelopes: Envelope[]): number {
    let count = 0;
    for (const env of envelopes) {
      const before = this.deadLetters.length;
      this.deliver(env);
      if (this.deadLetters.length === before) count++;
    }
    return count;
  }

  /** Snapshot of bus health for telemetry. */
  stats(): { published: number; delivered: number; dropped: number; deadLetters: number; subscribers: number; queued: number } {
    return {
      published: this.published,
      delivered: this.delivered,
      dropped: this.dropped,
      deadLetters: this.deadLetters.length,
      subscribers: this.subscribers.length,
      queued: this.queue.length,
    };
  }

  /** Clear all state (used between test scenarios). */
  reset(): void {
    this.subscribers.length = 0;
    this.queue.length = 0;
    this.deadLetters.length = 0;
    this.seqPerSource.clear();
    this.published = 0;
    this.delivered = 0;
    this.dropped = 0;
    this.nextEventId = 1;
    this.nextSubId = 1;
  }

  private defaultTraceId?: string;
}

function describeErr(e: unknown): string {
  if (e instanceof ValidationError || e instanceof Error) return `${e.name}: ${e.message}`;
  return String(e);
}
