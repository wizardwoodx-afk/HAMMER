/**
 * Cancellation helpers: tree-structured cancellation tokens over AbortSignal
 * with reason preservation, signal combination, and deadline signals.
 * Every async operation in RSIRALS accepts an AbortSignal; these helpers
 * make hierarchical cancellation (trace → span → step) ergonomic.
 */
import { CancelledError } from '../errors/index.js';

/** Create a signal that aborts when any of `signals` aborts. */
export function anySignal(...signals: Array<AbortSignal | undefined>): AbortSignal {
  const controller = new AbortController();
  const firstAborted = signals.find((s) => s?.aborted);
  if (firstAborted) {
    controller.abort(firstAborted.reason);
    return controller.signal;
  }
  const listeners: Array<[AbortSignal, () => void]> = [];
  const cleanup = () => {
    for (const [s, fn] of listeners) s.removeEventListener('abort', fn);
  };
  for (const s of signals) {
    if (!s) continue;
    const fn = () => {
      cleanup();
      controller.abort(s.reason);
    };
    listeners.push([s, fn]);
    s.addEventListener('abort', fn, { once: true });
  }
  return controller.signal;
}

/** Create a child signal that aborts with `parent` or independently. */
export function childSignal(parent: AbortSignal, reason?: unknown): { signal: AbortSignal; cancel: () => void } {
  const controller = new AbortController();
  const onAbort = () => controller.abort(parent.reason);
  if (parent.aborted) {
    controller.abort(parent.reason);
  } else {
    parent.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cancel: () => {
      parent.removeEventListener('abort', onAbort);
      controller.abort(reason ?? new CancelledError('child signal cancelled'));
    },
  };
}

/** Signal that auto-aborts after `ms` (deadline). Uses real setTimeout. */
export function deadlineSignal(ms: number, parent?: AbortSignal): { signal: AbortSignal; cancel: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new CancelledError(`deadline of ${ms}ms exceeded`));
  }, ms);
  const onParentAbort = () => {
    clearTimeout(timer);
    controller.abort(parent?.reason);
  };
  if (parent?.aborted) onParentAbort();
  else parent?.addEventListener('abort', onParentAbort, { once: true });
  return {
    signal: controller.signal,
    cancel: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onParentAbort);
    },
  };
}

/** Run `fn` and swallow cancellation; resolves when cancelled instead of throwing. */
export async function swallowCancel<T>(fn: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  try {
    return await fn(signal);
  } catch (e) {
    if (e instanceof CancelledError || (e instanceof Error && e.name === 'AbortError')) return undefined;
    throw e;
  }
}

/** Throw CancelledError if the signal is already aborted (checkpoint helper). */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new CancelledError('operation aborted');
  }
}

/** True if the error represents cancellation (either of our two encodings). */
export function isCancelled(e: unknown): boolean {
  return e instanceof CancelledError || (e instanceof Error && e.name === 'AbortError');
}
