/** Log severity levels. */
export const LogLevel = {
  Debug: 10,
  Info: 20,
  Warn: 30,
  Error: 40,
  Silent: 99,
} as const;

export type LogLevelValue = (typeof LogLevel)[keyof typeof LogLevel];

/** One captured log line. */
export interface LogLine {
  readonly at: number;
  readonly level: LogLevelValue;
  readonly namespace: string;
  readonly message: string;
  readonly data?: unknown;
}

/** Health probe result. */
export interface HealthReport {
  readonly healthy: boolean;
  readonly detail: string;
}

/** A namespaced logger. */
export interface Logger {
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
  child(namespace: string): Logger;
}

/** A monotonic counter set. */
export interface Counters {
  increment(name: string, by?: number): void;
  value(name: string): number;
  all(): Readonly<Record<string, number>>;
  reset(): void;
}

/** Convert a level to its lowercase name. */
export function levelName(level: LogLevelValue): string {
  switch (level) {
    case LogLevel.Debug:
      return 'debug';
    case LogLevel.Info:
      return 'info';
    case LogLevel.Warn:
      return 'warn';
    case LogLevel.Error:
      return 'error';
    default:
      return 'silent';
  }
}

/**
 * The diagnostics hub. Owns a bounded log ring and a counter set.
 */
export class DiagnosticsHub {
  private minLevel: LogLevelValue;
  private readonly ring: LogLine[] = [];
  private readonly ringCapacity = 256;
  private readonly counterMap = new Map<string, number>();
  private bootedAt: number | null = null;
  private readonly sinks: ((line: LogLine) => void)[];

  constructor(debug = false) {
    this.minLevel = debug ? LogLevel.Debug : LogLevel.Info;
    this.sinks = [];
  }

  /** Attach an additional log sink (e.g. console during development). */
  addSink(sink: (line: LogLine) => void): void {
    this.sinks.push(sink);
  }

  /** Mark the boot moment (for uptime-style metrics). */
  markBoot(): void {
    this.bootedAt = Date.now();
  }

  /** Create a namespaced logger. */
  logger(namespace: string): Logger {
    const hub = this;
    const log = (level: LogLevelValue, message: string, data?: unknown): void => {
      if (level < hub.minLevel) return;
      const line: LogLine = { at: Date.now(), level, namespace, message, data };
      if (hub.ring.length >= hub.ringCapacity) {
        hub.ring.shift();
      }
      hub.ring.push(line);
      for (const sink of hub.sinks) {
        try {
          sink(line);
        } catch {
          // A broken sink must never break the engine.
        }
      }
    };
    return {
      debug: (message, data) => log(LogLevel.Debug, message, data),
      info: (message, data) => log(LogLevel.Info, message, data),
      warn: (message, data) => log(LogLevel.Warn, message, data),
      error: (message, data) => log(LogLevel.Error, message, data),
      child: (childNs: string) => hub.logger(`${namespace}.${childNs}`),
    };
  }

  /** The shared counter set. */
  get counters(): Counters {
    const hub = this;
    return {
      increment(name: string, by = 1): void {
        hub.counterMap.set(name, (hub.counterMap.get(name) ?? 0) + by);
      },
      value(name: string): number {
        return hub.counterMap.get(name) ?? 0;
      },
      all(): Readonly<Record<string, number>> {
        return Object.fromEntries(hub.counterMap);
      },
      reset(): void {
        hub.counterMap.clear();
      },
    };
  }

  /** Recent log lines, oldest first. */
  recentLines(limit = 100): readonly LogLine[] {
    return hubTail(this.ring, limit);
  }

  /** Lines at or above a level. */
  linesAtOrAbove(level: LogLevelValue, limit = 100): readonly LogLine[] {
    return hubTail(
      this.ring.filter((l) => l.level >= level),
      limit,
    );
  }

  /** Snapshot of all counters. */
  snapshot(): { counters: Readonly<Record<string, number>>; bootMs: number } {
    return {
      counters: Object.fromEntries(this.counterMap),
      bootMs: this.bootedAt ?? 0,
    };
  }

  /** Adjust minimum level at runtime. */
  setMinLevel(level: LogLevelValue): void {
    this.minLevel = level;
  }
}

function hubTail(lines: readonly LogLine[], limit: number): readonly LogLine[] {
  if (lines.length <= limit) return [...lines];
  return lines.slice(lines.length - limit);
}

/** Format a log line for a plain-text sink. */
export function formatLogLine(line: LogLine): string {
  const ts = new Date(line.at).toISOString();
  const lvl = levelName(line.level).toUpperCase().padEnd(5);
  const ns = line.namespace.padEnd(24);
  const data = line.data === undefined ? '' : ` ${safeStringify(line.data)}`;
  return `${ts} ${lvl} [${ns}] ${line.message}${data}`;
}

/** JSON stringify that never throws. */
export function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return '<unserializable>';
  }
}
