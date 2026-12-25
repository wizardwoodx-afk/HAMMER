import type { DurableContext } from './context'
import type { DurableStore } from './store'

/**
 * SelfImpulse VirtualObject — Keyed, serialized durable session/entity.
 *
 * Guarantees single-writer concurrency per object key (preventing race
 * conditions on concurrent turns/messages) and idempotent invocation
 * deduplication backed by DurableStore.
 */
export class VirtualObjectRegistry {
  private readonly queues = new Map<string, Promise<unknown>>()

  constructor(private readonly store: DurableStore) {}

  /**
   * Serializes access to `objectKey` so concurrent callers execute strictly
   * in FIFO order against the same durable context.
   */
  runExclusive<T>(
    objectKey: string,
    fn: (ctx: DurableContext) => Promise<T>
  ): Promise<T> {
    const prev = this.queues.get(objectKey) ?? Promise.resolve()
    const next = prev.then(async () => {
      const ctx = await this.store.context(objectKey)
      return fn(ctx)
    })
    const settled = next.catch(() => undefined)
    this.queues.set(objectKey, settled)
    return next.finally(() => {
      if (this.queues.get(objectKey) === settled) {
        this.queues.delete(objectKey)
      }
    })
  }

  /**
   * Runs an operation once per `idempotencyKey` on `objectKey`, returning the
   * persisted result on duplicate calls.
   */
  invokeIdempotent<T>(
    objectKey: string,
    idempotencyKey: string,
    fn: () => Promise<T>
  ): Promise<T> {
    return this.runExclusive(objectKey, (ctx) =>
      ctx.run(`idemp:${idempotencyKey}`, fn)
    )
  }
}
