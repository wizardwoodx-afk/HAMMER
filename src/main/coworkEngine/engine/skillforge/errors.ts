/**
 * @cowork/engine — skillforge: error vocabulary.
 *
 * Every skillforge failure carries a stable `skillforge.*` code so callers can
 * branch on machine-readable causes. Errors use the engine taxonomy
 * (CONVENTIONS §4); the factory never throws.
 */

import { EngineError, ValidationError } from "../shared/errors";
import type { ErrorDetails } from "../shared/errors";

/** Namespaced error codes owned by skillforge. */
export const SKILLFORGE_ERROR_CODES = Object.freeze({
  validation: "skillforge.validation",
  notFound: "skillforge.not_found",
  conflict: "skillforge.conflict",
  invalidState: "skillforge.invalid_state",
  integrity: "skillforge.integrity",
  limitExceeded: "skillforge.limit_exceeded",
  internal: "skillforge.internal",
} as const);

/** Any skillforge error code. */
export type SkillForgeErrorCode =
  (typeof SKILLFORGE_ERROR_CODES)[keyof typeof SKILLFORGE_ERROR_CODES];

/** Build a skillforge error with structured context. */
export function skillforgeError(
  code: SkillForgeErrorCode,
  message: string,
  details: ErrorDetails = {},
): EngineError {
  if (code === SKILLFORGE_ERROR_CODES.validation) {
    return new ValidationError(code, message, details);
  }
  return new EngineError(code, message, details);
}
