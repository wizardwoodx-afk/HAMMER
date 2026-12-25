/**
 * Binary min-heap priority queue with a stable tie-breaker, used by skill
 * eviction ranking, curation percentile selection and event scheduling.
 */

export interface PriorityQueueOptions<T> {
  /** Comparator: negative means `a` has higher priority (comes out first). */
  compare: (a: T, b: T) => number;
}

export class PriorityQueue<T> {
  private readonly heap: T[] = [];
  private readonly compare: (a: T, b: T) => number;

  constructor(opts: PriorityQueueOptions<T>) {
    this.compare = opts.compare;
  }

  get size(): number {
    return this.heap.length;
  }

  isEmpty(): boolean {
    return this.heap.length === 0;
  }

  /** Insert an item. */
  push(item: T): void {
    this.heap.push(item);
    this.siftUp(this.heap.length - 1);
  }

  /** Peek at the highest-priority item without removing it. */
  peek(): T | undefined {
    return this.heap[0];
  }

  /** Remove and return the highest-priority item. */
  pop(): T | undefined {
    const top = this.heap[0];
    const last = this.heap.pop();
    if (this.heap.length > 0 && last !== undefined) {
      this.heap[0] = last;
      this.siftDown(0);
    }
    return top;
  }

  /** Drain all items in priority order. */
  drain(): T[] {
    const out: T[] = [];
    while (this.heap.length > 0) out.push(this.pop()!);
    return out;
  }

  /** Remove all items (no ordering guarantee returned). */
  clear(): void {
    this.heap.length = 0;
  }

  private siftUp(i: number): void {
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.compare(this.heap[i]!, this.heap[parent]!) < 0) {
        [this.heap[i], this.heap[parent]] = [this.heap[parent]!, this.heap[i]!];
        i = parent;
      } else break;
    }
  }

  private siftDown(i: number): void {
    const n = this.heap.length;
    for (;;) {
      const left = 2 * i + 1;
      const right = 2 * i + 2;
      let smallest = i;
      if (left < n && this.compare(this.heap[left]!, this.heap[smallest]!) < 0) smallest = left;
      if (right < n && this.compare(this.heap[right]!, this.heap[smallest]!) < 0) smallest = right;
      if (smallest === i) break;
      [this.heap[i], this.heap[smallest]] = [this.heap[smallest]!, this.heap[i]!];
      i = smallest;
    }
  }
}

/** Min-heap on a numeric score (lower score = higher priority). */
export function minHeapByScore<T>(score: (item: T) => number): PriorityQueue<T> {
  return new PriorityQueue<T>({ compare: (a, b) => score(a) - score(b) });
}

/** Max-heap on a numeric score. */
export function maxHeapByScore<T>(score: (item: T) => number): PriorityQueue<T> {
  return new PriorityQueue<T>({ compare: (a, b) => score(b) - score(a) });
}
