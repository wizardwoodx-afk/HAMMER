/**
 * Async utilities: cancellation-aware helpers used across the run loop.
 */

import { CoWorkError } from "@co-think/contracts";

export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(cancelledError());
      return;
    }
    const timer = setTimeout(resolve, ms);
    if (signal !== undefined) {
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(cancelledError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

export function cancelledError(): CoWorkError {
  return new CoWorkError({ code: "common/cancelled", message: "operation cancelled", userSafeMessage: "The operation was cancelled." });
}

export async function withTimeout<T>(promise: Promise<T>, ms: number, code: Parameters<typeof timeoutError>[0], label: string, signal?: AbortSignal): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeoutError(code, label, ms)), ms);
  });
  const abortPromise = signal !== undefined
    ? new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(cancelledError()), { once: true });
      })
    : null;
  try {
    return await Promise.race(abortPromise !== null ? [promise, timeoutPromise, abortPromise] : [promise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function timeoutError(code: "common/timeout" | "tool/timeout", label: string, ms: number): CoWorkError {
  return new CoWorkError({
    code,
    message: `${label} exceeded ${ms}ms`,
    userSafeMessage: "The operation timed out and was stopped.",
  });
}

/** Fair FIFO semaphore for bounding concurrent async work. */
export class Semaphore {
  private readonly queue: (() => void)[] = [];
  private available: number;

  constructor(permits: number) {
    this.available = Math.max(1, permits);
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (this.available > 0) {
      this.available -= 1;
      return this.releaseFactory();
    }
    return new Promise<() => void>((resolve, reject) => {
      const waiter = (): void => {
        resolve(this.releaseFactory());
      };
      this.queue.push(waiter);
      if (signal !== undefined) {
        const onAbort = (): void => {
          const index = this.queue.indexOf(waiter);
          if (index >= 0) {
            this.queue.splice(index, 1);
            reject(cancelledError());
          }
        };
        signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  runExclusive<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.acquire(signal).then((release) => fn().finally(release));
  }

  private releaseFactory(): () => void {
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      const next = this.queue.shift();
      if (next !== undefined) {
        next();
      } else {
        this.available += 1;
      }
    };
  }
}

/** Collect aborted state from multiple signals. */
export function anySignal(...signals: readonly AbortSignal[]): AbortSignal {
  return AbortSignal.any([...signals]);
}

export class AbortGroup {
  private readonly controller = new AbortController();

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  abort(reason?: string): void {
    this.controller.abort(new CoWorkError({ code: "common/cancelled", message: reason ?? "abort group cancelled", userSafeMessage: "The operation was cancelled." }));
  }

  get aborted(): boolean {
    return this.controller.signal.aborted;
  }
}
