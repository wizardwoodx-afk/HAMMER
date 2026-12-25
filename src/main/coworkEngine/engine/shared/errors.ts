/**
 * Engine error taxonomy.
 *
 * Every error thrown inside `@cowork/engine` derives from `EngineError` so the
 * composition shell (and the UI) can rely on a stable shape: a machine
 * `code`, a human message, structured `details`, and an optional `cause`.
 *
 * Spec reference: §7.4 — cross-boundary failures must be typed, never
 * stringly-typed runtime surprises.
 */

/** Structured payload attached to an {@link EngineError}. */
export type ErrorDetails = Record<string, unknown>;

/**
 * Base class for all engine errors.
 *
 * @example
 * ```ts
 * throw new ValidationError("plan.invalid_dag", "Plan contains a cycle", {
 *   cycle: ["s1", "s2", "s1"],
 * });
 * ```
 */
export class EngineError extends Error {
  /** Stable machine-readable code, e.g. `"plan.cycle"`. */
  public readonly code: string;
  /** Structured, serializable context for logs and the trace console. */
  public readonly details: ErrorDetails;
  /** True when this error family is expected in normal operation. */
  public readonly operational: boolean;

  constructor(
    code: string,
    message: string,
    details: ErrorDetails = {},
    options?: { cause?: unknown; operational?: boolean },
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.details = details;
    this.operational = options?.operational ?? true;
    if (options?.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }

  /** Serialize for an event payload or JSON log line (cause-free). */
  toJSON(): { name: string; code: string; message: string; details: ErrorDetails } {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      details: this.details,
    };
  }
}

/** Invalid input at a trust boundary (args, plan, config, policy text). */
export class ValidationError extends EngineError {
  constructor(code: string, message: string, details: ErrorDetails = {}, cause?: unknown) {
    super(code, message, details, { cause, operational: false });
  }
}

/** A plan structure violates the DAG/schema invariants. */
export class PlanValidationError extends ValidationError {
  constructor(message: string, details: ErrorDetails = {}, cause?: unknown) {
    super("plan.invalid", message, details, cause);
  }
}

/** A `$ref` placeholder could not be bound at dispatch time. */
export class BindingError extends EngineError {
  constructor(message: string, details: ErrorDetails = {}, cause?: unknown) {
    super("executor.unbound_ref", message, details, { cause, operational: false });
  }
}

/** A tool invocation failed (after retries) — operational, run-recoverable. */
export class ToolExecutionError extends EngineError {
  constructor(code: string, message: string, details: ErrorDetails = {}, cause?: unknown) {
    super(code, message, details, { cause });
  }
}

/** Permission denied by policy or user; never retried blindly. */
export class PermissionDeniedError extends EngineError {
  constructor(message: string, details: ErrorDetails = {}, cause?: unknown) {
    super("governance.denied", message, details, { cause });
  }
}

/** Budget/pre-call guard tripped — the call must NOT be made. */
export class BudgetExceededError extends EngineError {
  constructor(message: string, details: ErrorDetails = {}, cause?: unknown) {
    super("gateway.budget_exceeded", message, details, { cause });
  }
}

/** Compaction cannot keep the run under the context window. */
export class CompactionThrashError extends EngineError {
  constructor(message: string, details: ErrorDetails = {}, cause?: unknown) {
    super("context.compaction_thrash", message, details, { cause });
  }
}

/** Replay integrity failure — hash chain or recorded output mismatch. */
export class ReplayIntegrityError extends EngineError {
  constructor(message: string, details: ErrorDetails = {}, cause?: unknown) {
    super("replay.integrity", message, details, { cause, operational: false });
  }
}

/** Storage adapter failure (DB unavailable, constraint hit). */
export class StorageError extends EngineError {
  constructor(message: string, details: ErrorDetails = {}, cause?: unknown) {
    super("storage.failure", message, details, { cause });
  }
}

/** Host capability failure (fs/process/net) surfaced through a port. */
export class HostError extends EngineError {
  constructor(code: string, message: string, details: ErrorDetails = {}, cause?: unknown) {
    super(code, message, details, { cause });
  }
}

/** Model provider failed after retries and fallbacks. */
export class ModelCallError extends EngineError {
  constructor(message: string, details: ErrorDetails = {}, cause?: unknown) {
    super("gateway.model_call_failed", message, details, { cause });
  }
}

/** Policy DSL text could not be parsed/evaluated. */
export class PolicyError extends EngineError {
  constructor(code: string, message: string, details: ErrorDetails = {}, cause?: unknown) {
    super(code, message, details, { cause, operational: false });
  }
}

/** Replay-mode guard: an action was attempted that replay forbids. */
export class ReplayGuardError extends EngineError {
  constructor(message: string, details: ErrorDetails = {}, cause?: unknown) {
    super("replay.guard", message, details, { cause, operational: false });
  }
}

/** Cooperative cancellation was requested via AbortSignal. */
export class AbortError extends EngineError {
  constructor(message = "Operation aborted", details: ErrorDetails = {}, cause?: unknown) {
    super("engine.aborted", message, details, { cause });
  }
}

/** The run-state machine received a transition it does not allow. */
export class InvalidTransitionError extends EngineError {
  constructor(message: string, details: ErrorDetails = {}, cause?: unknown) {
    super("runtime.invalid_transition", message, details, { cause, operational: false });
  }
}

/** Skill format/pipeline failure. */
export class SkillError extends EngineError {
  constructor(code: string, message: string, details: ErrorDetails = {}, cause?: unknown) {
    super(code, message, details, { cause });
  }
}

/**
 * Exhaustiveness helper for discriminated-union switches.
 *
 * ```ts
 * switch (ev.type) {
 *   case "run.started": ...
 *   default: return assertNever(ev, `Unhandled event ${ev.type}`);
 * }
 * ```
 */
export function assertNever(value: never, message: string): never {
  throw new EngineError("engine.exhaustiveness", message, { value: String(value) }, {
    operational: false,
  });
}

/**
 * Normalize an unknown thrown value into an {@link EngineError}.
 * Strings, Errors and arbitrary objects are wrapped; EngineError passes
 * through unchanged. Use in every `catch` that rethrows.
 */
export function toEngineError(value: unknown): EngineError {
  if (value instanceof EngineError) return value;
  if (value instanceof Error) {
    return new EngineError("engine.wrapped", value.message || String(value), {}, { cause: value });
  }
  if (typeof value === "string") {
    return new EngineError("engine.wrapped", value);
  }
  return new EngineError("engine.wrapped", "Non-error thrown", { value });
}

/** True when the given value represents a cooperative abort. */
export function isAbort(value: unknown): value is AbortError {
  return value instanceof AbortError;
}
