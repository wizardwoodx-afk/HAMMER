/**
 * OTLP-JSON logs exporter stub + JSONL log-record sink (OpenTelemetry logs
 * data model subset): severity-number mapping, resource attributes, batching
 * with flush/shutdown semantics, failure tolerance like the traces exporter.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

/** Severity numbers per the OTLP logs spec subset we emit. */
export const SEVERITY_NUMBERS = {
  trace: 1,
  debug: 5,
  info: 9,
  warn: 13,
  error: 17,
  fatal: 21,
} as const;

export type LogSeverity = keyof typeof SEVERITY_NUMBERS;

/** A structured log record. */
export interface LogRecord {
  at: number;
  severity: LogSeverity;
  /** Body text. */
  message: string;
  /** Optional emitting scope (module/logger name). */
  scope?: string;
  attributes?: Record<string, string | number | boolean>;
  traceId?: string;
  spanId?: string;
}

/** Shared exporter interface for log sinks. */
export interface LogExporter {
  export(records: LogRecord[]): Promise<void>;
  flush(): Promise<void>;
  shutdown(): Promise<void>;
}

/** Append log records to a JSONL file with batching. */
export class JsonlLogExporter implements LogExporter {
  private buffer: LogRecord[] = [];
  private readonly file: string;
  private readonly batchSize: number;

  constructor(opts: { file: string; batchSize?: number }) {
    this.file = path.resolve(opts.file);
    this.batchSize = opts.batchSize ?? 64;
  }

  async export(records: LogRecord[]): Promise<void> {
    this.buffer.push(...records);
    if (this.buffer.length >= this.batchSize) await this.flush();
  }

  async flush(): Promise<void> {
    if (this.buffer.length === 0) return;
    const lines = this.buffer;
    this.buffer = [];
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.appendFile(this.file, lines.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  }

  async shutdown(): Promise<void> {
    await this.flush();
  }
}

interface OtlpLogRecordJson {
  timeUnixNano: string;
  severityNumber: number;
  severityText: string;
  body: { stringValue: string };
  attributes?: Array<{ key: string; value: Record<string, string | number | boolean> }>;
  traceId?: string;
  spanId?: string;
}

/** Post OTLP-JSON log payloads to a collector endpoint (stub-compatible). */
export class OtlpLogExporter implements LogExporter {
  private buffer: LogRecord[] = [];
  private readonly endpoint: string;
  private readonly batchSize: number;
  private readonly fetchFn: typeof fetch;
  private readonly serviceName: string;
  /** Last export error (tolerated, for health reporting). */
  lastError: string | null = null;

  constructor(opts: {
    endpoint: string;
    batchSize?: number;
    fetchFn?: typeof fetch;
    serviceName?: string;
  }) {
    this.endpoint = opts.endpoint;
    this.batchSize = opts.batchSize ?? 32;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.serviceName = opts.serviceName ?? 'rsirals';
  }

  async export(records: LogRecord[]): Promise<void> {
    this.buffer.push(...records);
    if (this.buffer.length >= this.batchSize) await this.flush();
  }

  /** OTLP-JSON payload for the buffered records. */
  buildPayload(records: LogRecord[]): Record<string, unknown> {
    return {
      resourceLogs: [
        {
          resource: { attributes: [{ key: 'service.name', value: { stringValue: this.serviceName } }] },
          scopeLogs: [
            {
              scope: { name: 'rsirals.telemetry' },
              logRecords: records.map(toOtlpLogRecord),
            },
          ],
        },
      ],
    };
  }

  async flush(): Promise<void> {
    if (this.buffer.length === 0) return;
    const records = this.buffer;
    this.buffer = [];
    try {
      const res = await this.fetchFn(this.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(this.buildPayload(records)),
      });
      if (!res.ok) this.lastError = `otlp logs post failed with status ${res.status}`;
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
    }
  }

  async shutdown(): Promise<void> {
    await this.flush();
  }
}

function toAttributeValue(v: string | number | boolean): Record<string, string | number | boolean> {
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { intValue: v } : { doubleValue: v };
  return { boolValue: v };
}

function toOtlpLogRecord(r: LogRecord): OtlpLogRecordJson {
  const out: OtlpLogRecordJson = {
    timeUnixNano: String(r.at * 1_000_000),
    severityNumber: SEVERITY_NUMBERS[r.severity],
    severityText: r.severity,
    body: { stringValue: r.message },
  };
  if (r.attributes) {
    out.attributes = Object.entries(r.attributes).map(([key, value]) => ({ key, value: toAttributeValue(value) }));
  }
  if (r.traceId) out.traceId = r.traceId;
  if (r.spanId) out.spanId = r.spanId;
  return out;
}

/** Fan-out log exporter. */
export class MultiLogExporter implements LogExporter {
  constructor(private readonly exporters: LogExporter[]) {}

  async export(records: LogRecord[]): Promise<void> {
    await Promise.all(this.exporters.map((e) => e.export(records)));
  }

  async flush(): Promise<void> {
    await Promise.all(this.exporters.map((e) => e.flush()));
  }

  async shutdown(): Promise<void> {
    await Promise.all(this.exporters.map((e) => e.shutdown()));
  }
}
