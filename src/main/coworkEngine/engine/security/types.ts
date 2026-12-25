/**
 * Local result adapter for the security modules.
 *
 * The security operations branch on ordinary failures (a blocked request, a
 * bad signature, a missing secret, a broken chain), so they return a Result
 * rather than throwing. The error channel is the wire-level DomainError.
 */

import { domainError, isDomainError, type DomainError } from '../shared/wireErrors';
import type { Result as SharedResult } from '../shared/result';

export type { Ok, Err } from '../shared/result';
export type { DomainError };
export { ok, err } from '../shared/result';

/** Result whose failure branch is a wire-safe DomainError. */
export type Result<T> = SharedResult<T, DomainError>;

/** Coerce any thrown value into a DomainError. */
function coerce(error: unknown): DomainError {
  if (isDomainError(error)) return error;
  const message = error instanceof Error ? error.message : String(error);
  return domainError('INTERNAL', message, { retryable: true });
}

/** Run an async operation, converting a throw into the Err branch. */
export async function attempt<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    return { ok: false, error: coerce(error) };
  }
}

/** Synchronous counterpart of attempt. */
export function attemptSync<T>(fn: () => T): Result<T> {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    return { ok: false, error: coerce(error) };
  }
}
