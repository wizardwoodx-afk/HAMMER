/**
 * Query engine over the JSONL/document stores: a small, typed query DSL
 * (comparisons, logic combinators, IN, regex) with sorting, projection,
 * pagination and aggregation (count/sum/avg/min/max/group-by). Keeps layer
 * modules free of hand-rolled filter closures over full scans.
 */
import type { JsonlStore } from './jsonl-store.js';
import type { DocumentStore } from './document-store.js';
import { StoreError } from '../../core/errors/index.js';

/** A field path relative to the record root (dot notation). */
export type FieldPath = string;

/** Comparison operators supported by the filter DSL. */
export type FilterOp = 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'nin' | 'contains' | 'matches' | 'exists';

export interface FilterCondition {
  field: FieldPath;
  op: FilterOp;
  /** Right-hand value (array for in/nin, RegExp source for matches). */
  value?: unknown;
}

export type Filter =
  | FilterCondition
  | { and: Filter[] }
  | { or: Filter[] }
  | { not: Filter };

/** Sort specification: field + direction. */
export interface SortSpec {
  field: FieldPath;
  direction?: 'asc' | 'desc';
}

/** Aggregation over grouped rows. */
export interface AggregateSpec {
  /** Group records by this field's value (single group when omitted). */
  groupBy?: FieldPath;
  metrics: Array<{
    /** Output key. */
    key: string;
    fn: 'count' | 'sum' | 'avg' | 'min' | 'max';
    field?: FieldPath;
  }>;
}

export interface QueryOptions<T> {
  filter?: Filter;
  sort?: SortSpec[];
  /** 0-based page index. */
  page?: number;
  pageSize?: number;
  /** Field paths to project (id always kept). */
  project?: FieldPath[];
  /** Optional post-filter predicate on typed records. */
  predicate?: (entity: T) => boolean;
}

export interface QueryResult<T> {
  rows: Array<Partial<T> & { id: string }>;
  total: number;
  page: number;
  pageSize: number | undefined;
  /** Present when `aggregate` was supplied. */
  aggregates?: Array<Record<string, string | number>>;
}

/** Read a dot-path from a record; undefined when missing. */
export function getPath(record: unknown, path: FieldPath): unknown {
  let cur: unknown = record;
  for (const part of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function cmpValues(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** Evaluate a filter against a record. */
export function matchesFilter(record: unknown, filter: Filter): boolean {
  if ('and' in filter) return filter.and.every((f) => matchesFilter(record, f));
  if ('or' in filter) return filter.or.some((f) => matchesFilter(record, f));
  if ('not' in filter) return !matchesFilter(record, filter.not);
  const actual = getPath(record, filter.field);
  switch (filter.op) {
    case 'eq':
      return actual === filter.value;
    case 'ne':
      return actual !== filter.value;
    case 'gt':
      return actual !== undefined && cmpValues(actual, filter.value) > 0;
    case 'gte':
      return actual !== undefined && cmpValues(actual, filter.value) >= 0;
    case 'lt':
      return actual !== undefined && cmpValues(actual, filter.value) < 0;
    case 'lte':
      return actual !== undefined && cmpValues(actual, filter.value) <= 0;
    case 'in':
      return Array.isArray(filter.value) && (filter.value as unknown[]).some((v) => v === actual);
    case 'nin':
      return Array.isArray(filter.value) && !(filter.value as unknown[]).some((v) => v === actual);
    case 'contains':
      return typeof actual === 'string' && actual.includes(String(filter.value));
    case 'matches':
      return typeof actual === 'string' && new RegExp(String(filter.value)).test(actual);
    case 'exists':
      return filter.value ? actual !== undefined : actual === undefined;
    default: {
      // exhaustive guard: FilterOp has no other members
      const never: never = filter.op;
      void never;
      return false;
    }
  }
}

/** Project a record onto the requested fields (id always included). */
function project<T>(record: T, fields: FieldPath[] | undefined): Partial<T> & { id: string } {
  if (!fields || fields.length === 0) return record as Partial<T> & { id: string };
  const out: Record<string, unknown> = { id: (record as { id: string }).id };
  for (const f of fields) {
    const v = getPath(record, f);
    if (v !== undefined) {
      const segs = f.split('.');
      let cur = out;
      for (let i = 0; i < segs.length - 1; i++) {
        const seg = segs[i]!;
        if (typeof cur[seg] !== 'object' || cur[seg] === null) cur[seg] = {};
        cur = cur[seg] as Record<string, unknown>;
      }
      cur[segs[segs.length - 1]!] = v;
    }
  }
  return out as Partial<T> & { id: string };
}

function numeric(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * Execute a query against a store. Works with any `{ list(): Promise<T[]> }`
 * store (JsonlStore, DocumentStore). Aggregations run on the filtered,
 * pre-projection rows.
 */
export async function queryStore<T extends { id: string }>(
  store: Pick<JsonlStore<T>, 'list'> | Pick<DocumentStore<T>, 'list'>,
  opts: QueryOptions<T> & { aggregate?: AggregateSpec },
): Promise<QueryResult<T>> {
  const all = await store.list(opts.predicate);
  const filtered = opts.filter ? all.filter((r) => matchesFilter(r, opts.filter!)) : all;
  let aggregates: Array<Record<string, string | number>> | undefined;
  if (opts.aggregate) {
    aggregates = aggregateRows(filtered, opts.aggregate);
  }
  let rows = [...filtered];
  if (opts.sort && opts.sort.length > 0) {
    const specs = opts.sort;
    rows.sort((a, b) => {
      for (const s of specs) {
        const c = cmpValues(getPath(a, s.field), getPath(b, s.field));
        if (c !== 0) return s.direction === 'desc' ? -c : c;
      }
      return 0;
    });
  }
  const total = rows.length;
  const pageSize = opts.pageSize;
  if (pageSize !== undefined) {
    const page = Math.max(0, opts.page ?? 0);
    rows = rows.slice(page * pageSize, (page + 1) * pageSize);
  }
  return {
    rows: rows.map((r) => project(r, opts.project)),
    total,
    page: opts.page ?? 0,
    pageSize,
    aggregates,
  };
}

/** Compute group aggregations over rows. */
function aggregateRows<T extends { id: string }>(rows: T[], spec: AggregateSpec): Array<Record<string, string | number>> {
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const key = spec.groupBy !== undefined ? String(getPath(r, spec.groupBy) ?? '∅') : '*';
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }
  const out: Array<Record<string, string | number>> = [];
  for (const [key, members] of groups) {
    const row: Record<string, string | number> = spec.groupBy !== undefined ? { [spec.groupBy]: key } : { group: key };
    for (const m of spec.metrics) {
      switch (m.fn) {
        case 'count':
          row[m.key] = members.length;
          break;
        case 'sum':
        case 'avg': {
          const nums = members.map((r) => numeric(getPath(r, m.field ?? ''))).filter((n): n is number => n !== null);
          if (nums.length === 0) {
            row[m.key] = 0;
          } else {
            const sum = nums.reduce((s, n) => s + n, 0);
            row[m.key] = m.fn === 'sum' ? sum : sum / nums.length;
          }
          break;
        }
        case 'min':
        case 'max': {
          const nums = members.map((r) => numeric(getPath(r, m.field ?? ''))).filter((n): n is number => n !== null);
          if (nums.length === 0) row[m.key] = 0;
          else row[m.key] = m.fn === 'min' ? Math.min(...nums) : Math.max(...nums);
          break;
        }
      }
    }
    out.push(row);
  }
  return out;
}

/**
 * Convenience: paged scan used by CLI `store dump` commands. Rejects
 * impossible page parameters early with a typed error.
 */
export function assertPaging(page: number | undefined, pageSize: number | undefined): void {
  if ((page !== undefined && page < 0) || (pageSize !== undefined && (pageSize <= 0 || pageSize > 10_000))) {
    throw new StoreError('invalid paging parameters', { page, pageSize });
  }
}
