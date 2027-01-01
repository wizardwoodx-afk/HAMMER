/**
 * shared/core/clock.ts — The swarm clock (sim + wall variants with timers).
 */

import type { AgentEvent, AgentEventName, Iso8601, SwarmClock } from '../types';

/** A timer registered on the clock. */
export interface ClockTimer {
  readonly timerId: string;
  readonly owner: string;
  fireAtMs: number;
  readonly intervalMs: number;
  readonly eventName: AgentEventName;
  readonly payload: () => unknown;
  readonly tenantId: string;
  readonly enabled: boolean;
}

/** Options for {@link SimSwarmClock}. */
export interface SimClockOptions {
  readonly startAt?: Iso8601;
  readonly dayNumber?: number;
  readonly seed?: number;
}

/** Deterministic simulation clock with timer support. */
export class SimSwarmClock implements SwarmClock {
  private currentMs: number;
  private day: number;
  private readonly timers: ClockTimer[] = [];
  private firedCount = 0;

  constructor(options?: SimClockOptions) {
    const start = options?.startAt ? new Date(options.startAt).getTime() : Date.UTC(2026, 0, 5, 8, 0, 0);
    this.currentMs = start;
    this.day = options?.dayNumber ?? 1;
  }

  now(): Iso8601 {
    return new Date(this.currentMs).toISOString();
  }

  rawMs(): number {
    return this.currentMs;
  }

  dayNumber(): number {
    return this.day;
  }

  advanceMinutes(minutes: number): void {
    this.currentMs += minutes * 60_000;
    if (minutes >= 1440) this.day += Math.floor(minutes / 1440);
  }

  advanceMs(ms: number): void {
    this.currentMs += ms;
    if (ms >= 86_400_000) this.day += Math.floor(ms / 86_400_000);
  }

  minutesSince(iso: Iso8601): number {
    return Math.max(0, Math.round((this.currentMs - new Date(iso).getTime()) / 60_000));
  }

  msSince(iso: Iso8601): number {
    return Math.max(0, this.currentMs - new Date(iso).getTime());
  }

  clockTime(): string {
    const d = new Date(this.currentMs);
    return `${d.getUTCHours().toString().padStart(2, '0')}:${d.getUTCMinutes().toString().padStart(2, '0')}`;
  }

  /** Register a timer (idempotent by timerId). */
  setTimer(timer: Omit<ClockTimer, 'enabled'>): void {
    const existing = this.timers.findIndex((t) => t.timerId === timer.timerId);
    const full: ClockTimer = { ...timer, enabled: true };
    if (existing >= 0) this.timers[existing] = full;
    else this.timers.push(full);
  }

  /** Remove a timer. */
  clearTimer(timerId: string): void {
    const index = this.timers.findIndex((t) => t.timerId === timerId);
    if (index >= 0) this.timers.splice(index, 1);
  }

  /** All registered timers. */
  listTimers(): readonly ClockTimer[] {
    return [...this.timers];
  }

  /** Cron support: current 5-field context. */
  cronFields(): { readonly minute: number; readonly hour: number; readonly dom: number; readonly month: number; readonly dow: number } {
    const d = new Date(this.currentMs);
    return { minute: d.getUTCMinutes(), hour: d.getUTCHours(), dom: d.getUTCDate(), month: d.getUTCMonth() + 1, dow: d.getUTCDay() };
  }

  /**
   * Fire all overdue timers, earliest deadline first. Time never rewinds.
   * Interval timers re-arm; one-shots are removed.
   */
  tick(): readonly AgentEvent[] {
    const events: AgentEvent[] = [];
    for (let round = 0; round < 10_000; round += 1) {
      const due = this.timers
        .filter((t) => t.enabled && t.fireAtMs <= this.currentMs)
        .sort((a, b) => a.fireAtMs - b.fireAtMs);
      if (due.length === 0) break;
      const timer = due[0]!;
      events.push(this.fire(timer));
      if (timer.intervalMs > 0) timer.fireAtMs = timer.fireAtMs + timer.intervalMs;
      else this.clearTimer(timer.timerId);
    }
    return events;
  }

  /** Build the event for one timer fire. */
  private fire(timer: ClockTimer): AgentEvent {
    this.firedCount += 1;
    return {
      id: `evt_timer${this.firedCount.toString(36).padStart(6, '0')}`,
      name: timer.eventName,
      at: this.now(),
      seq: -1,
      actor: { kind: 'clock' },
      payload: timer.payload(),
      correlationId: null,
      causedBy: [],
      priority: 'standard',
      tenantId: timer.tenantId,
    };
  }

  /** Total timer fires so far. */
  timerFires(): number {
    return this.firedCount;
  }
}

/** Real-time clock for production. */
export class WallSwarmClock implements SwarmClock {
  private readonly sim: SimSwarmClock;

  constructor() {
    this.sim = new SimSwarmClock({ startAt: new Date().toISOString() });
  }

  now(): Iso8601 {
    return new Date().toISOString();
  }

  rawMs(): number {
    return Date.now();
  }

  dayNumber(): number {
    return this.sim.dayNumber();
  }

  advanceMinutes(): void {
    // Wall clock cannot be advanced.
  }

  advanceMs(): void {
    // Wall clock cannot be advanced.
  }

  minutesSince(iso: Iso8601): number {
    return Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  }

  msSince(iso: Iso8601): number {
    return Math.max(0, Date.now() - new Date(iso).getTime());
  }

  clockTime(): string {
    const d = new Date();
    return `${d.getUTCHours().toString().padStart(2, '0')}:${d.getUTCMinutes().toString().padStart(2, '0')}`;
  }

  tick(): readonly AgentEvent[] {
    return this.sim.tick();
  }
}
