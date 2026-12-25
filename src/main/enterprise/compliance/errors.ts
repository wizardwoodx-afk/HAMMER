/**
 * SelfImpulse Enterprise Agent Platform
 * src/compliance/errors.ts
 *
 * Typed failures for the privacy primitives. Every error carries a stable
 * machine code and structured context. Context NEVER includes the raw
 * sensitive value an operation was working on: callers get the offending
 * field name, class or offset instead.
 */

export type ComplianceErrorCode =
  | 'retention-unknown-class'
  | 'retention-invalid-ttl'
  | 'retention-invalid-item'
  | 'erasure-not-found'
  | 'erasure-already-terminal'
  | 'erasure-invalid-request'
  | 'mask-invalid-options'
  | 'mask-invalid-spans'
  | 'pseudonym-invalid-input';

/** One typed failure from the compliance primitives. */
export class ComplianceError extends Error {
  readonly code: ComplianceErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(
    code: ComplianceErrorCode,
    message: string,
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ComplianceError';
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}
