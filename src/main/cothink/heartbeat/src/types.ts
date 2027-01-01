/**
 * Vocabulary for the self-rescheduling tick engine.
 *
 * All time enters through an injected clock; nothing here reads a global
 * timer or starts work on import. Durations are milliseconds, quiet hours are
 * minutes of a local day, and failures are reported in consumer notes.
 */

/** Milliseconds since the UNIX epoch. */
export type EpochMs = number;

/** A scheduled callback that can be cancelled. */
export interface ClockTimer {
  cancel(): void;
}

/** The only time source the engine needs. */
export interface HeartbeatClock {
  now(): EpochMs;
  schedule(at: EpochMs, callback: () => void): ClockTimer;
}

/** A local daily window during which ticks slow down. */
export interface QuietHours {
  readonly enabled: boolean;
  /** Inclusive minute of day, 0-1439. */
  readonly startMinute: number;
  /** Exclusive minute of day, 0-1439. */
  readonly endMinute: number;
}

export interface HeartbeatOptions {
  /** Base interval before adaptation and jitter. */
  readonly baseMs: number;
  readonly quietHours?: QuietHours;
  /** Cap on consumers invoked per tick; default 6. */
  readonly maxConsumersPerTick?: number;
  /** Deterministic jitter source returning [0, 1); default Math.random. */
  readonly jitter?: () => number;
  /** Hard ceiling on any scheduled interval. */
  readonly maxIntervalMs?: number;
  /** Local minute of day for an instant; defaults to host local time. */
  readonly minuteOfDay?: (at: EpochMs) => number;
  /** Optional observation hook; default no-op. */
  readonly onEvent?: (event: HeartbeatEvent) => void;
}

export type HeartbeatState = "stopped" | "running" | "paused";

export type TickReason = "scheduled" | "resume-catchup" | "forced";

/** Per-tick context handed to every consumer. */
export interface HeartbeatTickBudget {
  readonly tick: number;
  readonly spoonAllowance: number;
  readonly quiet: boolean;
  readonly reason: TickReason;
}

/** What a consumer reports back after one tick. */
export interface HeartbeatConsumerReport {
  readonly consumer: string;
  readonly actions: number;
  readonly spoonsSpent: number;
  readonly note?: string;
}

export type HeartbeatConsumer = (at: EpochMs, budget: HeartbeatTickBudget) => HeartbeatConsumerReport;

export interface HeartbeatTickResult {
  readonly tick: number;
  readonly at: EpochMs;
  readonly quiet: boolean;
  readonly intervalMs: number;
  readonly reports: readonly HeartbeatConsumerReport[];
}

export type HeartbeatEvent =
  | { readonly kind: "started"; readonly baseMs: number; readonly consumers: number }
  | { readonly kind: "stopped"; readonly ticks: number }
  | { readonly kind: "paused"; readonly ticks: number }
  | { readonly kind: "resumed"; readonly catchup: boolean }
  | {
      readonly kind: "tick";
      readonly tick: number;
      readonly quiet: boolean;
      readonly consumers: number;
      readonly actions: number;
      readonly spoonsSpent: number;
    };
