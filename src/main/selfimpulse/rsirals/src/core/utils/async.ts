/**
 * Async primitives: channels, deferreds, latches and a concurrency-bounded
 * task runner used by rollout orchestration and distillation runners.
 */

/** Deferred promise with external resolve/reject handles. */
export class Deferred<T> {
  readonly promise: Promise<T>;
  resolve!: (v: T) => void;
  reject!: (e: unknown) => void;
  settled = false;

  constructor() {
    this.promise = new Promise<T>((res, rej) => {
      this.resolve = (v) => {
        if (this.settled) return;
        this.settled = true;
        res(v);
      };
      this.reject = (e) => {
        if (this.settled) return;
        this.settled = true;
        rej(e);
      };
    });
  }
}

/** Bounded async queue (channel) with backpressure via max length. */
export class AsyncQueue<T> {
  private items: T[] = [];
  private waiters: Deferred<T>[] = [];
  private closed = false;
  private readonly maxLength: number;
  private overflowWaiter: Deferred<void> | null = null;

  constructor(maxLength = Infinity) {
    this.maxLength = maxLength;
  }

  get size(): number {
    return this.items.length;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** Push an item; waits when the queue is full (bounded backpressure). */
  async push(item: T): Promise<void> {
    if (this.closed) throw new Error('push to closed queue');
    while (this.items.length >= this.maxLength) {
      this.overflowWaiter ??= new Deferred<void>();
      await this.overflowWaiter.promise;
    }
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve(item);
      return;
    }
    this.items.push(item);
  }

  /** Push without waiting; drops the item when full (returns false). */
  tryPush(item: T): boolean {
    if (this.closed || this.items.length >= this.maxLength) return false;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve(item);
      return true;
    }
    this.items.push(item);
    return true;
  }

  /** Take the next item; resolves with undefined when closed and drained. */
  async take(): Promise<T | undefined> {
    const item = this.items.shift();
    if (item !== undefined) {
      this.overflowWaiter?.resolve();
      this.overflowWaiter = null;
      return item;
    }
    if (this.closed) return undefined;
    const d = new Deferred<T>();
    this.waiters.push(d);
    return d.promise;
  }

  /** Close the queue; pending takes resolve with undefined after drain. */
  close(): void {
    this.closed = true;
    for (const w of this.waiters.splice(0)) w.reject(new Error('queue closed'));
  }
}

/** One-shot latch (gate): waiters release when `open()` is called. */
export class Latch {
  private opened = false;
  private readonly waiters: Deferred<void>[] = [];

  isOpen(): boolean {
    return this.opened;
  }

  open(): void {
    this.opened = true;
    for (const w of this.waiters.splice(0)) w.resolve();
  }

  /** Resolve immediately when open; otherwise wait for open(). */
  async wait(): Promise<void> {
    if (this.opened) return;
    const d = new Deferred<void>();
    this.waiters.push(d);
    return d.promise;
  }
}

/**
 * Concurrency-bounded task runner. Tasks submitted via `submit` execute as
 * slots free up; `drain` resolves when all submitted tasks finish.
 */
export class TaskRunner {
  private readonly limit: number;
  private readonly signal?: AbortSignal;
  private running = 0;
  private readonly pending: Array<() => void> = [];
  private errors: unknown[] = [];
  private completed = 0;
  private submitted = 0;

  constructor(limit: number, signal?: AbortSignal) {
    if (limit < 1) throw new RangeError('limit must be >= 1');
    this.limit = limit;
    this.signal = signal;
  }

  /** Submit a task; returns its promise. */
  submit<T>(fn: () => Promise<T>): Promise<T> {
    this.submitted++;
    const d = new Deferred<T>();
    const start = () => {
      if (this.signal?.aborted) {
        d.reject(this.signal.reason ?? new DOMException('Aborted', 'AbortError'));
        this.completed++;
        return;
      }
      this.running++;
      void fn().then(
        (v) => {
          this.running--;
          this.completed++;
          d.resolve(v);
          this.pump();
        },
        (e) => {
          this.running--;
          this.completed++;
          this.errors.push(e);
          d.reject(e);
          this.pump();
        },
      );
    };
    if (this.running < this.limit) start();
    else this.pending.push(start);
    return d.promise;
  }

  /** Wait for all submitted tasks to settle (rejects with the first error). */
  async drain(): Promise<void> {
    while (this.completed < this.submitted) {
      await new Promise<void>((r) => setTimeout(r, 1));
    }
    if (this.errors.length > 0) throw this.errors[0];
  }

  private pump(): void {
    while (this.running < this.limit && this.pending.length > 0) {
      const next = this.pending.shift()!;
      next();
    }
  }
}

/** Memoize an async factory so it runs at most once (lazily). */
export function lazyAsync<T>(factory: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | null = null;
  return () => {
    p ??= factory().catch((e) => {
      p = null; // allow retry after failure
      throw e;
    });
    return p;
  };
}
