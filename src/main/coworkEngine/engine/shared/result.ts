/**
 * Result type for expected operational failures.
 *
 * Exceptions are for programmer errors and impossible states (CONVENTIONS §4).
 * Operations whose failure is a *normal outcome the caller must branch on*
 * (tool calls, check evaluations, policy decisions, storage probes) return
 * `Result<T, E>`. This keeps failure handling explicit at call sites.
 */

import { toEngineError } from "./errors";

/** Ok branch. */
export interface Ok<T> {
  ok: true;
  value: T;
}
/** Err branch. */
export interface Err<E> {
  ok: false;
  error: E;
}
/** Either value or error; discriminate with `res.ok`. */
export type Result<T, E = Error> = Ok<T> | Err<E>;

/** Wrap a success value. */
export function ok<T>(value: T): Ok<T> {
  return { ok: true, value };
}

/** Wrap a failure. */
export function err<E>(error: E): Err<E> {
  return { ok: false, error };
}

/**
 * Run `fn` and capture any throw as the Err branch.
 * Unknown throws are normalized through `toEngineError`.
 */
export async function attempt<T>(fn: () => Promise<T>): Promise<Result<T, Error>> {
  try {
    return ok(await fn());
  } catch (e) {
    return err(toEngineError(e));
  }
}

/** Synchronous variant of {@link attempt}. */
export function attemptSync<T>(fn: () => T): Result<T, Error> {
  try {
    return ok(fn());
  } catch (e) {
    return err(toEngineError(e));
  }
}

/**
 * Map the Ok value, passing Err through.
 * @example
 * ```ts
 * const len = mapResult(await attempt(readFile), (s) => s.length);
 * ```
 */
export function mapResult<T, U, E>(r: Result<T, E>, fn: (value: T) => U): Result<U, E> {
  return r.ok ? ok(fn(r.value)) : r;
}

/**
 * Chain another Result-producing operation onto an Ok, short-circuit on Err.
 * The async version awaits the continuation.
 */
export async function flatMapResult<T, U, E>(
  r: Result<T, E>,
  fn: (value: T) => Promise<Result<U, E>>,
): Promise<Result<U, E>> {
  return r.ok ? await fn(r.value) : r;
}

/** Unwrap: return the value or throw the error (terminal boundaries only). */
export function unwrap<T, E>(r: Result<T, E>): T {
  if (r.ok) return r.value;
  throw r.error;
}

/**
 * Unwrap into a plain object for event payloads / JSON:
 * `{ ok: true, value }` or `{ ok: false, error: message }`.
 */
export function resultToPayload<T>(r: Result<T>): Record<string, unknown> {
  return r.ok
    ? { ok: true, value: r.value }
    : { ok: false, error: r.error instanceof Error ? r.error.message : String(r.error) };
}

/** Partition an array of Results into values and errors, order-preserving. */
export function partition<T, E>(results: Result<T, E>[]): { values: T[]; errors: E[] } {
  const values: T[] = [];
  const errors: E[] = [];
  for (const r of results) {
    if (r.ok) values.push(r.value);
    else errors.push(r.error);
  }
  return { values, errors };
}

/**
 * Map a Result's error channel into a different error type, passing Ok through.
 */
export function mapErr<T, E, F>(result: Result<T, E>, mapper: (error: E) => F): Result<T, F> {
  return result.ok ? result : err(mapper(result.error));
}

/**
 * Collapse an array of Results into a single Result (first failure wins).
 */
export function allOk<T, E>(results: ReadonlyArray<Result<T, E>>): Result<T[], E> {
  const values: T[] = [];
  for (const r of results) {
    if (!r.ok) return r;
    values.push(r.value);
  }
  return ok(values);
}
