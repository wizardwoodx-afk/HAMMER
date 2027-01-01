/**
 * Timeout + deadline helpers. Every async boundary in RSIRALS wraps IO with
 * these so a hung model client cannot freeze the loop.
 */

/** Thrown when an operation exceeds its deadline. */
export class TimeoutError extends Error {
  readonly ms: number;
  constructor(ms: number, label?: string) {
    super(`${label ?? 'operation'} timed out after ${ms}ms`);
    this.name = 'TimeoutError';
    this.ms = ms;
  }
}

/**
 * Race `promise` against a timer. Rejects with TimeoutError on expiry.
 * The losing promise is not cancelled (JS limitation) — pass an AbortSignal
 * into the operation itself for real cancellation.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, label?: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new TimeoutError(ms, label)), ms);
    promise.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/**
 * Run `fn` with a fresh AbortSignal that aborts after `ms` or when `parent`
 * aborts. fn receives the composed signal.
 */
export async function runWithTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  ms: number,
  parent?: AbortSignal,
  label?: string,
): Promise<T> {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(new TimeoutError(ms, label)), ms);
  const onParentAbort = () => controller.abort(parent?.reason);
  if (parent) {
    if (parent.aborted) onParentAbort();
    else parent.addEventListener('abort', onParentAbort, { once: true });
  }
  try {
    return await fn(controller.signal);
  } finally {
    clearTimeout(t);
    parent?.removeEventListener('abort', onParentAbort);
  }
}

/** Resolves with the first promise to settle successfully; rejects if all fail or `ms` elapses. */
export function anyOf<T>(promises: Array<Promise<T>>, ms?: number, label?: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let pending = promises.length;
    let settled = false;
    let firstError: unknown;
    if (pending === 0) {
      reject(new Error('anyOf called with no promises'));
      return;
    }
    const fail = (e: unknown) => {
      firstError ??= e;
      if (--pending === 0 && !settled) {
        settled = true;
        reject(firstError);
      }
    };
    for (const p of promises) {
      p.then(
        (v) => {
          if (!settled) {
            settled = true;
            resolve(v);
          }
        },
        (e) => fail(e),
      );
    }
    if (ms !== undefined) {
      const t = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new TimeoutError(ms, label));
        }
      }, ms);
      // allow the event loop to drop the timer once settled
      void Promise.resolve().then(() => {
        if (settled) clearTimeout(t);
      });
    }
  });
}
