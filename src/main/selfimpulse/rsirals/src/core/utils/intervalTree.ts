/**
 * Interval tree (augmented red-black-free variant using a sorted structure):
 * stores half-open [start, end) intervals with O(log n + k) stabbing queries
 * and range overlap. Used for temporal episode queries and budget windows.
 *
 * Implementation: static tree over sorted endpoints with center-splitting
 * (classical interval-tree layout), rebuilt lazily after bulk inserts.
 */

/** A half-open interval [start, end). */
export interface Interval {
  start: number;
  end: number;
  /** Payload attached to the interval. */
  value?: unknown;
}

/** Internal node: intervals centered at `center`, sorted by start. */
interface INode {
  center: number;
  /** Intervals containing center, sorted by start. */
  leftSorted: Interval[];
  /** Same intervals sorted by end descending. */
  rightSorted: Interval[];
  left: INode | null;
  right: INode | null;
}

/**
 * Interval tree over numeric half-open intervals.
 */
export class IntervalTree {
  private raw: Interval[] = [];
  private root: INode | null = null;

  /** Add an interval; the tree rebuilds lazily on the next query. */
  add(start: number, end: number, value?: unknown): void {
    if (!(end > start)) throw new RangeError(`interval must satisfy end > start (got [${start}, ${end}))`);
    this.raw.push({ start, end, value });
    this.root = null;
  }

  /** Number of stored intervals. */
  get size(): number {
    return this.raw.length;
  }

  /** Build the tree (center-splitting). */
  private build(intervals: Interval[]): INode | null {
    if (intervals.length === 0) return null;
    // median of interval midpoints as center (guarantees left/right progress:
    // the median midpoint is strictly below the max end and above the min start)
    const midpoints = intervals.map((i) => (i.start + i.end) / 2).sort((a, b) => a - b);
    const center = midpoints[Math.floor(midpoints.length / 2)]!;
    const centered: Interval[] = [];
    const leftOf: Interval[] = [];
    const rightOf: Interval[] = [];
    for (const i of intervals) {
      if (i.end <= center) leftOf.push(i);
      else if (i.start > center) rightOf.push(i);
      else centered.push(i);
    }
    const leftSorted = [...centered].sort((a, b) => a.start - b.start);
    const rightSorted = [...centered].sort((a, b) => b.end - a.end);
    return {
      center,
      leftSorted,
      rightSorted,
      left: this.build(leftOf),
      right: this.build(rightOf),
    };
  }

  private ensureBuilt(): void {
    if (!this.root && this.raw.length > 0) this.root = this.build(this.raw);
  }

  /** All intervals containing point `p` (stabbing query). */
  stab(p: number): Interval[] {
    this.ensureBuilt();
    const out: Interval[] = [];
    let node = this.root;
    while (node) {
      if (p < node.center) {
        for (const i of node.leftSorted) {
          if (i.start > p) break; // sorted by start
          out.push(i);
        }
        node = node.left;
      } else if (p > node.center) {
        for (const i of node.rightSorted) {
          if (i.end <= p) break; // sorted by end desc; end > p required
          out.push(i);
        }
        node = node.right;
      } else {
        out.push(...node.leftSorted);
        break;
      }
    }
    return out;
  }

  /** All intervals overlapping the query interval [qs, qe). */
  overlap(qs: number, qe: number): Interval[] {
    if (!(qe > qs)) throw new RangeError('query interval must satisfy qe > qs');
    this.ensureBuilt();
    const out: Interval[] = [];
    const visit = (node: INode | null): void => {
      if (!node) return;
      for (const i of node.leftSorted) {
        if (i.end <= qs) continue;
        if (i.start >= qe) break;
        out.push(i);
      }
      // intervals fully left of the query (end <= qs) can still overlap when
      // start < qs <= end — covered above; recurse geometrically
      if (qs < node.center) visit(node.left);
      if (qe > node.center) visit(node.right);
    };
    visit(this.root);
    return out;
  }

  /** Intervals wholly contained in [qs, qe). */
  contained(qs: number, qe: number): Interval[] {
    return this.overlap(qs, qe).filter((i) => i.start >= qs && i.end <= qe);
  }

  /** Remove all intervals. */
  clear(): void {
    this.raw = [];
    this.root = null;
  }

  /** All intervals sorted by start (snapshot). */
  all(): Interval[] {
    return [...this.raw].sort((a, b) => a.start - b.start || a.end - b.end);
  }
}

/** Merge touching/overlapping intervals into disjoint covers; returns merged bounds. */
export function mergeIntervals(intervals: readonly Interval[]): Interval[] {
  const sorted = [...intervals].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Interval[] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.start <= last.end) {
      last.end = Math.max(last.end, i.end);
    } else {
      out.push({ start: i.start, end: i.end });
    }
  }
  return out;
}

/** Total covered length of a set of intervals (after merging overlaps). */
export function coveredLength(intervals: readonly Interval[]): number {
  return mergeIntervals(intervals).reduce((acc, i) => acc + (i.end - i.start), 0);
}
