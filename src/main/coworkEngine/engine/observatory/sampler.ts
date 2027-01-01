/**
 * Trace sampling: a head plane at trace start and a tail plane at trace end.
 *
 * Head sampling decides whether a trace is recorded at all. Strategies are
 * always, never, probabilistic (a stable trace-id-derived draw so retries and
 * continuations agree), and rate limited (a continuous-refill token bucket).
 * Tail sampling can keep completed traces that carry errors or are slow, plus
 * a residual probabilistic slice, under a per-minute keep cap.
 *
 * Time comes from an injected clock and decisions go to an injected store;
 * there are no timers and no environment calls.
 */

import type {
  Millis,
  SamplingDecision,
  SamplingDecisionRecord,
  SamplingStats,
  SamplingStrategy,
  SpanRecord,
  TailDecision,
  TraceRecord,
} from "./types";
import { hashToUnitInterval } from "./ids";

/** Port for the sampler decision store. */
export interface SamplingStore {
  insertSamplerDecision(record: SamplingDecisionRecord): void;
  countTailKeepsInMinute(minuteStart: Millis): number;
  samplerDecisionStats(): SamplingStats;
}

/** In-memory store used by default and in tests. */
export function createSamplingStore(): SamplingStore {
  const records: SamplingDecisionRecord[] = [];
  return {
    insertSamplerDecision(record) {
      records.push(record);
    },
    countTailKeepsInMinute(minuteStart) {
      return records.filter(
        (record) =>
          record.phase === "tail" &&
          record.sampled &&
          record.at >= minuteStart &&
          record.at < minuteStart + 60_000,
      ).length;
    },
    samplerDecisionStats() {
      const counts: { headSampled: number; headDropped: number; tailKept: number; tailDropped: number } = {
        headSampled: 0,
        headDropped: 0,
        tailKept: 0,
        tailDropped: 0,
      };
      for (const record of records) {
        if (record.phase === "head") {
          if (record.sampled) counts.headSampled += 1;
          else counts.headDropped += 1;
        } else if (record.sampled) counts.tailKept += 1;
        else counts.tailDropped += 1;
      }
      return counts;
    },
  };
}

/** Dependencies for a sampler engine. */
export interface SamplerEngineDeps {
  readonly now: () => Millis;
  readonly newDecisionId: () => string;
  readonly store: SamplingStore;
  readonly config: {
    readonly strategy: SamplingStrategy;
    readonly ratio: number;
    readonly ratePerSecond: number;
    readonly tail: {
      readonly keepErrors: boolean;
      readonly slowThresholdMs: number;
      readonly residualKeepRatio: number;
      readonly keepPerMinuteCap: number;
    };
  };
}

/** Continuous-refill token bucket with capacity equal to the rate. */
class TokenBucket {
  private tokens: number;
  private lastRefill: Millis;

  constructor(
    private readonly ratePerSecond: number,
    now: Millis,
  ) {
    this.tokens = ratePerSecond;
    this.lastRefill = now;
  }

  /** Try to take one token; returns whether it was admitted. */
  tryTake(now: Millis): boolean {
    this.refill(now);
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }
    return false;
  }

  /** Refill linearly from elapsed time. */
  refill(now: Millis): void {
    const elapsedSeconds = Math.max(0, (now - this.lastRefill) / 1000);
    if (elapsedSeconds <= 0) return;
    this.tokens = Math.min(this.ratePerSecond, this.tokens + elapsedSeconds * this.ratePerSecond);
    this.lastRefill = now;
  }

  /** Currently available tokens. */
  available(): number {
    return this.tokens;
  }

  /** Refill the bucket to capacity. */
  reset(now: Millis): void {
    this.tokens = this.ratePerSecond;
    this.lastRefill = now;
  }
}

/** Head and tail sampling engine. */
export class SamplerEngine {
  private strategy: SamplingStrategy;
  private ratio: number;
  private ratePerSecond: number;
  private bucket: TokenBucket;

  constructor(private readonly deps: SamplerEngineDeps) {
    this.strategy = deps.config.strategy;
    this.ratio = deps.config.ratio;
    this.ratePerSecond = deps.config.ratePerSecond;
    this.bucket = new TokenBucket(this.ratePerSecond, deps.now());
  }

  /**
   * Decide whether a new trace is recorded. Forced traces bypass the
   * strategy entirely and are recorded with strategy 'forced'.
   */
  headSample(traceId: string, forced: boolean): SamplingDecision {
    const now = this.deps.now();
    let sampled: boolean;
    let strategy: SamplingDecision["strategy"];
    let reason: string;

    if (forced) {
      sampled = true;
      strategy = "forced";
      reason = "explicit force-sampled request";
    } else {
      switch (this.strategy) {
        case "always":
          sampled = true;
          strategy = "always";
          reason = "strategy=always";
          break;
        case "never":
          sampled = false;
          strategy = "never";
          reason = "strategy=never";
          break;
        case "probabilistic": {
          const draw = hashToUnitInterval(`head:${traceId}`);
          sampled = draw < this.ratio;
          strategy = "probabilistic";
          reason = `strategy=probabilistic ratio=${this.ratio.toFixed(4)} draw=${draw.toFixed(6)}`;
          break;
        }
        case "rate_limited": {
          const admitted = this.bucket.tryTake(now);
          sampled = admitted;
          strategy = "rate_limited";
          reason = admitted
            ? `strategy=rate_limited tokens=${this.bucket.available().toFixed(2)}`
            : `strategy=rate_limited bucket empty (limit ${this.ratePerSecond}/s)`;
          break;
        }
        default: {
          const exhaustive: never = this.strategy;
          sampled = false;
          strategy = "never";
          reason = `unhandled strategy ${String(exhaustive)}`;
        }
      }
    }

    const decision: SamplingDecision = { sampled, reason, strategy, traceId, at: now };
    this.record("head", decision, sampled ? "keep" : "drop");
    return decision;
  }

  /**
   * Evaluate a completed trace. Rules run in priority order: keep errors,
   * keep slow, then a residual probabilistic slice. The per-minute cap is
   * applied last so forced rules can still be shed under heavy traffic.
   */
  tailEvaluate(trace: TraceRecord, spans: readonly SpanRecord[]): TailDecision {
    const policy = this.deps.config.tail;
    const now = this.deps.now();
    const hasErrors = spans.some((span) => span.status === "error") || trace.status === "error";
    const slow = policy.slowThresholdMs > 0 && (trace.durationMs ?? 0) >= policy.slowThresholdMs;

    let decision: TailDecision;
    let reason: string;

    if (policy.keepErrors && hasErrors) {
      decision = "keep_forced";
      reason = `tail rule keep-errors (errorCount=${trace.errorCount})`;
    } else if (slow) {
      decision = "keep_forced";
      reason = `tail rule keep-slow (durationMs=${trace.durationMs ?? 0} >= ${policy.slowThresholdMs})`;
    } else {
      const draw = hashToUnitInterval(`tail:${trace.traceId}`);
      if (draw < policy.residualKeepRatio) {
        decision = "keep";
        reason = `tail residual keep ratio=${policy.residualKeepRatio.toFixed(4)} draw=${draw.toFixed(6)}`;
      } else {
        decision = "drop";
        reason = `tail residual drop ratio=${policy.residualKeepRatio.toFixed(4)} draw=${draw.toFixed(6)}`;
      }
    }

    if (decision !== "drop") {
      const minuteStart = Math.floor(now / 60_000) * 60_000;
      const keptThisMinute = this.deps.store.countTailKeepsInMinute(minuteStart);
      if (keptThisMinute >= policy.keepPerMinuteCap) {
        decision = "drop";
        reason = `tail keep-per-minute cap reached (${keptThisMinute}/${policy.keepPerMinuteCap})`;
      }
    }

    const sampled = decision !== "drop";
    this.record("tail", { sampled, reason, strategy: this.strategy, traceId: trace.traceId, at: now }, decision);
    return decision;
  }

  /** Live strategy switch with clamping. */
  setSampling(input: {
    strategy?: SamplingStrategy;
    ratio?: number;
    ratePerSecond?: number;
  }): void {
    if (
      input.strategy !== undefined &&
      (["always", "never", "probabilistic", "rate_limited"] as readonly string[]).includes(input.strategy)
    ) {
      this.strategy = input.strategy;
    }
    if (input.ratio !== undefined && Number.isFinite(input.ratio)) {
      this.ratio = Math.min(1, Math.max(0, input.ratio));
    }
    if (input.ratePerSecond !== undefined && Number.isFinite(input.ratePerSecond)) {
      this.ratePerSecond = Math.min(10_000, Math.max(1, Math.round(input.ratePerSecond)));
      this.bucket = new TokenBucket(this.ratePerSecond, this.deps.now());
    }
  }

  /** Current effective head-sampling settings. */
  snapshot(): { strategy: SamplingStrategy; ratio: number; ratePerSecond: number } {
    return { strategy: this.strategy, ratio: this.ratio, ratePerSecond: this.ratePerSecond };
  }

  /** Sampler diagnostics, including store counters and available tokens. */
  stats(): {
    strategy: SamplingStrategy;
    ratio: number;
    ratePerSecond: number;
    tokensAvailable: number;
    decisionsRecorded: SamplingStats;
  } {
    return {
      strategy: this.strategy,
      ratio: this.ratio,
      ratePerSecond: this.ratePerSecond,
      tokensAvailable: this.bucket.available(),
      decisionsRecorded: this.deps.store.samplerDecisionStats(),
    };
  }

  /** Persist a decision. A failed insert never changes the returned decision. */
  private record(phase: "head" | "tail", decision: SamplingDecision, decisionWord: string): void {
    try {
      this.deps.store.insertSamplerDecision({
        id: this.deps.newDecisionId(),
        traceId: decision.traceId,
        phase,
        decision: decisionWord,
        strategy: decision.strategy,
        reason: decision.reason,
        sampled: decision.sampled,
        at: decision.at,
      });
    } catch {
      // Decision persistence is best effort; the sampling path must not fail.
    }
  }
}
