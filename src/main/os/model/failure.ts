/**
 * SelfImpulse OS — model/failure
 *
 * The never-stall completion chain: primary -> fallback -> sim (the
 * deterministic engine that cannot fail). Every attempt is bounded by the
 * failure policy's timeoutMs (90s default), so a wedged driver can never
 * wedge the task — the chain moves on and the sim floor answers.
 *
 * After the chain is exhausted the caller sees ONE error:
 * OsError("model_degraded", retryable) with blinded per-driver summaries
 * (driver ids and error codes only — never message content).
 *
 * Streaming nuance, documented honestly: when a stream attempt fails AFTER
 * it already emitted deltas, the chain does NOT retry — a second attempt
 * would duplicate already-rendered text in the UI. It fails as
 * model_degraded and lets the loop reconcile with the user.
 */

import { systemClock } from "@/main/os/kernel/clock";
import type { Clock } from "@/main/os/kernel/clock";
import { OsError, isOsError } from "@/main/os/kernel/errors";
import type {
  CostLedger,
  ModelDriver,
  ModelFailurePolicy,
  ModelRequest,
  ModelResponse,
} from "./types";
import type { SimDriverFactory } from "./sim-loader";

/** The production failure policy: 3 attempts, 90s per attempt. */
export const DEFAULT_FAILURE_POLICY: ModelFailurePolicy = {
  maxAttempts: 3,
  fallbackOrder: [],
  timeoutMs: 90_000,
};

/** Options for ModelFailureChain. */
export interface ModelFailureChainOpts {
  /** Attempt budget + per-attempt timeout (default: maxAttempts 3, 90s). */
  policy?: ModelFailurePolicy;
  /**
   * Optional cost ledger: when provided, every SUCCESSFUL attempt is
   * recorded (taskId null — task-scoped accounting is the agent loop's
   * job, which knows the task id).
   */
  ledger?: CostLedger | null;
  /** Injectable clock for deterministic tests (default: systemClock). */
  clock?: Clock;
}

/**
 * ModelFailureChain — attempts drivers in order (primary, fallback,
 * simFactory()) under a ModelFailurePolicy. It implements ModelDriver so
 * it can sit anywhere a driver sits; responses served by a non-primary
 * attempt are marked degraded so the loop and the UI can tell.
 */
export class ModelFailureChain implements ModelDriver {
  readonly id = "model-failure-chain";
  readonly modelTag = "chained";

  private readonly policy: ModelFailurePolicy;
  private readonly ledger: CostLedger | null;
  private readonly clock: Clock;

  constructor(
    readonly primary: ModelDriver,
    readonly fallback: ModelDriver | null,
    private readonly simFactory: SimDriverFactory,
    opts: ModelFailureChainOpts = {}
  ) {
    this.policy = opts.policy ?? DEFAULT_FAILURE_POLICY;
    this.ledger = opts.ledger ?? null;
    this.clock = opts.clock ?? systemClock;
  }

  /**
   * Always true: the sim floor serves even when both real drivers are
   * down — that is the whole point of the chain. (The sim factory's own
   * availability is not probed here; constructing on demand is cheap.)
   */
  available(): boolean {
    return true;
  }

  /**
   * Run the chain for a plain completion: primary -> fallback -> sim,
   * at most policy.maxAttempts drivers, each bounded by policy.timeoutMs.
   */
  async complete(request: ModelRequest): Promise<ModelResponse> {
    return this.run(request, "complete", undefined);
  }

  /**
   * Run the chain for a streamed completion. Deltas from a failing
   * attempt stop the retry (documented in the module header); a healthy
   * attempt's deltas pass straight through to onDelta.
   */
  async stream(request: ModelRequest, onDelta: (delta: string) => void): Promise<ModelResponse> {
    return this.run(request, "stream", onDelta);
  }

  /**
   * Derive a chain with a different primary (e.g. the router's pick for
   * this turn) while keeping this chain's fallback, sim floor, policy,
   * ledger and clock. Used by the agent loop to compose router + chain.
   */
  withPrimary(driver: ModelDriver): ModelFailureChain {
    return new ModelFailureChain(driver, this.fallback, this.simFactory, {
      policy: this.policy,
      ledger: this.ledger,
      clock: this.clock,
    });
  }

  /** The active policy (attempt budget + per-attempt timeout). */
  failurePolicy(): ModelFailurePolicy {
    return { ...this.policy, fallbackOrder: [...this.policy.fallbackOrder] };
  }

  /* ---------------------------------------------------------------- */
  /* Internals                                                          */
  /* ---------------------------------------------------------------- */

  /**
   * The ordered attempt list: primary, then fallback (if any), then a
   * fresh sim driver — truncated to the policy's attempt budget. The
   * policy's fallbackOrder names the intended sequence (metadata for the
   * operator); the constructor order is what actually executes.
   */
  private attemptChain(): readonly ModelDriver[] {
    const chain: ModelDriver[] = [this.primary];
    if (this.fallback !== null) chain.push(this.fallback);
    chain.push(this.simFactory());
    return chain.slice(0, Math.max(1, this.policy.maxAttempts));
  }

  /** Core loop shared by complete() and stream(). */
  private async run(
    request: ModelRequest,
    mode: "complete" | "stream",
    onDelta: ((delta: string) => void) | undefined
  ): Promise<ModelResponse> {
    const attempts = this.attemptChain();
    const failures: string[] = [];
    for (let index = 0; index < attempts.length; index += 1) {
      const driver = attempts[index];
      let emitted = 0;
      // Wrap onDelta so we can tell "failed before output" (safe to retry
      // with the next driver) from "failed mid-stream" (not safe — the UI
      // already rendered those deltas).
      const counted =
        mode === "stream"
          ? (delta: string) => {
              emitted += 1;
              if (onDelta) onDelta(delta);
            }
          : undefined;
      try {
        const response =
          mode === "stream"
            ? await this.withTimeout(driver.stream(request, counted!))
            : await this.withTimeout(driver.complete(request));
        this.recordCost(request, response);
        // Served by a fallback/sim attempt -> mark degraded (the primary
        // path failed before this driver answered).
        return index === 0 ? response : { ...response, degraded: true };
      } catch (err) {
        failures.push(
          isOsError(err) ? `${driver.id}:${err.code}` : `${driver.id}:unexpected`
        );
        if (mode === "stream" && emitted > 0) {
          throw new OsError(
            "model_degraded",
            `streaming attempt "${driver.id}" failed mid-stream after ${emitted} deltas; not retried to avoid duplicated output`,
            { detail: { driver: driver.id, deltas: emitted }, retryable: true }
          );
        }
        // else: fall through to the next driver in the chain.
      }
    }
    throw new OsError(
      "model_degraded",
      `all model attempts failed (${failures.join(" -> ")})`,
      { detail: { attempts: failures.length }, retryable: true }
    );
  }

  /**
   * Race one attempt against the policy timeout. The losing racer's
   * eventual rejection is pre-silenced, so a wedged driver never leaves
   * an unhandled rejection behind while the chain moves on.
   */
  private async withTimeout(promise: Promise<ModelResponse>): Promise<ModelResponse> {
    const guarded = promise.then(
      () => undefined,
      () => undefined
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new OsError(
              "model_unavailable",
              `model attempt timed out after ${this.policy.timeoutMs}ms`,
              { retryable: true }
            )
          ),
        this.policy.timeoutMs
      );
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      clearTimeout(timer);
      void guarded;
    }
  }

  /** Record a successful response's cost when a ledger was provided. */
  private recordCost(request: ModelRequest, response: ModelResponse): void {
    if (this.ledger === null) return;
    this.ledger.record({
      at: this.clock.iso(),
      space: request.space,
      provider: response.provider,
      model: response.model,
      costUnits: response.costUnits,
      taskId: null,
    });
  }
}
