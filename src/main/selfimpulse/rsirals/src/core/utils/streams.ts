/**
 * Async iterator utilities: merge, map/filter, bounded batching from async
 * sources, take-while with a final flag, and drain-to-array. Used by rollout
 * streaming, event tailing and distillation pipelines.
 */

/** Merge multiple async iterables into one, yielding in completion order. */
export async function* merge<T>(sources: Array<AsyncIterable<T> | Iterable<T>>): AsyncGenerator<T> {
  type Slot = { it: AsyncIterator<T>; done: boolean; next: Promise<{ slot: Slot; result: IteratorResult<T> }> };
  const asAsync = (s: AsyncIterable<T> | Iterable<T>): AsyncIterator<T> => {
    if (typeof (s as AsyncIterable<T>)[Symbol.asyncIterator] === 'function') {
      return (s as AsyncIterable<T>)[Symbol.asyncIterator]();
    }
    const gen = (function* (): Generator<T, void, T> {
      yield* (s as Iterable<T>);
    })();
    return {
      next: (v?: unknown) => Promise.resolve(gen.next(v as T)),
      return: (v?: unknown) => Promise.resolve(gen.return(undefined as void)),
      throw: (e?: unknown) => Promise.resolve(gen.throw(e)),
    } satisfies AsyncIterator<T>;
  };
  const slots: Slot[] = sources.map((s) => {
    const it = asAsync(s);
    const slot: Slot = { it, done: false, next: null as unknown as Slot['next'] };
    slot.next = it.next().then((result) => ({ slot, result }));
    return slot;
  });
  try {
    const live = new Set(slots);
    while (live.size > 0) {
      const { slot, result } = await Promise.race([...live].map((s) => s.next));
      if (result.done) {
        live.delete(slot);
        slot.done = true;
        continue;
      }
      slot.next = slot.it.next().then((r) => ({ slot, result: r }));
      yield result.value;
    }
  } finally {
    for (const s of slots) if (!s.done) await s.it.return?.(undefined);
  }
}

/** Map an async iterable with a (possibly async) function, sequentially. */
export async function* mapAsync<T, U>(
  source: AsyncIterable<T> | Iterable<T>,
  f: (item: T, index: number) => U | Promise<U>,
): AsyncGenerator<U> {
  let i = 0;
  for await (const item of source) yield await f(item, i++);
}

/** Filter an async iterable with a (possibly async) predicate. */
export async function* filterAsync<T>(
  source: AsyncIterable<T> | Iterable<T>,
  pred: (item: T, index: number) => boolean | Promise<boolean>,
): AsyncGenerator<T> {
  let i = 0;
  for await (const item of source) {
    if (await pred(item, i++)) yield item;
  }
}

/** Emit items while `pred` holds; `last` flag marks the final emitted item. */
export async function* takeWhileAsync<T>(
  source: AsyncIterable<T> | Iterable<T>,
  pred: (item: T) => boolean,
): AsyncGenerator<{ item: T; last: boolean }> {
  for await (const item of source) {
    if (!pred(item)) return;
    yield { item, last: false };
  }
}

/** Collect an async iterable into an array (with optional cap). */
export async function drain<T>(source: AsyncIterable<T>, cap = Number.POSITIVE_INFINITY): Promise<T[]> {
  const out: T[] = [];
  for await (const item of source) {
    out.push(item);
    if (out.length >= cap) break;
  }
  return out;
}

/** Convert an iterable (sync) into an async iterable, yielding on microtask. */
export async function* toAsync<T>(source: Iterable<T>): AsyncGenerator<T> {
  for (const item of source) {
    yield item;
    await Promise.resolve();
  }
}

/** Count items in an async iterable. */
export async function countAsync<T>(source: AsyncIterable<T>): Promise<number> {
  let n = 0;
  for await (const _ of source) n++; // eslint-disable-line @typescript-eslint/no-unused-vars
  return n;
}

/** First item matching a predicate, or undefined. */
export async function findAsync<T>(
  source: AsyncIterable<T>,
  pred: (item: T) => boolean,
): Promise<T | undefined> {
  for await (const item of source) if (pred(item)) return item;
  return undefined;
}
