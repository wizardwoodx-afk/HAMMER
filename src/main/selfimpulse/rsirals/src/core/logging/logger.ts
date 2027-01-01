/**
 * Structured logger with levels, child loggers, trace-id propagation and
 * pluggable sinks. Every module logs through this; PII is redacted at the
 * sink boundary, never by callers.
 */
import { getClock } from '../utils/clock.js';
import type { LogSink } from './sinks.js';
import { NullSink } from './sinks.js';

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

const LEVEL_ORDER: Record<LogLevel, number> = {
  trace: 0,
  debug: 1,
  info: 2,
  warn: 3,
  error: 4,
  fatal: 5,
};

export interface LogRecord {
  level: LogLevel;
  message: string;
  timestamp: number;
  traceId?: string;
  child?: string;
  fields: Record<string, unknown>;
  error?: { name: string; message: string; code?: string; details?: Record<string, unknown> };
}

export interface LoggerOptions {
  /** Minimum level to emit (default 'info'). */
  level?: LogLevel;
  /** Sink receiving every emitted record (default NullSink). */
  sink?: LogSink;
  /** Trace id attached to all records from this logger. */
  traceId?: string;
  /** Child name (set automatically by `.child()`). */
  child?: string;
  /** Fields merged into every record. */
  baseFields?: Record<string, unknown>;
}

export class Logger {
  private level: LogLevel;
  private sink: LogSink;
  private readonly traceId?: string;
  private readonly childName?: string;
  private readonly baseFields: Record<string, unknown>;

  constructor(opts: LoggerOptions = {}) {
    this.level = opts.level ?? 'info';
    this.sink = opts.sink ?? new NullSink();
    this.traceId = opts.traceId;
    this.childName = opts.child;
    this.baseFields = opts.baseFields ?? {};
  }

  /** Change the minimum level at runtime. */
  setLevel(level: LogLevel): void {
    this.level = level;
  }

  getLevel(): LogLevel {
    return this.level;
  }

  /** Replace the sink (e.g. install file sink after startup). */
  setSink(sink: LogSink): void {
    this.sink = sink;
  }

  /** Create a child logger with a name and additional bound fields. */
  child(name: string, fields: Record<string, unknown> = {}): Logger {
    return new Logger({
      level: this.level,
      sink: this.sink,
      traceId: this.traceId,
      child: this.childName ? `${this.childName}.${name}` : name,
      baseFields: { ...this.baseFields, ...fields },
    });
  }

  /** Same logger bound to a new trace id. */
  withTraceId(traceId: string): Logger {
    return new Logger({
      level: this.level,
      sink: this.sink,
      traceId,
      child: this.childName,
      baseFields: this.baseFields,
    });
  }

  trace(msg: string, fields?: Record<string, unknown>): void {
    this.emit('trace', msg, fields);
  }
  debug(msg: string, fields?: Record<string, unknown>): void {
    this.emit('debug', msg, fields);
  }
  info(msg: string, fields?: Record<string, unknown>): void {
    this.emit('info', msg, fields);
  }
  warn(msg: string, fields?: Record<string, unknown>): void {
    this.emit('warn', msg, fields);
  }
  error(msg: string, error?: unknown, fields?: Record<string, unknown>): void {
    this.emit('error', msg, fields, error);
  }
  fatal(msg: string, error?: unknown, fields?: Record<string, unknown>): void {
    this.emit('fatal', msg, fields, error);
  }

  private emit(level: LogLevel, message: string, fields?: Record<string, unknown>, error?: unknown): void {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[this.level]) return;
    const record: LogRecord = {
      level,
      message,
      timestamp: getClock().now(),
      traceId: this.traceId,
      child: this.childName,
      fields: { ...this.baseFields, ...(fields ?? {}) },
      error: error !== undefined ? serializeError(error) : undefined,
    };
    try {
      this.sink.write(record);
    } catch {
      // never let logging break the caller; drop the record
    }
  }
}

/** Normalize unknown thrown values into the record error shape. */
export function serializeError(e: unknown): LogRecord['error'] {
  if (e instanceof Error) {
    const code = (e as { code?: string }).code;
    const details = (e as { details?: Record<string, unknown> }).details;
    return { name: e.name, message: e.message, ...(code !== undefined ? { code } : {}), ...(details !== undefined ? { details } : {}) };
  }
  return { name: 'NonError', message: String(e) };
}

/** Parse a level name (case-insensitive); defaults to 'info'. */
export function parseLogLevel(s: string | undefined): LogLevel {
  const l = (s ?? '').toLowerCase();
  return (['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const).find((x) => x === l) ?? 'info';
}
