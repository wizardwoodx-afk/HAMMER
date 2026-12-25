"use client";

/* ============================================================================
   AGENTS module — serialized field save queue
   ----------------------------------------------------------------------------
   Text fields save on a debounce without a Save button, and the host must see
   at most one write per field at a time: while a write is in flight, newer
   values coalesce into one pending value (latest wins) and run after it. A
   failed write is reported back so the owner can restore the last accepted
   value; the queue itself never throws.
   ========================================================================= */

export interface FieldSaveSuccess<T> {
  ok: true;
  value: T;
}

export interface FieldSaveFailure<T> {
  ok: false;
  value: T;
  error: unknown;
}

export type FieldSaveResult<T> = FieldSaveSuccess<T> | FieldSaveFailure<T>;

export interface FieldSaveQueueOptions<T> {
  /** quiet period after the last schedule() before the write starts */
  delayMs: number;
  /** the write itself; a rejection is reported, never rethrown */
  save: (value: T) => Promise<void>;
  onStart?: (value: T) => void;
  onResult?: (result: FieldSaveResult<T>) => void;
  /** nothing is in flight and nothing is pending */
  onIdle?: () => void;
}

export class FieldSaveQueue<T> {
  private readonly options: FieldSaveQueueOptions<T>;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: { value: T } | null = null;
  private chain: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(options: FieldSaveQueueOptions<T>) {
    this.options = options;
  }

  /** Queue a value; the previous pending value is replaced (latest wins). */
  schedule(value: T): void {
    if (this.disposed) return;
    this.pending = { value };
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.enqueueDrain();
    }, this.options.delayMs);
  }

  /** Drop the timer and any pending value without saving it. */
  cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
  }

  /** Save now whatever is pending; resolves when the queue is idle. */
  flush(): Promise<void> {
    if (this.disposed) return this.chain;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.enqueueDrain();
    return this.chain;
  }

  /** true while a value is waiting for its write (timer or in-flight chain) */
  hasPendingWork(): boolean {
    return this.pending !== null || this.timer !== null;
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
  }

  private enqueueDrain(): void {
    this.chain = this.chain.then(() => this.drain());
  }

  private async drain(): Promise<void> {
    while (this.pending && !this.disposed) {
      const { value } = this.pending;
      this.pending = null;
      this.options.onStart?.(value);
      try {
        await this.options.save(value);
        this.options.onResult?.({ ok: true, value });
      } catch (error) {
        this.options.onResult?.({ ok: false, value, error });
      }
    }
    if (!this.disposed) this.options.onIdle?.();
  }
}
