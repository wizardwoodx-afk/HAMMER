/**
 * Gateway middleware pipeline (blueprint §6.3): composable pre/post call
 * wrappers for the model gateway — usage enforcement, circuit breaking,
 * request logging (redacted), retry shaping, and telemetry. The gateway
 * wraps every adapter call through this pipeline.
 */

import { nowIso, toCoWorkError, type UsageReport } from "@co-think/contracts";
import { ProviderHealthTracker, UsageAccountant } from "./usage.js";
import { sleep } from "./retry.js";

export type MiddlewareNext = () => Promise<unknown>;

export interface CallContext {
  readonly provider: string;
  readonly model: string;
  readonly runId: string | null;
  readonly purpose: "plan" | "next-action" | "summarize" | "review";
  readonly signal: AbortSignal;
  readonly estimatedInputTokens: number;
}

export interface Middleware {
  readonly id: string;
  before?(ctx: CallContext): Promise<void> | void;
  after?(ctx: CallContext, result: unknown, durationMs: number): Promise<void> | void;
  onError?(ctx: CallContext, error: unknown): Promise<void> | void;
}

export class PipelineError extends Error {
  constructor(message: string, readonly code: string, readonly retryable: boolean) {
    super(message);
    this.name = "PipelineError";
  }
}

/** Compose middlewares around a call. */
export async function runPipeline(
  middlewares: readonly Middleware[],
  ctx: CallContext,
  call: MiddlewareNext,
): Promise<unknown> {
  for (const middleware of middlewares) {
    await middleware.before?.(ctx);
  }
  const started = Date.now();
  try {
    const result = await call();
    const durationMs = Date.now() - started;
    for (const middleware of [...middlewares].reverse()) {
      await middleware.after?.(ctx, result, durationMs);
    }
    return result;
  } catch (error) {
    for (const middleware of [...middlewares].reverse()) {
      await middleware.onError?.(ctx, error);
    }
    throw error;
  }
}

/* ------------------------------------------------------------------ *
 * Built-in middlewares
 * ------------------------------------------------------------------ */

export function usageEnforcementMiddleware(accountant: UsageAccountant): Middleware {
  return {
    id: "usage-enforcement",
    async before(ctx) {
      accountant.assertWithinLimits({
        runId: ctx.runId,
        config: { provider: ctx.provider, model: ctx.model } as never,
        estimatedInputTokens: ctx.estimatedInputTokens,
      });
    },
    after(ctx) {
      void accountant;
      void ctx;
    },
  };
}

export function circuitBreakerMiddleware(tracker: ProviderHealthTracker): Middleware {
  return {
    id: "circuit-breaker",
    before(ctx) {
      if (!tracker.allows(ctx.provider)) {
        throw new PipelineError(
          `provider ${ctx.provider} circuit open after repeated failures`,
          "provider/overloaded",
          false,
        );
      }
    },
    after(ctx) {
      tracker.recordSuccess(ctx.provider);
    },
    onError(ctx, error) {
      const coError = toCoWorkError(error, "provider/request-failed");
      if (coError.retryable || coError.code === "provider/request-failed" || coError.code === "common/timeout") {
        tracker.recordFailure(ctx.provider, coError.code);
      }
    },
  };
}

export interface RedactedCallLog {
  readonly at: string;
  readonly provider: string;
  readonly model: string;
  readonly purpose: string;
  readonly durationMs: number;
  readonly ok: boolean;
  readonly errorCode: string | null;
}

export function callLoggingMiddleware(sink: (entry: RedactedCallLog) => void): Middleware {
  return {
    id: "call-logging",
    after(ctx, _result, durationMs) {
      sink({ at: nowIso(), provider: ctx.provider, model: ctx.model, purpose: ctx.purpose, durationMs, ok: true, errorCode: null });
    },
    onError(ctx, error) {
      const coError = toCoWorkError(error, "provider/request-failed");
      sink({ at: nowIso(), provider: ctx.provider, model: ctx.model, purpose: ctx.purpose, durationMs: 0, ok: false, errorCode: coError.code });
    },
  };
}

export interface PipelineBackoffPolicy {
  readonly maxRetries: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly retryableCodes: ReadonlySet<string>;
}

export const DEFAULT_PIPELINE_BACKOFF: PipelineBackoffPolicy = {
  maxRetries: 2,
  baseDelayMs: 500,
  maxDelayMs: 8000,
  retryableCodes: new Set(["provider/request-failed", "provider/overloaded", "common/timeout", "common/rate-limited"]),
};

/**
 * Retry middleware with jittered backoff. Wraps the call itself, so it
 * must be installed as a full-capture middleware via `retryingPipeline`.
 */
export async function withRetries<T>(
  policy: PipelineBackoffPolicy,
  ctx: CallContext,
  call: () => Promise<T>,
): Promise<T> {
  let attempt = 0;
  let lastError: unknown = null;
  while (attempt <= policy.maxRetries) {
    if (ctx.signal.aborted) {
      throw toCoWorkError(new Error("aborted"), "common/cancelled");
    }
    try {
      return await call();
    } catch (error) {
      const coError = toCoWorkError(error, "provider/request-failed");
      lastError = error;
      if (!policy.retryableCodes.has(coError.code) || attempt >= policy.maxRetries) {
        throw error;
      }
      const delay = Math.min(policy.maxDelayMs, policy.baseDelayMs * Math.pow(2, attempt)) * (0.7 + Math.random() * 0.6);
      await sleep(Math.round(delay), ctx.signal).catch(() => {
        throw toCoWorkError(new Error("aborted during backoff"), "common/cancelled");
      });
      attempt += 1;
    }
  }
  throw lastError;
}

/* ------------------------------------------------------------------ *
 * The composed gateway wrapper
 * ------------------------------------------------------------------ */

export interface GatewayPipelineOptions {
  readonly accountant: UsageAccountant;
  readonly health: ProviderHealthTracker;
  readonly logSink: (entry: RedactedCallLog) => void;
  readonly onUsage?: (report: UsageReport, runId: string | null) => void;
  readonly backoff?: PipelineBackoffPolicy;
}

/**
 * Wraps one adapter call with the full pipeline: enforcement, circuit,
 * retries, logging, and usage recording. This is what the gateway calls.
 */
export async function callThroughPipeline<T>(
  options: GatewayPipelineOptions,
  ctx: CallContext,
  call: () => Promise<T>,
): Promise<T> {
  const middlewares: Middleware[] = [
    usageEnforcementMiddleware(options.accountant),
    circuitBreakerMiddleware(options.health),
    callLoggingMiddleware(options.logSink),
  ];
  const backoff = options.backoff ?? DEFAULT_PIPELINE_BACKOFF;
  return (await runPipeline(middlewares, ctx, async () => {
    const result = await withRetries(backoff, ctx, call);
    // Record estimated usage post-call (adapters report exact numbers
    // through the streaming path; this covers non-streaming calls).
    if (options.onUsage !== undefined) {
      options.onUsage(
        {
          provider: ctx.provider as never,
          model: ctx.model,
          purpose: ctx.purpose,
          inputTokens: ctx.estimatedInputTokens,
          outputTokens: 0,
          estimatedCostMicros: options.accountant.estimate(ctx.provider, ctx.model, ctx.estimatedInputTokens, 0),
          isEstimate: true,
          durationMs: 0,
          rawReport: null,
        },
        ctx.runId,
      );
    }
    return result;
  })) as T;
}
