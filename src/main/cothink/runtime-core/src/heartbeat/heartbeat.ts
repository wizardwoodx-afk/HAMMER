import { EventBus } from '../../../kernel/src/bus/event-bus.js';
import { EngineClock, type ClockTimer } from '../../../kernel/src/clock/clock.js';
import type { Logger } from '../../../kernel/src/diagnostics/diagnostics.js';

export interface HeartbeatOptions {
  /** Base interval in ms (from config.heartbeatBaseMs). */
  readonly baseMs: number;
  /** Quiet hours in local hours [start, end). */
  readonly quietHours?: { readonly start: number; readonly end: number };
  /** Cap on tick consumers invoked per tick (default 6). */
  readonly maxConsumersPerTick?: number;
  /** Deterministic RNG for jitter (verification). */
  readonly jitter?: () => number;
  /** Upper bound on any interval regardless of adaptation. */
  readonly maxIntervalMs?: number;
}

export type HeartbeatState = 'stopped' | 'running' | 'paused';

/** A consumer invoked on each tick. Return value reports work done. */
export type HeartbeatConsumer = (at: number, budget: HeartbeatTickBudget) => HeartbeatConsumerReport;

export interface HeartbeatTickBudget {
  readonly tick: number;
  readonly spoonAllowance: number;
  readonly quiet: boolean;
  readonly reason: 'scheduled' | 'resume-catchup' | 'forced';
}

export interface HeartbeatConsumerReport {
  readonly consumer: string;
  readonly actions: number;
  readonly spoonsSpent: number;
  readonly note?: string;
}

export interface HeartbeatTickResult {
  readonly tick: number;
  readonly at: number;
  readonly quiet: boolean;
  readonly intervalMs: number;
  readonly reports: readonly HeartbeatConsumerReport[];
}

/** The self-driving always-on cadence. */
export class Heartbeat {
  private readonly clock: EngineClock;
  private readonly bus: EventBus;
  private readonly log: Logger;
  private readonly baseMs: number;
  private readonly quietHours: { readonly start: number; readonly end: number };
  private readonly maxConsumersPerTick: number;
  private readonly jitterSource: () => number;
  private readonly maxIntervalMs: number;

  private readonly consumers = new Map<string, HeartbeatConsumer>();
  private timer: ClockTimer | null = null;
  private tickCount = 0;
  private lastTickAt = 0;
  private state: HeartbeatState = 'stopped';
  private spoonPenalty = 0;
  private consecutiveIdleTicks = 0;

  constructor(clock: EngineClock, bus: EventBus, log: Logger, options: HeartbeatOptions) {
    this.clock = clock;
    this.bus = bus;
    this.log = log;
    this.baseMs = options.baseMs;
    this.quietHours = options.quietHours ?? { start: 22, end: 8 };
    this.maxConsumersPerTick = options.maxConsumersPerTick ?? 6;
    this.jitterSource = options.jitter ?? Math.random;
    this.maxIntervalMs = options.maxIntervalMs ?? 45 * 60_000;
  }

  /** Register (or replace) a named tick consumer. */
  register(name: string, consumer: HeartbeatConsumer): void {
    this.consumers.set(name, consumer);
  }

  /** Unregister a consumer. */
  unregister(name: string): boolean {
    return this.consumers.delete(name);
  }

  /** Start the cadence. Idempotent when already running. */
  start(): void {
    if (this.state === 'running') return;
    this.state = 'running';
    this.scheduleNext(this.baseMs, 'scheduled');
    this.bus.publish('heartbeat.started', { baseMs: this.baseMs, consumers: this.consumers.size }, 'heartbeat');
    this.log.debug(`heartbeat started (base ${this.baseMs}ms, ${this.consumers.size} consumers)`);
  }

  /** Stop the cadence and cancel any pending timer. */
  stop(): void {
    if (this.state === 'stopped') return;
    this.timer?.cancel();
    this.timer = null;
    this.state = 'stopped';
    this.bus.publish('heartbeat.stopped', { ticks: this.tickCount }, 'heartbeat');
  }

  /** Pause without losing cadence bookkeeping. */
  pause(): void {
    if (this.state !== 'running') return;
    this.timer?.cancel();
    this.timer = null;
    this.state = 'paused';
    this.bus.publish('heartbeat.paused', { ticks: this.tickCount }, 'heartbeat');
  }

  /** Resume; runs at most one catch-up tick if a long pause elapsed. */
  resume(): void {
    if (this.state !== 'paused') return;
    this.state = 'running';
    const pausedMs = this.lastTickAt === 0 ? 0 : this.clock.now() - this.lastTickAt;
    if (pausedMs > this.currentInterval() * 2) {
      this.fire('resume-catchup');
      return;
    }
    this.scheduleNext(this.baseMs, 'scheduled');
    this.bus.publish('heartbeat.resumed', {}, 'heartbeat');
  }

  /** Force one tick immediately (host-triggered; keeps cadence intact). */
  force(reason: HeartbeatTickBudget['reason'] = 'forced'): HeartbeatTickResult | null {
    if (this.state === 'stopped') return null;
    return this.fire(reason);
  }

  /** Current state. */
  get currentState(): HeartbeatState {
    return this.state;
  }

  /** Number of ticks fired. */
  get ticks(): number {
    return this.tickCount;
  }

  /** Last tick time (0 when never fired). */
  get lastTick(): number {
    return this.lastTickAt;
  }

  /** Consumers currently registered. */
  consumerNames(): readonly string[] {
    return [...this.consumers.keys()].sort();
  }

  /** The interval the next scheduled tick will use (dashboards). */
  currentInterval(): number {
    const now = this.clock.now();
    const quiet = this.inQuietHours(now);
    let interval = quiet ? this.baseMs * 3 : this.baseMs;
    // Idle engines breathe slower; active engines breathe faster.
    if (this.consecutiveIdleTicks >= 4) interval *= 1.5;
    if (this.spoonPenalty > 0) interval *= 1 + Math.min(1, this.spoonPenalty / 4);
    interval = Math.min(interval, this.maxIntervalMs);
    return Math.round(applyJitter(interval, this.jitterSource));
  }

  /** Fire one tick: run consumers within budget, then reschedule. */
  private fire(reason: HeartbeatTickBudget['reason']): HeartbeatTickResult {
    const at = this.clock.now();
    this.tickCount++;
    const quiet = this.inQuietHours(at);
    const allowance = Math.max(0.5, 3 - this.spoonPenalty) * (quiet ? 0.5 : 1);
    const budget: HeartbeatTickBudget = {
      tick: this.tickCount,
      spoonAllowance: Math.round(allowance * 100) / 100,
      quiet,
      reason,
    };

    const reports: HeartbeatConsumerReport[] = [];
    const consumers = [...this.consumers.entries()].slice(0, this.maxConsumersPerTick);
    let spoonsSpent = 0;
    let anyActions = false;
    for (const [name, consumer] of consumers) {
      try {
        const report = consumer(at, budget);
        reports.push(report);
        spoonsSpent += report.spoonsSpent;
        if (report.actions > 0) anyActions = true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.log.error(`heartbeat consumer "${name}" failed: ${message}`);
        reports.push({ consumer: name, actions: 0, spoonsSpent: 0, note: `error: ${message}` });
      }
    }

    // Adapt cadence: productive ticks shorten, idle ticks lengthen.
    this.consecutiveIdleTicks = anyActions ? 0 : Math.min(8, this.consecutiveIdleTicks + 1);
    this.spoonPenalty = Math.max(0, spoonsSpent - allowance);
    this.lastTickAt = at;

    const intervalMs = this.currentInterval();
    const result: HeartbeatTickResult = { tick: this.tickCount, at, quiet, intervalMs, reports };
    this.bus.publish('heartbeat.tick', {
      tick: this.tickCount,
      quiet,
      consumers: reports.length,
      actions: reports.reduce((sum, r) => sum + r.actions, 0),
      spoonsSpent,
    }, 'heartbeat');

    if (this.state === 'running') {
      this.scheduleNext(intervalMs, 'scheduled');
    }
    return result;
  }

  private scheduleNext(intervalMs: number, _reason: 'scheduled'): void {
    this.timer?.cancel();
    const at = this.clock.now() + intervalMs;
    this.timer = this.clock.schedule(at, () => {
      if (this.state === 'running') {
        this.fire('scheduled');
      }
    });
  }

  private inQuietHours(at: number): boolean {
    const hour = new Date(at).getHours();
    const { start, end } = this.quietHours;
    if (start === end) return false;
    if (start < end) return hour >= start && hour < end;
    return hour >= start || hour < end; // window crosses midnight
  }
}

/** ±10% jitter, deterministic when a seeded RNG is supplied. */
function applyJitter(interval: number, jitterSource: () => number): number {
  const jitter = (jitterSource() - 0.5) * 0.2;
  return Math.max(1_000, interval * (1 + jitter));
}
