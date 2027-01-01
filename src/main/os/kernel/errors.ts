/**
 * SelfImpulse OS — kernel/errors
 *
 * One error type for the whole OS with machine-readable codes. Every error is
 * safe to log: message + details never contain message content from either
 * space (the wall's sanitize layer strips it before audit emission).
 */

export type OsErrorCode =
  | "wall_violation" // attempted cross-space access — the big one
  | "wrong_space" // message routed to the wrong engine; redirect offered
  | "not_found"
  | "policy_denied" // policy level 'never' refused the tool call
  | "approval_required" // loop must pause and create an approval
  | "approval_expired"
  | "approval_mismatch" // args hash differs from approved args
  | "injection_blocked" // untrusted content tried to steer the agent
  | "storage_corrupt"
  | "storage_locked"
  | "crypto_failure"
  | "schema_invalid" // tool arguments failed zod validation
  | "task_limit" // max steps / tool calls / time / budget exceeded
  | "task_stopped" // user pressed stop
  | "model_unavailable"
  | "model_degraded"
  | "connector_disconnected"
  | "connector_scope"
  | "quota_exceeded"
  | "unauthorized"
  | "conflict" // e.g. memory conflict question required
  | "bad_request"
  | "internal";

export class OsError extends Error {
  readonly code: OsErrorCode;
  readonly detail?: Record<string, string | number | boolean | null>;
  readonly retryable: boolean;
  /** When the error arose inside a tool, the originating tool name. */
  readonly tool?: string;

  constructor(
    code: OsErrorCode,
    message: string,
    opts: { detail?: Record<string, string | number | boolean | null>; retryable?: boolean; tool?: string } = {}
  ) {
    super(`[${code}] ${message}`);
    this.name = "OsError";
    this.code = code;
    this.detail = opts.detail;
    this.retryable = opts.retryable ?? false;
    this.tool = opts.tool;
  }

  toJSON() {
    return { code: this.code, message: this.message, detail: this.detail, tool: this.tool };
  }
}

/** Wall-specific error — thrown on any cross-space touch. Always non-retryable. */
export class WallViolationError extends OsError {
  readonly from: string;
  readonly attempted: string;
  constructor(from: string, attempted: string, why: string) {
    super("wall_violation", `cross-space access refused: ${why}`, {
      detail: { from, attempted },
    });
    this.name = "WallViolationError";
    this.from = from;
    this.attempted = attempted;
  }
}

export function isOsError(value: unknown): value is OsError {
  return value instanceof OsError;
}

export function toOsError(value: unknown, fallback: OsErrorCode = "internal"): OsError {
  if (value instanceof OsError) return value;
  const message = value instanceof Error ? value.message : String(value);
  return new OsError(fallback, message, { retryable: false });
}
