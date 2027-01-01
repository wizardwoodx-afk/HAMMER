/**
 * shared/core/logger.ts — Structured, in-memory ring logger.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** One log entry. */
export interface LogEntry {
  readonly at: string;
  readonly level: LogLevel;
  readonly origin: string;
  readonly message: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

/** Ring-buffer logger with scoped children. */
export class SwarmLogger {
  private readonly ring: LogEntry[] = [];
  private readonly capacity: number;
  private counters: Record<LogLevel, number> = { debug: 0, info: 0, warn: 0, error: 0 };

  constructor(capacity = 2_000) {
    this.capacity = capacity;
  }

  /** Emit a log entry into the ring. */
  log(level: LogLevel, origin: string, message: string, fields?: Record<string, unknown>): void {
    this.counters[level] += 1;
    this.ring.push({ at: new Date().toISOString(), level, origin, message, fields: fields ?? {} });
    if (this.ring.length > this.capacity) this.ring.shift();
  }

  /** Recent entries, newest last, optionally filtered by level floor. */
  recent(limit: number, floor?: LogLevel): readonly LogEntry[] {
    const filtered = floor === undefined ? this.ring : this.ring.filter((e) => levelRank(e.level) >= levelRank(floor));
    return filtered.slice(-limit);
  }

  /** Counters per level. */
  stats(): Readonly<Record<LogLevel, number>> {
    return { ...this.counters };
  }

  /** Clear the ring (tests). */
  clear(): void {
    this.ring.length = 0;
    this.counters = { debug: 0, info: 0, warn: 0, error: 0 };
  }
}

function levelRank(level: LogLevel): number {
  switch (level) {
    case 'debug': return 0;
    case 'info': return 1;
    case 'warn': return 2;
    case 'error': return 3;
  }
}

/** The platform-wide logger singleton. */
export const logger = new SwarmLogger();

/** A scoped logger bound to one origin label. */
export function scopedLogger(origin: string): {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
} {
  return {
    debug: (message, fields) => logger.log('debug', origin, message, fields),
    info: (message, fields) => logger.log('info', origin, message, fields),
    warn: (message, fields) => logger.log('warn', origin, message, fields),
    error: (message, fields) => logger.log('error', origin, message, fields),
  };
}
