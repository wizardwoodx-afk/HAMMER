/**
 * shared/types/errors.ts — Platform error taxonomy.
 */

/** Stable error codes across the platform. */
export type EdaoErrorCode =
  | 'EDAO_UNKNOWN'
  | 'EDAO_NOT_FOUND'
  | 'EDAO_INVALID'
  | 'EDAO_DENIED'
  | 'EDAO_CONFLICT'
  | 'EDAO_EXHAUSTED'
  | 'EDAO_TIMEOUT'
  | 'EDAO_ILLEGAL_TRANSITION'
  | 'EDAO_SCHEMA';

/** A structured platform error. */
export class EdaoError extends Error {
  readonly code: EdaoErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(code: EdaoErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'EdaoError';
    this.code = code;
    this.details = details ?? {};
  }
}

/** Guard: is this an EdaoError? */
export function isEdaoError(value: unknown): value is EdaoError {
  return value instanceof EdaoError;
}
