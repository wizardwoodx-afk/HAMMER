import type { EngineEvent, EventName, EpochMs, Sequence } from '../foundation.js';

/** A handler receiving published events. */
export type BusHandler<T = unknown> = (event: EngineEvent<T>) => void | Promise<void>;

/** Subscription handle returned by `subscribe`. */
export interface BusSubscription {
  /** Stop receiving events. Idempotent. */
  unsubscribe(): void;
  /** True when the subscription is no longer active. */
  readonly active: boolean;
  /** Diagnostic label of this subscription. */
  readonly label: string;
}

/** Handler registration record (internal bookkeeping). */
interface Registration {
  readonly id: number;
  readonly label: string;
  readonly pattern: EventPattern;
  readonly handler: BusHandler;
  active: boolean;
  delivered: number;
  errors: number;
}

/** An event name pattern: exact, prefix ("memory.*"), or wildcard ("*"). */
export type EventPattern = string;

/** Match an event name against a pattern. */
export function matchesPattern(pattern: EventPattern, name: EventName): boolean {
  if (pattern === '*') return true;
  if (pattern.endsWith('*')) {
    const prefix = pattern.slice(0, -1);
    return name.startsWith(prefix);
  }
  return pattern === name;
}

/** Diagnostics snapshot for the bus. */
export interface BusDiagnostics {
  readonly published: number;
  readonly delivered: number;
  readonly handlerErrors: number;
  readonly activeSubscriptions: number;
  readonly topPatterns: readonly { readonly pattern: string; readonly subscribers: number }[];
}

/**
 * The bus implementation. Construct one per engine process; pass it to every
 * subsystem that needs to observe engine life.
 */
export class EventBus {
  private readonly registrations = new Map<number, Registration>();
  private nextRegistrationId = 1;
  private seq: Sequence = 0;
  private published = 0;
  private delivered = 0;
  private handlerErrors = 0;
  private readonly errorSink: (label: string, error: unknown, name: EventName) => void;

  constructor(
    errorSink: (label: string, error: unknown, name: EventName) => void = (label, error, name) => {
      const message = error instanceof Error ? error.message : String(error);
      // Default sink is intentionally silent in production; diagnostics wires
      // a loud sink in during boot.
      void label;
      void message;
      void name;
    },
  ) {
    this.errorSink = errorSink;
  }

  /** Publish an event to all matching subscribers. */
  publish<T>(name: EventName, payload: T, subsystem: string): EngineEvent<T> {
    const event: EngineEvent<T> = {
      name,
      payload,
      at: Date.now(),
      seq: ++this.seq,
      subsystem,
    };
    this.published++;
    for (const reg of this.registrations.values()) {
      if (!reg.active) continue;
      if (!matchesPattern(reg.pattern, name)) continue;
      this.delivered++;
      reg.delivered++;
      try {
        const maybe = reg.handler(event);
        if (maybe && typeof (maybe as Promise<void>).then === 'function') {
          (maybe as Promise<void>).catch((error: unknown) => {
            reg.errors++;
            this.handlerErrors++;
            this.errorSink(reg.label, error, name);
          });
        }
      } catch (error) {
        reg.errors++;
        this.handlerErrors++;
        this.errorSink(reg.label, error, name);
      }
    }
    return event;
  }

  /** Subscribe to events matching a pattern. */
  subscribe(pattern: EventPattern, handler: BusHandler, label?: string): BusSubscription {
    const id = this.nextRegistrationId++;
    const reg: Registration = {
      id,
      label: label ?? `sub-${id}`,
      pattern,
      handler,
      active: true,
      delivered: 0,
      errors: 0,
    };
    this.registrations.set(id, reg);
    return {
      unsubscribe: () => {
        reg.active = false;
        this.registrations.delete(id);
      },
      get active(): boolean {
        return reg.active;
      },
      get label(): string {
        return reg.label;
      },
    };
  }

  /** Subscribe once, then auto-unsubscribe. */
  once(pattern: EventPattern, handler: BusHandler, label?: string): BusSubscription {
    const sub = this.subscribe(
      pattern,
      (event) => {
        sub.unsubscribe();
        return handler(event);
      },
      label ?? `once-${pattern}`,
    );
    return sub;
  }

  /** Wait for the next event matching a pattern (with timeout). */
  waitFor(pattern: EventPattern, timeoutMs: number): Promise<EngineEvent | null> {
    return new Promise((resolve) => {
      let settled = false;
      const sub = this.subscribe(
        pattern,
        (event) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          sub.unsubscribe();
          resolve(event);
        },
        `wait-${pattern}`,
      );
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        sub.unsubscribe();
        resolve(null);
      }, timeoutMs);
    });
  }

  /** Count of currently active subscriptions. */
  get subscriptionCount(): number {
    let n = 0;
    for (const reg of this.registrations.values()) {
      if (reg.active) n++;
    }
    return n;
  }

  /** Snapshot diagnostics. */
  diagnostics(): BusDiagnostics {
    const byPattern = new Map<string, number>();
    for (const reg of this.registrations.values()) {
      if (!reg.active) continue;
      byPattern.set(reg.pattern, (byPattern.get(reg.pattern) ?? 0) + 1);
    }
    const topPatterns = [...byPattern.entries()]
      .map(([pattern, subscribers]) => ({ pattern, subscribers }))
      .sort((a, b) => b.subscribers - a.subscribers)
      .slice(0, 12);
    return {
      published: this.published,
      delivered: this.delivered,
      handlerErrors: this.handlerErrors,
      activeSubscriptions: this.subscriptionCount,
      topPatterns,
    };
  }

  /** Drop all subscriptions (used on engine shutdown). */
  close(): void {
    for (const reg of this.registrations.values()) {
      reg.active = false;
    }
    this.registrations.clear();
  }
}

/**
 * A recorder that keeps a bounded ring of recent events, useful for the
 * review queue of the self-improvement loop and for crash forensics.
 */
export class EventRecorder {
  private readonly buffer: EngineEvent[] = [];
  private readonly capacity: number;

  constructor(capacity = 512) {
    this.capacity = Math.max(16, capacity);
  }

  /** Record an event into the ring buffer. */
  record(event: EngineEvent): void {
    if (this.buffer.length >= this.capacity) {
      this.buffer.shift();
    }
    this.buffer.push(event);
  }

  /** All retained events, oldest first. */
  events(): readonly EngineEvent[] {
    return [...this.buffer];
  }

  /** Events within a time window. */
  since(t: EpochMs): readonly EngineEvent[] {
    return this.buffer.filter((e) => e.at >= t);
  }

  /** Events matching a pattern. */
  matching(pattern: EventPattern): readonly EngineEvent[] {
    return this.buffer.filter((e) => matchesPattern(pattern, e.name));
  }

  /** Clear the buffer. */
  clear(): void {
    this.buffer.length = 0;
  }
}
