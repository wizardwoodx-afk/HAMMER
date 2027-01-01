/**
 * Typed error model. Errors carry a stable machine-readable code, a
 * user-safe message (no paths, tokens, or provider internals), and optional
 * structured details. Everything crossing the IPC boundary must already be
 * user-safe; `redactForUser` is the single funnel for that.
 */

export const ERROR_CODES = [
  // common
  "common/invalid-input",
  "common/invalid-state",
  "common/not-found",
  "common/conflict",
  "common/cancelled",
  "common/timeout",
  "common/unimplemented",
  "common/internal",
  "common/unsupported-version",
  "common/rate-limited",
  // run
  "run/unknown",
  "run/invalid-transition",
  "run/budget-exceeded",
  "run/budget-would-exceed",
  "run/loop-detected",
  "run/cancel-requested",
  "run/lease-lost",
  "run/not-running",
  "run/already-active",
  "run/coordinator-lock-held",
  // plan
  "plan/invalid-schema",
  "plan/duplicate-step-id",
  "plan/unknown-dependency",
  "plan/cyclic-dependency",
  "plan/self-dependency",
  "plan/too-many-steps",
  "plan/unknown-tool",
  "plan/disallowed-tool",
  "plan/scope-outside-grants",
  "plan/invalid-budget",
  "plan/untestable-completion",
  "plan/missing-question-answer",
  "plan/no-ready-step",
  "plan/revision-conflict",
  "plan/contract-expansion",
  "plan/planning-failed",
  // policy
  "policy/denied",
  "policy/no-grant",
  "policy/grant-revoked",
  "policy/scope-exceeded",
  "policy/approval-required",
  "policy/approval-missing",
  "policy/approval-expired",
  "policy/approval-consumed",
  "policy/approval-mismatch",
  "policy/contract-violation",
  "policy/path-escapes-root",
  "policy/path-not-canonical",
  "policy/operation-not-allowed",
  "policy/network-denied",
  "policy/ssrf-blocked",
  "policy/step-up-required",
  // tool
  "tool/unknown",
  "tool/invalid-arguments",
  "tool/invalid-result",
  "tool/execution-failed",
  "tool/timeout",
  "tool/cancelled",
  "tool/target-missing",
  "tool/target-changed",
  "tool/output-limit-exceeded",
  "tool/reconciliation-needed",
  "tool/mcp-server-consent-required",
  "tool/mcp-transport-failed",
  // storage
  "storage/open-failed",
  "storage/migration-failed",
  "storage/constraint-violation",
  "storage/serialization-failed",
  "storage/event-gap",
  "storage/backup-failed",
  "storage/restore-failed",
  "storage/retention-error",
  // provider
  "provider/not-configured",
  "provider/auth-failed",
  "provider/request-failed",
  "provider/invalid-response",
  "provider/schema-violation",
  "provider/stream-interrupted",
  "provider/unsupported-capability",
  "provider/context-too-large",
  "provider/overloaded",
  "provider/policy-blocked",
  // context
  "context/empty",
  "context/budget-exceeded",
  "context/unknown-source",
  "context/trust-violation",
  // verify
  "verify/unknown-check",
  "verify/check-failed",
  "verify/evidence-missing",
  "verify/not-verifiable",
  // skills
  "skill/invalid-metadata",
  "skill/too-large",
  "skill/unsafe-path",
  "skill/duplicate",
  "skill/not-found",
  "skill/trust-violation",
  // capsule
  "capsule/invalid-manifest",
  "capsule/path-escape",
  "capsule/too-large",
  "capsule/too-many-entries",
  "capsule/checksum-mismatch",
  "capsule/unsupported-version",
  "capsule/import-failed",
  // ipc
  "ipc/unknown-channel",
  "ipc/invalid-payload",
  "ipc/sender-rejected",
  "ipc/renderer-unavailable",
  // secrets
  "secrets/unavailable",
  "secrets/decrypt-failed",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && (ERROR_CODES as readonly string[]).includes(value);
}

export interface ErrorDetails {
  readonly [key: string]: unknown;
}

/**
 * User-safe message: never contains absolute paths, credentials, provider
 * request bodies, or file contents. Details may contain richer data but are
 * only shown through explicit "diagnostics" UI that marks them as technical.
 */
export class CoWorkError extends Error {
  readonly code: ErrorCode;
  readonly details?: ErrorDetails;
  readonly userSafeMessage: string;
  readonly retryable: boolean;
  readonly causedBy?: unknown;

  constructor(args: {
    code: ErrorCode;
    message: string;
    userSafeMessage?: string;
    details?: ErrorDetails;
    retryable?: boolean;
    cause?: unknown;
  }) {
    super(args.message, args.cause !== undefined ? { cause: args.cause } : undefined);
    this.name = "CoWorkError";
    this.code = args.code;
    this.userSafeMessage = args.userSafeMessage ?? defaultUserSafeMessage(args.code);
    this.details = args.details;
    this.retryable = args.retryable ?? defaultRetryable(args.code);
    this.causedBy = args.cause;
  }

  toJSON(): SerializedCoWorkError {
    return {
      name: this.name,
      code: this.code,
      message: this.userSafeMessage,
      details: this.details ?? null,
      retryable: this.retryable,
    };
  }
}

export interface SerializedCoWorkError {
  readonly name: string;
  readonly code: ErrorCode;
  readonly message: string;
  readonly details: ErrorDetails | null;
  readonly retryable: boolean;
}

function defaultUserSafeMessage(code: ErrorCode): string {
  const table: Partial<Record<ErrorCode, string>> = {
    "policy/denied": "This action is not allowed by the current permissions.",
    "policy/approval-required": "Your approval is required before this action can run.",
    "policy/approval-expired": "That approval expired. Please review the action again.",
    "policy/path-escapes-root": "The requested path is outside the folders you granted.",
    "provider/auth-failed": "The model provider rejected the credentials. Check settings.",
    "provider/request-failed": "The model provider request failed. It can be retried.",
    "provider/overloaded": "The model provider is busy. Please retry shortly.",
    "run/budget-exceeded": "The run stopped because it reached its budget limit.",
    "run/loop-detected": "The run stopped because the same failing action repeated.",
    "tool/timeout": "A tool call timed out and was stopped.",
    "tool/target-changed": "The file changed since it was previewed. Re-approve to continue.",
    "capsule/too-large": "That capsule exceeds the import size limit.",
    "capsule/path-escape": "The capsule contains paths outside its own folder.",
  };
  return table[code] ?? "The operation could not be completed.";
}

function defaultRetryable(code: ErrorCode): boolean {
  switch (code) {
    case "common/timeout":
    case "common/rate-limited":
    case "provider/request-failed":
    case "provider/overloaded":
    case "provider/stream-interrupted":
    case "tool/timeout":
    case "storage/backup-failed":
      return true;
    default:
      return false;
  }
}

const ERROR_CODE_PATTERN = /^common\/internal$/;

/** Normalize any thrown value into a CoWorkError without leaking contents. */
export function toCoWorkError(value: unknown, fallbackCode: ErrorCode = "common/internal"): CoWorkError {
  if (value instanceof CoWorkError) {
    return value;
  }
  if (value instanceof Error) {
    const code = ERROR_CODE_PATTERN.test(fallbackCode) ? fallbackCode : fallbackCode;
    return new CoWorkError({
      code,
      message: sanitizeText(value.message),
      userSafeMessage: defaultUserSafeMessage(code),
      cause: value,
    });
  }
  return new CoWorkError({
    code: fallbackCode,
    message: typeof value === "string" ? sanitizeText(value) : "non-error thrown",
  });
}

/**
 * Remove anything that looks like a filesystem path, URL with credentials,
 * bearer token, or long random secret from a message before it is stored or
 * shown. This is defense in depth; errors should already be written safely.
 */
export function sanitizeText(text: string): string {
  return text
    .replace(/(?:\/|\\)[A-Za-z0-9._~@:/\\-]{8,}/g, "<path>")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer <redacted>")
    .replace(/\b(?:sk|ghp|gho|github_pat|xoxb|xoxp)-?[A-Za-z0-9_-]{10,}\b/g, "<redacted-token>")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "<email>")
    .replace(/\b[0-9a-f]{64}\b/gi, "<digest>");
}

export function errorCodeOf(value: unknown, fallback: ErrorCode = "common/internal"): ErrorCode {
  if (value instanceof CoWorkError) {
    return value.code;
  }
  return fallback;
}

/* ------------------------------------------------------------------ *
 * Result type for expected (non-exceptional) failure flows.
 * ------------------------------------------------------------------ */

export type Result<T, E = CoWorkError> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E extends CoWorkError>(error: E): Result<never, E> {
  return { ok: false, error };
}

export function errCode(code: ErrorCode, message: string, details?: ErrorDetails): Result<never, CoWorkError> {
  return err(new CoWorkError({ code, message, details }));
}

export function unwrapResult<T>(result: Result<T, CoWorkError>): T {
  if (result.ok) {
    return result.value;
  }
  throw result.error;
}

export function assertUnreachable(value: never, context: string): never {
  throw new CoWorkError({
    code: "common/internal",
    message: `unreachable in ${context}: ${JSON.stringify(value)}`,
  });
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
