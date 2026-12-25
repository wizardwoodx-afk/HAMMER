/**
 * Trace context propagation across async boundaries via AsyncLocalStorage.
 * Every log record and EventBus event should carry the active traceId; this
 * module is the single source of that ambient context.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { ulid } from '../ids/ulid.js';

/** Ambient per-async-context state. */
export interface TraceContext {
  traceId: string;
  /** Optional span (step-level) id. */
  spanId?: string;
  /** Optional nested data (e.g. episodeId). */
  attrs: Record<string, unknown>;
}

const storage = new AsyncLocalStorage<TraceContext>();

/** Run `fn` with a fresh trace context (new traceId). */
export function withNewTrace<T>(fn: () => T, attrs: Record<string, unknown> = {}): T {
  return storage.run({ traceId: ulid(), attrs }, fn);
}

/** Run `fn` within an existing trace context (child spans). */
export function withTrace<T>(ctx: TraceContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

/** Run `fn` inheriting the ambient trace, with added attrs. */
export function withDerivedTrace<T>(fn: () => T, spanId?: string, attrs: Record<string, unknown> = {}): T {
  const parent = storage.getStore();
  return storage.run(
    {
      traceId: parent?.traceId ?? ulid(),
      spanId: spanId ?? parent?.spanId,
      attrs: { ...parent?.attrs, ...attrs },
    },
    fn,
  );
}

/** Current ambient context, or undefined outside any trace. */
export function currentTrace(): TraceContext | undefined {
  return storage.getStore();
}

/** Current traceId, generating an ephemeral one when unset (log fallback). */
export function currentTraceId(): string {
  return storage.getStore()?.traceId ?? 'untraced';
}

/** Bind a promise chain to the current trace context (wrapper for callbacks). */
export function bindTrace<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ctx = storage.getStore();
  return (...args: A): R => (ctx ? storage.run(ctx, () => fn(...args)) : fn(...args));
}
