/**
 * Injectable clock abstraction so every subsystem (rewards, caches, retries,
 * event timestamps) can be tested deterministically.
 * Implements the "Clock port" pattern; real time in prod, fake time in tests.
 */

/** Minimal time interface used throughout RSIRALS. */
export interface Clock {
  /** Current wall time in milliseconds since epoch. */
  now(): number;
  /** Monotonic-ish high-resolution time in milliseconds. */
  monotonic(): number;
  /** Promise that resolves after `ms`, honoring `signal`. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/** Real system clock. */
export class SystemClock implements Clock {
  now(): number {
    return Date.now();
  }
  monotonic(): number {
    return performance.now();
  }
  async sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(t);
        reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}

/**
 * Deterministic clock for tests. `advance(ms)` moves time forward and fires
 * pending sleepers in order.
 */
export class FakeClock implements Clock {
  private current: number;
  private mono = 0;
  private sleepers: Array<{ at: number; resolve: () => void; id: number }> = [];
  private nextId = 0;

  constructor(start = 1_700_000_000_000) {
    this.current = start;
  }

  now(): number {
    return this.current;
  }

  monotonic(): number {
    return ++this.mono;
  }

  async sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const onAbort = () => {
        this.sleepers = this.sleepers.filter((s) => s.id !== id);
        reject(signal!.reason ?? new DOMException('Aborted', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.sleepers.push({
        at: this.current + ms,
        id,
        resolve: () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        },
      });
    });
  }

  /** Advance fake time by `ms`; wakes sleepers whose deadline has passed. */
  advance(ms: number): void {
    const target = this.current + ms;
    for (;;) {
      const due = this.sleepers.filter((s) => s.at <= target).sort((a, b) => a.at - b.at || a.id - b.id);
      if (due.length === 0) break;
      const s = due[0]!;
      this.current = Math.max(this.current, s.at);
      this.sleepers = this.sleepers.filter((x) => x.id !== s.id);
      s.resolve();
    }
    this.current = target;
  }

  /** Number of pending sleepers (test assertion helper). */
  pendingSleepers(): number {
    return this.sleepers.length;
  }
}

/** Default process-wide clock; override via `setClock` in composition roots. */
let globalClock: Clock = new SystemClock();

export function setClock(c: Clock): void {
  globalClock = c;
}

export function getClock(): Clock {
  return globalClock;
}
