/**
 * Counting semaphore + mutex for bounding concurrency (rollouts, tool calls,
 * store writers). FIFO queue; cancellable acquisition.
 */

interface Waiter {
  resolve: (release: () => void) => void;
  reject: (e: unknown) => void;
}

export class Semaphore {
  private available: number;
  private readonly queue: Waiter[] = [];

  constructor(permits: number) {
    if (!Number.isInteger(permits) || permits < 1) throw new RangeError(`permits must be >= 1, got ${permits}`);
    this.available = permits;
  }

  /** Currently available permits. */
  get permits(): number {
    return this.available;
  }

  /** Number of waiters. */
  get waiting(): number {
    return this.queue.length;
  }

  /** Acquire a permit; resolves with a release function. */
  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    if (this.available > 0) {
      this.available--;
      return () => this.release();
    }
    return new Promise<() => void>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject };
      const onAbort = () => {
        const i = this.queue.indexOf(waiter);
        if (i >= 0) this.queue.splice(i, 1);
        reject(signal!.reason ?? new DOMException('Aborted', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const wrappedResolve = (release: () => void) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(release);
      };
      waiter.resolve = wrappedResolve;
      this.queue.push(waiter);
    });
  }

  /** Run `fn` while holding a permit. */
  async withPermit<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(signal);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private release(): void {
    const next = this.queue.shift();
    if (next) next.resolve(() => this.release());
    else this.available++;
  }
}

/** Exclusive lock backed by a 1-permit semaphore. */
export class Mutex extends Semaphore {
  constructor() {
    super(1);
  }
}

/** Map-keyed mutexes so independent resources don't serialize each other. */
export class KeyedMutex<K> {
  private readonly locks = new Map<K, Mutex>();

  async withLock<T>(key: K, fn: () => Promise<T>): Promise<T> {
    let m = this.locks.get(key);
    if (!m) {
      m = new Mutex();
      this.locks.set(key, m);
    }
    return m.withPermit(fn);
  }
}
