/**
 * shared/core/result.ts — The result union (errors as values).
 */

/** Ok branch. */
export interface Ok<T> {
  readonly ok: true;
  readonly value: T;
}

/** Err branch. */
export interface Err<E> {
  readonly ok: false;
  readonly error: E;
}

/** The result union. */
export type Result<T, E> = Ok<T> | Err<E>;

/** Wrap a success value. */
export function ok<T>(value: T): Ok<T> {
  return { ok: true, value };
}

/** Wrap a failure value. */
export function err<E>(error: E): Err<E> {
  return { ok: false, error };
}

/** Run a thunk, converting thrown errors into an Err with the mapper. */
export async function attempt<T, E>(thunk: () => Promise<T> | T, mapError: (error: unknown) => E): Promise<Result<T, E>> {
  try {
    return ok(await thunk());
  } catch (error) {
    return err(mapError(error));
  }
}

/** Map the ok branch, passing errors through. */
export function mapOk<T, U, E>(result: Result<T, E>, fn: (value: T) => U): Result<U, E> {
  return result.ok ? ok(fn(result.value)) : result;
}

/** Unwrap or throw (tests and narrow, known-good paths only). */
export function unwrap<T, E>(result: Result<T, E>): T {
  if (!result.ok) throw new Error(`unwrap on Err: ${JSON.stringify(result.error)}`);
  return result.value;
}
