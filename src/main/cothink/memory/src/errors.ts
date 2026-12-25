/**
 * Typed errors for the memory layer.
 *
 * Every failure the memory core can produce carries a stable machine-readable
 * code plus a user-safe message; details stay structured and never carry file
 * contents or secrets.
 */

/** Every error code the memory layer can raise. */
export const MEMORY_ERROR_CODES = [
  "memory/invalid-input",
  "memory/not-found",
  "memory/duplicate-id",
  "memory/persistence-unavailable",
  "memory/persistence-failed",
  "memory/clock-backwards",
  "memory/pipeline-failed",
  "memory/unsupported-snapshot",
] as const;

export type MemoryErrorCode = (typeof MEMORY_ERROR_CODES)[number];

/** Structured, non-secret detail attached to an error. */
export interface MemoryErrorDetails {
  readonly [key: string]: unknown;
}

/** User-safe fallback text per code. */
const USER_SAFE: Readonly<Record<MemoryErrorCode, string>> = {
  "memory/invalid-input": "The memory input was not valid.",
  "memory/not-found": "That memory record could not be found.",
  "memory/duplicate-id": "Two different memories claimed the same id.",
  "memory/persistence-unavailable": "Memory storage is not configured.",
  "memory/persistence-failed": "Memory storage could not be reached.",
  "memory/clock-backwards": "Time moved backwards while processing memory.",
  "memory/pipeline-failed": "The memory pipeline could not finish.",
  "memory/unsupported-snapshot": "That memory snapshot was written by an unsupported version.",
};

/** A typed memory-layer failure. */
export class MemoryError extends Error {
  readonly code: MemoryErrorCode;
  readonly details?: MemoryErrorDetails;
  readonly userSafeMessage: string;
  readonly causedBy?: unknown;

  constructor(args: {
    code: MemoryErrorCode;
    message: string;
    userSafeMessage?: string;
    details?: MemoryErrorDetails;
    cause?: unknown;
  }) {
    super(args.message, args.cause !== undefined ? { cause: args.cause } : undefined);
    this.name = "MemoryError";
    this.code = args.code;
    this.userSafeMessage = args.userSafeMessage ?? USER_SAFE[args.code];
    this.details = args.details;
    this.causedBy = args.cause;
  }
}

/** Whether a value is a MemoryError. */
export function isMemoryError(value: unknown): value is MemoryError {
  return value instanceof MemoryError;
}

/** Normalize anything thrown into a MemoryError without leaking its contents. */
export function toMemoryError(value: unknown, fallback: MemoryErrorCode = "memory/pipeline-failed"): MemoryError {
  if (value instanceof MemoryError) return value;
  if (value instanceof Error) {
    return new MemoryError({ code: fallback, message: value.message, cause: value });
  }
  return new MemoryError({
    code: fallback,
    message: typeof value === "string" ? value : "non-error thrown",
  });
}

/** Code of a thrown value, or the fallback for untyped throws. */
export function memoryErrorCodeOf(value: unknown, fallback: MemoryErrorCode = "memory/pipeline-failed"): MemoryErrorCode {
  return value instanceof MemoryError ? value.code : fallback;
}
