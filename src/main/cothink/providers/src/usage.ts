/**
 * Usage accounting and enforcement (blueprint §4.4, §16.3): token/cost
 * meters per run and globally, with would-exceed gating BEFORE dispatch.
 * The gateway consults this before every model call; the coordinator's
 * budget tracker consults it after usage reports arrive.
 */

import { nowIso, type ModelConfig, type UsageReport } from "@co-think/contracts";
import { PRICE_TABLE_MICROS_PER_TOKEN } from "@co-think/contracts";

export interface UsageTotals {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedCostMicros: number;
  readonly calls: number;
}

export interface UsageLimits {
  readonly maxTotalCostMicros: number | null;
  readonly maxTokensPerRun: number | null;
  readonly maxCallsPerHour: number | null;
}

export const DEFAULT_USAGE_LIMITS: UsageLimits = {
  maxTotalCostMicros: null,
  maxTokensPerRun: null,
  maxCallsPerHour: 600,
};

export class UsageExceededError extends Error {
  constructor(readonly resource: string, readonly detail: string) {
    super(`usage limit exceeded: ${resource} — ${detail}`);
    this.name = "UsageExceededError";
  }
}

export interface UsageSink {
  record(report: UsageReport, runId: string | null): void;
}

/**
 * In-memory accounting with optional persistence sink. Tracks per-run and
 * global totals; enforcement questions are answered from the same numbers.
 */
export class UsageAccountant implements UsageSink {
  private readonly limits: UsageLimits;
  private readonly perRun = new Map<string, UsageTotals>();
  private readonly perHour: { windowStart: number; calls: number } = { windowStart: Date.now(), calls: 0 };
  private global: UsageTotals = { inputTokens: 0, outputTokens: 0, estimatedCostMicros: 0, calls: 0 };
  private readonly persist?: (report: UsageReport, runId: string | null) => void;

  constructor(limits: Partial<UsageLimits> = {}, persist?: (report: UsageReport, runId: string | null) => void) {
    this.limits = { ...DEFAULT_USAGE_LIMITS, ...limits };
    this.persist = persist;
  }

  record(report: UsageReport, runId: string | null): void {
    const cost = report.estimatedCostMicros ?? this.estimate(report.provider, report.model, report.inputTokens, report.outputTokens) ?? 0;
    this.global = addTotals(this.global, {
      inputTokens: report.inputTokens,
      outputTokens: report.outputTokens,
      estimatedCostMicros: cost,
      calls: 1,
    });
    if (runId !== null) {
      this.perRun.set(runId, addTotals(this.perRun.get(runId) ?? zeroTotals(), {
        inputTokens: report.inputTokens,
        outputTokens: report.outputTokens,
        estimatedCostMicros: cost,
        calls: 1,
      }));
    }
    this.bumpHourWindow();
    this.persist?.(report, runId);
  }

  /** Pre-dispatch gate: throws UsageExceededError when the next call may not run. */
  assertWithinLimits(input: { runId: string | null; config: ModelConfig; estimatedInputTokens: number }): void {
    const hourCalls = this.callsThisHour();
    if (this.limits.maxCallsPerHour !== null && hourCalls >= this.limits.maxCallsPerHour) {
      throw new UsageExceededError("calls-per-hour", `${hourCalls} calls in the current hour`);
    }
    if (this.limits.maxTotalCostMicros !== null) {
      const projected = this.global.estimatedCostMicros + (this.estimate(input.config.provider, input.config.model, input.estimatedInputTokens, 512) ?? 0);
      if (projected > this.limits.maxTotalCostMicros) {
        throw new UsageExceededError("total-cost", `${projected} micros projected vs ${this.limits.maxTotalCostMicros} cap`);
      }
    }
    if (this.limits.maxTokensPerRun !== null && input.runId !== null) {
      const current = this.perRun.get(input.runId) ?? zeroTotals();
      const projected = current.inputTokens + current.outputTokens + input.estimatedInputTokens + 512;
      if (projected > this.limits.maxTokensPerRun) {
        throw new UsageExceededError("tokens-per-run", `${projected} tokens projected vs ${this.limits.maxTokensPerRun} cap`);
      }
    }
  }

  totalsForRun(runId: string): UsageTotals {
    return this.perRun.get(runId) ?? zeroTotals();
  }

  globalTotals(): UsageTotals {
    return this.global;
  }

  callsThisHour(): number {
    this.bumpHourWindow();
    return this.perHour.calls;
  }

  /** Price estimation with provider table fallback. */
  estimate(provider: string, model: string, inputTokens: number, outputTokens: number): number | null {
    const key = provider === "anthropic" ? "claude-default" : provider === "fake" ? "fake" : "gpt-default";
    const price = PRICE_TABLE_MICROS_PER_TOKEN[key];
    if (price === undefined) {
      return null;
    }
    return inputTokens * price.input + outputTokens * price.output;
  }

  private bumpHourWindow(): void {
    const now = Date.now();
    if (now - this.perHour.windowStart > 3_600_000) {
      this.perHour.windowStart = now;
      this.perHour.calls = 0;
    }
  }
}

function zeroTotals(): UsageTotals {
  return { inputTokens: 0, outputTokens: 0, estimatedCostMicros: 0, calls: 0 };
}

function addTotals(base: UsageTotals, delta: UsageTotals): UsageTotals {
  return {
    inputTokens: base.inputTokens + delta.inputTokens,
    outputTokens: base.outputTokens + delta.outputTokens,
    estimatedCostMicros: base.estimatedCostMicros + delta.estimatedCostMicros,
    calls: base.calls + delta.calls,
  };
}

/**
 * Circuit-breaker health tracking per provider: consecutive failures open
 * the circuit for a cool-down; successes close it. Prevents hammering a
 * degraded provider.
 */

export type CircuitState = "closed" | "half-open" | "open";

export interface ProviderHealthSnapshot {
  readonly provider: string;
  readonly state: CircuitState;
  readonly consecutiveFailures: number;
  readonly consecutiveSuccesses: number;
  readonly lastErrorAt: string | null;
  readonly lastErrorCode: string | null;
  readonly openUntilMs: number | null;
  readonly totalCalls: number;
  readonly totalFailures: number;
}

export class ProviderHealthTracker {
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly providers = new Map<string, ProviderHealthSnapshot>();

  constructor(failureThreshold = 3, cooldownMs = 30_000) {
    this.failureThreshold = failureThreshold;
    this.cooldownMs = cooldownMs;
  }

  snapshot(provider: string): ProviderHealthSnapshot {
    return this.providers.get(provider) ?? this.fresh(provider);
  }

  /** May a call be dispatched to this provider right now? */
  allows(provider: string): boolean {
    const state = this.snapshot(provider);
    if (state.state !== "open") {
      return true;
    }
    return Date.now() >= (state.openUntilMs ?? 0);
  }

  recordSuccess(provider: string): void {
    const prev = this.snapshot(provider);
    this.providers.set(provider, {
      ...prev,
      state: "closed",
      consecutiveFailures: 0,
      consecutiveSuccesses: prev.consecutiveSuccesses + 1,
      totalCalls: prev.totalCalls + 1,
    });
  }

  recordFailure(provider: string, code: string): void {
    const prev = this.snapshot(provider);
    const consecutiveFailures = prev.consecutiveFailures + 1;
    const opened = consecutiveFailures >= this.failureThreshold;
    this.providers.set(provider, {
      ...prev,
      state: opened ? "open" : prev.state === "open" ? "open" : "closed",
      consecutiveFailures,
      consecutiveSuccesses: 0,
      lastErrorAt: nowIso(),
      lastErrorCode: code,
      openUntilMs: opened ? Date.now() + this.cooldownMs : prev.openUntilMs,
      totalCalls: prev.totalCalls + 1,
      totalFailures: prev.totalFailures + 1,
    });
  }

  /** Manual reset after the user confirms the provider is healthy. */
  reset(provider: string): void {
    this.providers.delete(provider);
  }

  all(): readonly ProviderHealthSnapshot[] {
    return [...this.providers.values()];
  }

  private fresh(provider: string): ProviderHealthSnapshot {
    return {
      provider,
      state: "closed",
      consecutiveFailures: 0,
      consecutiveSuccesses: 0,
      lastErrorAt: null,
      lastErrorCode: null,
      openUntilMs: null,
      totalCalls: 0,
      totalFailures: 0,
    };
  }
}
