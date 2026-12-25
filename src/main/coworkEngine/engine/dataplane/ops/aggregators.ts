/**
 * @cowork/engine — dataplane: streaming aggregators.
 *
 * One implementation of every aggregate primitive, shared by group-by, pivot,
 * windows and the profiler. An aggregator consumes one cell per `push` and
 * produces one result at `result()`. Nulls are skipped by everything except
 * `count` (which counts rows) and `first`/`last` (which track nulls).
 * Mean/variance use Welford's online algorithm for numerical stability.
 */

import type { AggregateFnName, CellValue } from "../types";
import { compareCells, encodeKeyCell, renderCellToString } from "../frame";
import { dataError, DATA_ERROR_CODES } from "../errors";

/** A streaming aggregate accumulator. */
export interface Aggregator {
  readonly fn: AggregateFnName;
  push(value: CellValue): void;
  result(): CellValue;
}

function toNumber(value: CellValue): number | null {
  if (value === null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value ? 1 : 0;
  return null;
}

class Welford {
  private count = 0;
  private mean = 0;
  private m2 = 0;

  push(value: number): void {
    this.count++;
    const delta = value - this.mean;
    this.mean += delta / this.count;
    this.m2 += delta * (value - this.mean);
  }

  get avg(): number | null {
    return this.count === 0 ? null : this.mean;
  }

  get variance(): number | null {
    if (this.count === 0) return null;
    return this.count === 1 ? 0 : this.m2 / (this.count - 1);
  }

  get stddev(): number | null {
    const variance = this.variance;
    return variance === null ? null : Math.sqrt(variance);
  }
}

function interpolatePercentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0] ?? null;
  const position = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower] ?? null;
  const weight = position - lower;
  return (sorted[lower] ?? 0) * (1 - weight) + (sorted[upper] ?? 0) * weight;
}

/** Options for {@link createAggregator}. */
export interface AggregatorOptions {
  /** Percentile point in (0, 100]; required for the percentile aggregator. */
  readonly p?: number;
}

/**
 * Create an aggregator for `fn`. A `count` aggregator counts every push,
 * including null values.
 */
export function createAggregator(fn: AggregateFnName, options: AggregatorOptions = {}): Aggregator {
  switch (fn) {
    case "count": {
      let n = 0;
      return { fn, push: () => { n++; }, result: () => n };
    }
    case "sum": {
      let total: number | null = null;
      return {
        fn,
        push: (value) => {
          const number = toNumber(value);
          if (number !== null) total = (total ?? 0) + number;
        },
        result: () => total,
      };
    }
    case "min": {
      let best: CellValue = null;
      return {
        fn,
        push: (value) => {
          if (value === null) return;
          if (best === null || compareCells(value, best) < 0) best = value;
        },
        result: () => best,
      };
    }
    case "max": {
      let best: CellValue = null;
      return {
        fn,
        push: (value) => {
          if (value === null) return;
          if (best === null || compareCells(value, best) > 0) best = value;
        },
        result: () => best,
      };
    }
    case "avg": {
      const w = new Welford();
      return {
        fn,
        push: (value) => {
          const number = toNumber(value);
          if (number !== null) w.push(number);
        },
        result: () => w.avg,
      };
    }
    case "first": {
      let seen: CellValue = null;
      let sawAny = false;
      return {
        fn,
        push: (value) => {
          if (!sawAny) {
            seen = value;
            sawAny = true;
          }
        },
        result: () => (sawAny ? seen : null),
      };
    }
    case "last": {
      let seen: CellValue = null;
      return { fn, push: (value) => { seen = value; }, result: () => seen };
    }
    case "countDistinct": {
      const seen = new Set<string>();
      let sawNull = false;
      return {
        fn,
        push: (value) => {
          if (value === null) {
            sawNull = true;
            return;
          }
          seen.add(encodeKeyCell(value));
        },
        result: () => seen.size + (sawNull ? 1 : 0),
      };
    }
    case "percentile": {
      const p = options.p;
      if (typeof p !== "number" || !Number.isFinite(p) || p <= 0 || p > 100) {
        throw dataError(DATA_ERROR_CODES.validation, "percentile requires p in (0, 100]", { p: p ?? null });
      }
      const collected: number[] = [];
      return {
        fn,
        push: (value) => {
          const number = toNumber(value);
          if (number !== null) collected.push(number);
        },
        result: () => interpolatePercentile([...collected].sort((a, b) => a - b), p),
      };
    }
    case "stddev":
    case "variance": {
      const w = new Welford();
      return {
        fn,
        push: (value) => {
          const number = toNumber(value);
          if (number !== null) w.push(number);
        },
        result: () => (fn === "stddev" ? w.stddev : w.variance),
      };
    }
  }
}

/** Validate percentile `p` at a spec boundary. */
export function validateAggregatorSpec(spec: {
  readonly fn: AggregateFnName;
  readonly p?: number;
}): void {
  if (spec.fn === "percentile") {
    const p = spec.p;
    if (typeof p !== "number" || !Number.isFinite(p) || p <= 0 || p > 100) {
      throw dataError(DATA_ERROR_CODES.validation, "percentile requires p in (0, 100]", {
        p: p ?? null,
      });
    }
  }
}

/** Default output name for an aggregate spec. */
export function defaultAggregateName(
  fn: AggregateFnName,
  arg: string | undefined,
  p: number | undefined,
): string {
  if (fn === "count" && arg === undefined) return "count";
  if (fn === "percentile" && typeof p === "number") {
    return `p${Number.isInteger(p) ? String(p) : p.toFixed(1)}_${arg ?? "value"}`;
  }
  return `${fn}_${arg ?? "value"}`;
}

/** Render a group key cell for display. */
export function keyToDisplay(value: CellValue): string {
  return renderCellToString(value);
}
