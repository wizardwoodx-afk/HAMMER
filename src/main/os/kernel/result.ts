/**
 * SelfImpulse OS — kernel/result
 *
 * Explicit Result type for pipeline stages where exceptions would be too
 * coarse: policy decisions, memory writes, verification steps. Errors are
 * still OsError instances at the edges; Result keeps happy-path composition
 * terse and forces callers to acknowledge failure modes.
 */

import { OsError, toOsError } from "./errors";

export type Result<T, E = OsError> = { ok: true; value: T } | { ok: false; error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

export function errFrom(error: unknown, code?: Parameters<typeof toOsError>[1]): Result<never, OsError> {
  return { ok: false, error: toOsError(error, code) };
}

export function isOk<T, E>(r: Result<T, E>): r is { ok: true; value: T } {
  return r.ok;
}

/** Map the success channel; failures pass through untouched. */
export function map<T, U, E>(r: Result<T, E>, f: (v: T) => U): Result<U, E> {
  return r.ok ? { ok: true, value: f(r.value) } : r;
}

/** Chain a fallible continuation onto a success. */
export async function flatMap<T, U, E>(r: Result<T, E>, f: (v: T) => Promise<Result<U, E>>): Promise<Result<U, E>> {
  return r.ok ? await f(r.value) : r;
}

/** Unwrap or throw — only at genuine boundaries (API routes, loop head). */
export function unwrap<T>(r: Result<T, OsError>): T {
  if (r.ok) return r.value;
  throw r.error;
}

/** Collect a list of Results into a Result of list (fail-fast). */
export function all<T, E>(rs: readonly Result<T, E>[]): Result<T[], E> {
  const out: T[] = [];
  for (const r of rs) {
    if (!r.ok) return r as Result<never, E>;
    out.push(r.value);
  }
  return { ok: true, value: out };
}
