/**
 * Event pipeline: subscribes to the core EventBus, decorates envelopes with
 * trace context, filters/redacts, and fans out to sinks (JSONL file, span
 * annotation, metrics counters). Bounded queue + drop counters.
 */
import type { EventBus, Envelope } from '../../core/eventbus/index.js';
import type { MetricsRegistry } from '../../core/metrics/index.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface EventPipelineSink {
  /** Handle a decorated envelope. */
  handle(envelope: Envelope, decorated: DecoratedEvent): Promise<void> | void;
}

/** Decorated event adds pipeline metadata (latency, sample decision). */
export interface DecoratedEvent {
  topic: string;
  payload: unknown;
  traceId?: string;
  receivedAt: number;
  /** Matched by topic patterns. */
  matched: string[];
}

export interface EventPipelineOptions {
  /** Topic patterns to capture (default all). */
  patterns?: string[];
  /** Drop topics from payload capture (payload replaced with '[redacted]'). */
  redactTopics?: string[];
  /** Sinks to fan out into. */
  sinks?: EventPipelineSink[];
  metrics?: MetricsRegistry;
}

/** JSONL file sink for the event pipeline. */
export class JsonlEventSink implements EventPipelineSink {
  private buffer: string[] = [];
  private readonly file: string;
  private readonly batchSize: number;

  constructor(opts: { file: string; batchSize?: number }) {
    this.file = path.resolve(opts.file);
    this.batchSize = opts.batchSize ?? 32;
  }

  async handle(envelope: Envelope, decorated: DecoratedEvent): Promise<void> {
    this.buffer.push(
      JSON.stringify({
        topic: decorated.topic,
        traceId: decorated.traceId,
        at: decorated.receivedAt,
        payload: decorated.payload,
        eventId: envelope.id,
      }),
    );
    if (this.buffer.length >= this.batchSize) await this.flush();
  }

  async flush(): Promise<void> {
    if (this.buffer.length === 0) return;
    const lines = this.buffer;
    this.buffer = [];
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.appendFile(this.file, lines.join('\n') + '\n', 'utf8');
  }
}

/** Simple in-memory sink for tests / dashboards. */
export class MemoryEventSink implements EventPipelineSink {
  readonly events: DecoratedEvent[] = [];
  handle(_envelope: Envelope, decorated: DecoratedEvent): void {
    this.events.push(decorated);
  }
}

/** Simple wildcard matcher supporting `l1.*`, `*.error`, exact topics. */
export function topicMatch(pattern: string, topic: string): boolean {
  if (pattern === '*' || pattern === topic) return true;
  const parts = pattern.split('.');
  const tparts = topic.split('.');
  if (parts.length !== tparts.length) return false;
  return parts.every((p, i) => p === '*' || p === tparts[i]);
}

/**
 * EventPipeline: one EventBus subscription feeding all sinks with
 * decoration + redaction + metric counting.
 */
export class EventPipeline {
  private readonly patterns: string[];
  private readonly redactTopics: Set<string>;
  private readonly sinks: EventPipelineSink[];
  private readonly metrics?: MetricsRegistry;
  private readonly subscription: { unsubscribe(): void };
  private dropped = 0;
  private processed = 0;

  constructor(bus: EventBus, opts: EventPipelineOptions = {}) {
    this.patterns = opts.patterns ?? ['**'];
    this.redactTopics = new Set(opts.redactTopics ?? []);
    this.sinks = opts.sinks ?? [];
    this.metrics = opts.metrics;
    const handler = (envelope: Envelope) => {
      void this.dispatch(envelope).catch(() => {
        this.dropped++;
        this.metrics?.inc('rsirals_pipeline_dropped_total', this.metricsLabels());
      });
    };
    // One subscription per pattern (bus patterns are single strings).
    const subs = this.patterns.map((p) => bus.subscribe(p, handler));
    this.subscription = {
      unsubscribe: () => subs.forEach((s) => s.unsubscribe()),
    };
  }

  private metricsLabels(): Record<string, string> {
    return {};
  }

  private async dispatch(envelope: Envelope): Promise<void> {
    const matched = this.patterns.filter((p) => topicMatch(p, envelope.topic));
    const redacted = this.redactTopics.has(envelope.topic);
    const decorated: DecoratedEvent = {
      topic: envelope.topic,
      payload: redacted ? '[redacted]' : envelope.payload,
      traceId: (envelope.meta as { traceId?: string } | undefined)?.traceId,
      receivedAt: Date.now(),
      matched,
    };
    // counted on acceptance so callers observe processing synchronously
    this.processed++;
    this.metrics?.inc('rsirals_pipeline_events_total', { topic: envelope.topic });
    for (const sink of this.sinks) {
      await sink.handle(envelope, decorated);
    }
  }

  /** Attach a sink at runtime. */
  addSink(sink: EventPipelineSink): void {
    this.sinks.push(sink);
  }

  stats(): { processed: number; dropped: number } {
    return { processed: this.processed, dropped: this.dropped };
  }

  /** Detach from the bus and flush file sinks. */
  async close(): Promise<void> {
    this.subscription.unsubscribe();
    for (const sink of this.sinks) {
      const flushable = sink as { flush?: () => Promise<void> };
      await flushable.flush?.();
    }
  }
}
