/**
 * Batching, chunking, and async map helpers for rollout fan-out and
 * experience-buffer flushing.
 */

/** Split an array into fixed-size chunks (last chunk may be smaller). */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (size < 1) throw new RangeError(`chunk size must be >= 1, got ${size}`);
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Time+size batcher: collects items until either `maxItems` accumulate or
 * `maxDelayMs` elapses since the first item, then flushes via `onFlush`.
 */
export class Batcher<T> {
  private buffer: T[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly maxItems: number;
  private readonly maxDelayMs: number;
  private readonly onFlush: (items: T[]) => Promise<void> | void;
  private flushing = false;

  constructor(opts: { maxItems: number; maxDelayMs: number; onFlush: (items: T[]) => Promise<void> | void }) {
    if (opts.maxItems < 1) throw new RangeError('maxItems must be >= 1');
    this.maxItems = opts.maxItems;
    this.maxDelayMs = opts.maxDelayMs;
    this.onFlush = opts.onFlush;
  }

  get pending(): number {
    return this.buffer.length;
  }

  /** Add an item; flushes synchronously when the size threshold is hit. */
  add(item: T): Promise<void> {
    if (this.buffer.length === 0) {
      this.timer = setTimeout(() => {
        this.timer = null;
        // Timer-driven flush has no caller to observe a rejection; capture it
        // instead of raising an unhandled rejection that would crash the host.
        void this.flush().catch((e: unknown) => {
          this.lastError = e;
        });
      }, this.maxDelayMs);
    }
    this.buffer.push(item);
    if (this.buffer.length >= this.maxItems) return this.flush();
    return Promise.resolve();
  }

  private lastError: unknown = null;

  /** Error from the most recent timer-driven flush (observability only). */
  get flushError(): unknown {
    return this.lastError;
  }

  /** Force-flush whatever is buffered. Safe to call concurrently. */
  async flush(): Promise<void> {
    if (this.flushing) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.buffer.length === 0) return;
    const items = this.buffer;
    this.buffer = [];
    this.flushing = true;
    try {
      await this.onFlush(items);
    } finally {
      this.flushing = false;
    }
  }

  /** Flush and stop timers. */
  async dispose(): Promise<void> {
    await this.flush();
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

/**
 * Map over items with bounded concurrency, preserving order.
 * Rejects on first error (like Promise.all) but lets in-flight tasks finish.
 */
export async function pooledMap<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  if (limit < 1) throw new RangeError('limit must be >= 1');
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return results;
}
