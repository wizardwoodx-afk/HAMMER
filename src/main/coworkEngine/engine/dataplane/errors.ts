/**
 * @cowork/engine — dataplane: error vocabulary.
 *
 * Every dataplane failure carries a stable `data.*` code so callers can
 * branch on machine-readable causes instead of parsing messages. Errors are
 * built from the engine's taxonomy (CONVENTIONS §4); the factory itself never
 * throws.
 */

import { EngineError, ValidationError } from "../shared/errors";
import type { ErrorDetails } from "../shared/errors";

/** Namespaced error codes owned by the dataplane. */
export const DATA_ERROR_CODES = Object.freeze({
  validation: "data.validation",
  notFound: "data.not_found",
  conflict: "data.conflict",
  parse: "data.parse",
  cast: "data.cast",
  storage: "data.storage",
  unsupported: "data.unsupported",
  limitExceeded: "data.limit_exceeded",
  internal: "data.internal",
} as const);

/** Any dataplane error code. */
export type DataErrorCode = (typeof DATA_ERROR_CODES)[keyof typeof DATA_ERROR_CODES];

/**
 * Build a dataplane error. Validation-shaped codes produce a
 * {@link ValidationError}; operational codes produce an {@link EngineError}.
 *
 * @param code - one of {@link DATA_ERROR_CODES}.
 * @param message - human-readable explanation.
 * @param details - structured, serializable context.
 */
export function dataError(
  code: DataErrorCode,
  message: string,
  details: ErrorDetails = {},
): EngineError {
  if (code === DATA_ERROR_CODES.validation || code === DATA_ERROR_CODES.parse) {
    return new ValidationError(code, message, details);
  }
  return new EngineError(code, message, details);
}

/** Shape tool handlers return when an operation fails. */
export interface ToolErrorPayload {
  readonly code: string;
  readonly message: string;
}

/**
 * Normalize any thrown value into a tool-facing payload.
 *
 * @param error - an unknown thrown value.
 */
export function toToolErrorPayload(error: unknown): ToolErrorPayload {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    "message" in error &&
    typeof (error as { code: unknown }).code === "string" &&
    typeof (error as { message: unknown }).message === "string"
  ) {
    const shaped = error as { code: string; message: string };
    return { code: shaped.code, message: shaped.message };
  }
  return {
    code: DATA_ERROR_CODES.internal,
    message: error instanceof Error ? error.message : String(error),
  };
}
