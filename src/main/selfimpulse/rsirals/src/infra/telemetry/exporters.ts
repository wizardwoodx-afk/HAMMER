/**
 * Span exporters: console (pretty one-liner), JSONL file, and an OTLP-JSON
 * HTTP stub (POST {resourceSpans} format; batching + flush, no compression).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SpanData } from './tracing.js';

export interface SpanExporter {
  /** Export one batch of completed spans. */
  export(spans: SpanData[]): Promise<void>;
  /** Flush buffered output. */
  flush?(): Promise<void>;
  /** Shutdown. */
  shutdown(): Promise<void>;
}

/** Console exporter (stdout one-liner per span). */
export class ConsoleSpanExporter implements SpanExporter {
  async export(spans: SpanData[]): Promise<void> {
    for (const s of spans) {
      const status = s.status.code === 'error' ? ` ERR(${s.status.message ?? ''})` : '';
      console.log(
        `[trace] ${s.name} dur=${s.durationMs}ms trace=${s.traceId.slice(0, 8)} parent=${s.parentSpanId?.slice(0, 8) ?? '-'}${status}`,
      );
    }
  }

  async shutdown(): Promise<void> {
    /* nothing to flush */
  }
}

export interface JsonlExporterOptions {
  file: string;
  /** Buffer spans before appending (default 16). */
  batchSize?: number;
}

/** JSONL exporter: appends one JSON object per span. */
export class JsonlSpanExporter implements SpanExporter {
  private buffer: SpanData[] = [];
  private readonly file: string;
  private readonly batchSize: number;
  private writing: Promise<void> = Promise.resolve();

  constructor(opts: JsonlExporterOptions) {
    this.file = path.resolve(opts.file);
    this.batchSize = opts.batchSize ?? 16;
  }

  async export(spans: SpanData[]): Promise<void> {
    this.buffer.push(...spans);
    if (this.buffer.length >= this.batchSize) await this.flush();
  }

  async flush(): Promise<void> {
    if (this.buffer.length === 0) return;
    const batch = this.buffer;
    this.buffer = [];
    const text = batch.map((s) => JSON.stringify(s)).join('\n') + '\n';
    this.writing = this.writing.then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.appendFile(this.file, text, 'utf8');
    });
    await this.writing;
  }

  async shutdown(): Promise<void> {
    await this.flush();
  }
}

export interface OtlpExporterOptions {
  /** Collector endpoint (e.g. http://localhost:4318/v1/traces). */
  endpoint: string;
  /** Spans per POST batch (default 64). */
  batchSize?: number;
  headers?: Record<string, string>;
  fetchFn?: typeof fetch;
  /** When set, POST failures are logged not thrown (stub semantics). */
  tolerateFailures?: boolean;
}

/**
 * OTLP-JSON (HTTP/protobuf-free JSON) exporter stub: converts spans into
 * `resourceSpans` JSON and POSTs batches. Failures are tolerated (logged)
 * so telemetry never breaks the runtime.
 */
export class OtlpSpanExporter implements SpanExporter {
  private buffer: SpanData[] = [];
  private readonly endpoint: string;
  private readonly batchSize: number;
  private readonly headers: Record<string, string>;
  private readonly fetchFn: typeof fetch;
  private readonly tolerate: boolean;
  /** Last error seen (for health reporting). */
  lastError?: string;

  constructor(opts: OtlpExporterOptions) {
    this.endpoint = opts.endpoint;
    this.batchSize = opts.batchSize ?? 64;
    this.headers = { 'content-type': 'application/json', ...(opts.headers ?? {}) };
    this.fetchFn = opts.fetchFn ?? fetch;
    this.tolerate = opts.tolerateFailures ?? true;
  }

  async export(spans: SpanData[]): Promise<void> {
    this.buffer.push(...spans);
    while (this.buffer.length >= this.batchSize) {
      const batch = this.buffer.slice(0, this.batchSize);
      this.buffer = this.buffer.slice(this.batchSize);
      await this.post(batch);
    }
  }

  private async post(spans: SpanData[]): Promise<void> {
    const byTrace = new Map<string, SpanData[]>();
    for (const s of spans) {
      const arr = byTrace.get(s.traceId) ?? [];
      arr.push(s);
      byTrace.set(s.traceId, arr);
    }
    const payload = {
      resourceSpans: [
        {
          resource: { attributes: [{ key: 'service.name', value: { stringValue: 'rsirals' } }] },
          scopeSpans: [
            {
              scope: { name: 'rsirals.tracing' },
              spans: [...byTrace.values()].flat().map((s) => ({
                traceId: s.traceId,
                spanId: s.spanId,
                parentSpanId: s.parentSpanId ?? '',
                name: s.name,
                kind: s.kind,
                startTimeUnixNano: String(s.startMs * 1_000_000),
                endTimeUnixNano: String(s.endMs * 1_000_000),
                attributes: Object.entries(s.attributes).map(([key, v]) => ({
                  key,
                  value: typeof v === 'boolean' ? { boolValue: v } : typeof v === 'number' ? { doubleValue: v } : { stringValue: v },
                })),
                status: { code: s.status.code === 'error' ? 2 : s.status.code === 'ok' ? 1 : 0 },
              })),
            },
          ],
        },
      ],
    };
    try {
      const res = await this.fetchFn(this.endpoint, {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify(payload),
      });
      if (!res.ok) this.lastError = `OTLP POST failed: ${res.status}`;
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
      if (!this.tolerate) throw e;
    }
  }

  async flush(): Promise<void> {
    if (this.buffer.length === 0) return;
    const batch = this.buffer;
    this.buffer = [];
    await this.post(batch);
  }

  async shutdown(): Promise<void> {
    await this.flush();
  }
}

/** Fan-out exporter. */
export class MultiSpanExporter implements SpanExporter {
  constructor(private readonly exporters: SpanExporter[]) {}

  async export(spans: SpanData[]): Promise<void> {
    await Promise.all(this.exporters.map((e) => e.export(spans)));
  }

  async flush(): Promise<void> {
    await Promise.all(this.exporters.map((e) => e.flush?.() ?? Promise.resolve()));
  }

  async shutdown(): Promise<void> {
    await Promise.all(this.exporters.map((e) => e.shutdown()));
  }
}
