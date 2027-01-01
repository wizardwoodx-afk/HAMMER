/**
 * Result<T,E> pattern: explicit error handling for expected failure modes
 * (validation, store misses, policy denials) while exceptional bugs keep
 * using thrown typed errors.
 */

/** Discriminated result type. */
export type Result<T, E = Error> =
  | { ok: true; value: T }
  | { ok: false; error: E };

/** Wrap a success value. */
export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

/** Wrap an error value. */
export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

/** Run `fn`, catching thrown errors into Results. Type predicate narrows. */
export async function toResult<T>(
  fn: () => Promise<T>,
  mapError: (e: unknown) => Error = (e) => (e instanceof Error ? e : new Error(String(e))),
): Promise<Result<T, Error>> {
  try {
    return ok(await fn());
  } catch (e) {
    return err(mapError(e));
  }
}

/** Synchronous variant of `toResult`. */
export function fromThrow<T>(fn: () => T, mapError?: (e: unknown) => Error): Result<T, Error> {
  try {
    return ok(fn());
  } catch (e) {
    return err(mapError ? mapError(e) : e instanceof Error ? e : new Error(String(e)));
  }
}

/** Unwrap or throw (for call sites where failure is genuinely impossible). */
export function unwrap<T, E>(r: Result<T, E>): T {
  if (r.ok) return r.value;
  throw r.error instanceof Error ? r.error : new Error(String(r.error));
}

/** Unwrap with a fallback value. */
export function unwrapOr<T, E>(r: Result<T, E>, fallback: T): T {
  return r.ok ? r.value : fallback;
}

/** Map the success channel. */
export function mapResult<T, U, E>(r: Result<T, E>, f: (v: T) => U): Result<U, E> {
  return r.ok ? ok(f(r.value)) : r;
}

/** Map the error channel. */
export function mapErr<T, E, F>(r: Result<T, E>, f: (e: E) => F): Result<T, F> {
  return r.ok ? r : err(f(r.error));
}

/** Flat-map the success channel. */
export function andThen<T, U, E>(r: Result<T, E>, f: (v: T) => Result<U, E>): Result<U, E> {
  return r.ok ? f(r.value) : r;
}
