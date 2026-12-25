/**
 * Log sinks: JSON line sink (file/JSONL-backed, for machine ingestion) and
 * pretty console sink (human-readable, colorized, for local development).
 */
import type { LogRecord } from './logger.js';
import { redactValue } from './redact.js';

export interface LogSink {
  write(record: LogRecord): void;
  /** Flush buffered output (file sinks). */
  flush?(): Promise<void>;
  /** Close and release resources. */
  close?(): Promise<void>;
}

const LEVEL_COLORS: Record<string, string> = {
  trace: '\x1b[90m',
  debug: '\x1b[36m',
  info: '\x1b[32m',
  warn: '\x1b[33m',
  error: '\x1b[31m',
  fatal: '\x1b[1;41m',
};
const RESET = '\x1b[0m';

/** Structured JSON-lines sink writing to any writable stream. */
export class JsonSink implements LogSink {
  private readonly stream: { write(s: string): void };
  private readonly pretty: boolean;

  constructor(stream: { write(s: string): void } = process.stdout, opts: { pretty?: boolean } = {}) {
    this.stream = stream;
    this.pretty = opts.pretty ?? false;
  }

  write(record: LogRecord): void {
    const safe = redactValue(record) as LogRecord;
    if (this.pretty) {
      this.stream.write(JSON.stringify(safe, null, 2) + '\n');
    } else {
      this.stream.write(JSON.stringify(safe) + '\n');
    }
  }
}

/** Human-friendly console sink with level coloring and compact context. */
export class PrettySink implements LogSink {
  private readonly stream: { write(s: string): void };
  private readonly colors: boolean;
  private readonly maxWidth: number;

  constructor(stream: { write(s: string): void } = process.stderr, opts: { colors?: boolean; maxWidth?: number } = {}) {
    this.stream = stream;
    this.colors = opts.colors ?? (typeof process !== 'undefined' && process.stderr?.isTTY === true);
    this.maxWidth = opts.maxWidth ?? 120;
  }

  write(record: LogRecord): void {
    const color = this.colors ? (LEVEL_COLORS[record.level] ?? '') : '';
    const reset = this.colors ? RESET : '';
    const time = new Date(record.timestamp).toISOString().slice(11, 23);
    const ctx = record.traceId ? ` [${record.traceId}]` : '';
    const child = record.child ? ` (${record.child})` : '';
    const fields = Object.keys(record.fields).length > 0
      ? ' ' + compactJson(record.fields, this.maxWidth)
      : '';
    const err = record.error ? ` !! ${record.error.name}: ${record.error.message}` : '';
    this.stream.write(
      `${color}${time} ${record.level.toUpperCase().padEnd(5)}${reset}${ctx}${child} ${record.message}${fields}${err}\n`,
    );
  }
}

/** In-memory ring-buffer sink for tests and diagnostics. */
export class MemorySink implements LogSink {
  readonly records: LogRecord[] = [];
  private readonly max: number;

  constructor(max = 5000) {
    this.max = max;
  }

  write(record: LogRecord): void {
    this.records.push(record);
    if (this.records.length > this.max) this.records.shift();
  }

  /** Filter records by level threshold. */
  atLevel(minLevel: string): LogRecord[] {
    const order = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];
    const min = order.indexOf(minLevel);
    return this.records.filter((r) => order.indexOf(r.level) >= min);
  }

  clear(): void {
    this.records.length = 0;
  }
}

/** No-op sink. */
export class NullSink implements LogSink {
  write(): void {
    /* discard */
  }
}

/** Compact single-line JSON with string truncation. */
function compactJson(v: unknown, maxLen: number): string {
  let s = JSON.stringify(v);
  if (s === undefined) s = '{}';
  if (s.length > maxLen) s = s.slice(0, maxLen - 3) + '…';
  return s;
}
