/**
 * OpenTelemetry-style tracing: spans with attributes, status, events, W3C
 * traceparent propagation, a Tracer with sampling, and context-manager-free
 * explicit span lifecycle (Electron-main friendly: no AsyncLocalStorage).
 */
import { randomHex } from '../../core/utils/crypto.js';

/** Span kinds (OTel subset). */
export type SpanKind = 'internal' | 'server' | 'client' | 'producer' | 'consumer';

/** Span status. */
export interface SpanStatus {
  code: 'unset' | 'ok' | 'error';
  message?: string;
}

/** Span event (point-in-time annotation). */
export interface SpanEvent {
  name: string;
  at: number;
  attributes?: Record<string, string | number | boolean>;
}

/** Completed span (export shape). */
export interface SpanData {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: SpanKind;
  startMs: number;
  endMs: number;
  durationMs: number;
  attributes: Record<string, string | number | boolean>;
  events: SpanEvent[];
  status: SpanStatus;
  /** W3C traceparent for this span. */
  traceparent: string;
}

/** Parse a W3C traceparent header: `00-<32hex>-<16hex>-<2hex>`. */
export function parseTraceparent(tp: string): { traceId: string; spanId: string; sampled: boolean } | null {
  const m = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/.exec(tp);
  if (!m) return null;
  return { traceId: m[1]!, spanId: m[2]!, sampled: parseInt(m[3]!, 16) === 1 };
}

/** Format a traceparent header from ids + flags. */
export function formatTraceparent(traceId: string, spanId: string, sampled: boolean): string {
  return `00-${traceId}-${spanId}-${sampled ? '01' : '00'}`;
}

export interface SpanOptions {
  traceId?: string;
  parentSpanId?: string;
  kind?: SpanKind;
  attributes?: Record<string, string | number | boolean>;
  sampled?: boolean;
}

/** A mutable in-flight span. */
export class Span {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly name: string;
  readonly kind: SpanKind;
  readonly startMs: number;
  private attributes: Record<string, string | number | boolean>;
  private events: SpanEvent[] = [];
  private status: SpanStatus = { code: 'unset' };
  private ended = false;
  private readonly sampled: boolean;
  private readonly finish: (span: Span) => void;

  constructor(
    name: string,
    opts: SpanOptions,
    now: number,
    onFinish: (span: Span) => void,
  ) {
    this.name = name;
    this.traceId = opts.traceId ?? randomHex(16);
    this.spanId = randomHex(8);
    this.parentSpanId = opts.parentSpanId;
    this.kind = opts.kind ?? 'internal';
    this.attributes = { ...(opts.attributes ?? {}) };
    this.startMs = now;
    this.sampled = opts.sampled ?? true;
    this.finish = onFinish;
  }

  setAttribute(key: string, value: string | number | boolean): this {
    if (!this.ended) this.attributes[key] = value;
    return this;
  }

  setAttributes(attrs: Record<string, string | number | boolean>): this {
    for (const [k, v] of Object.entries(attrs)) this.setAttribute(k, v);
    return this;
  }

  addEvent(name: string, attributes?: Record<string, string | number | boolean>): this {
    if (!this.ended) this.events.push({ name, at: Date.now(), attributes });
    return this;
  }

  markOk(message?: string): this {
    this.status = { code: 'ok', message };
    return this;
  }

  markError(message: string): this {
    this.status = { code: 'error', message };
    return this;
  }

  /** End the span; exports it via the Tracer. */
  end(): SpanData {
    if (this.ended) return this.toData(0);
    this.ended = true;
    if (this.status.code === 'unset') this.status = { code: 'ok' };
    this.finish(this);
    return this.toData(Date.now());
  }

  toData(endMs: number): SpanData {
    return {
      traceId: this.traceId,
      spanId: this.spanId,
      parentSpanId: this.parentSpanId,
      name: this.name,
      kind: this.kind,
      startMs: this.startMs,
      endMs,
      durationMs: Math.max(0, endMs - this.startMs),
      attributes: { ...this.attributes },
      events: [...this.events],
      status: { ...this.status },
      traceparent: formatTraceparent(this.traceId, this.spanId, this.sampled),
    };
  }

  get isSampled(): boolean {
    return this.sampled;
  }
}

export interface TracerOptions {
  /** Sampling rate in [0,1] (default 1). */
  sampleRate?: number;
  serviceName?: string;
  /** Export sink; called per completed sampled span. */
  exporter?: (span: SpanData) => void;
  /** Trace ids to propagate (root decision) when inbound traceparent exists. */
  now?: () => number;
}

/**
 * Tracer: create spans with `startSpan`, end them to export. Child spans
 * inherit traceId + parentSpanId. Sampling is decided at the ROOT span.
 */
export class Tracer {
  private readonly sampleRate: number;
  private readonly serviceName: string;
  private readonly exporter?: (span: SpanData) => void;
  private readonly now: () => number;
  private completed: SpanData[] = [];

  constructor(opts: TracerOptions = {}) {
    this.sampleRate = opts.sampleRate ?? 1.0;
    this.serviceName = opts.serviceName ?? 'rsirals';
    this.exporter = opts.exporter;
    this.now = opts.now ?? Date.now;
  }

  /** Start a (possibly child) span. */
  startSpan(name: string, opts: SpanOptions = {}): Span {
    const sampled = opts.sampled ?? (opts.traceId === undefined ? Math.random() < this.sampleRate : true);
    return new Span(
      name,
      { ...opts, sampled },
      this.now(),
      (span) => {
        const data = span.toData(this.now());
        data.attributes['service.name'] = this.serviceName;
        this.completed.push(data);
        if (this.completed.length > 10_000) this.completed.splice(0, 2000);
        this.exporter?.(data);
      },
    );
  }

  /** Start a child span from an active span. */
  child(name: string, parent: Span, opts: SpanOptions = {}): Span {
    return this.startSpan(name, {
      ...opts,
      traceId: parent.traceId,
      parentSpanId: parent.spanId,
      sampled: parent.isSampled,
    });
  }

  /** Traceparent header of a span (for propagating to downstream calls). */
  static traceparent(span: Span): string {
    return span.toData(Date.now()).traceparent;
  }

  /** Completed spans buffer. */
  endedSpans(): SpanData[] {
    return [...this.completed];
  }

  /** Run a function inside a span, marking error status on throw. */
  async withSpan<T>(
    name: string,
    opts: SpanOptions,
    fn: (span: Span) => Promise<T>,
  ): Promise<T> {
    const span = this.startSpan(name, opts);
    try {
      const result = await fn(span);
      span.markOk();
      return result;
    } catch (e) {
      span.markError(e instanceof Error ? e.message : String(e));
      throw e;
    } finally {
      span.end();
    }
  }
}
