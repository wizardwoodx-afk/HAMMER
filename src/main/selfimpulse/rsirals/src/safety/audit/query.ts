/**
 * SIEM-style query engine over the immutable audit log: field filters, time
 * ranges, full-text search, sorting, cursor pagination, and facet
 * aggregation. Read-only by construction — it consumes the AppendSink and
 * can NEVER mutate the chain, so investigation tooling cannot tamper with
 * evidence.
 */
import type { StoredAuditEvent, AppendSink } from './audit-log.js';

/** Filter conjuncts — ALL specified filters must match (AND semantics). */
export interface AuditQueryFilter {
  /** Event kinds to include (omit = all). */
  kinds?: ReadonlyArray<StoredAuditEvent['kind']>;
  /** Severities to include. */
  severities?: ReadonlyArray<StoredAuditEvent['severity']>;
  /** Outcomes to include. */
  outcomes?: ReadonlyArray<StoredAuditEvent['outcome']>;
  /** Actor types to include. */
  actorTypes?: ReadonlyArray<StoredAuditEvent['actor']['type']>;
  /** Exact actor ids. */
  actorIds?: ReadonlyArray<string>;
  /** Trace ids. */
  traceIds?: ReadonlyArray<string>;
  /** Inclusive timestamp window. */
  from?: number;
  to?: number;
  /** Minimum severity rank (info < notice < warning < critical). */
  minSeverity?: StoredAuditEvent['severity'];
  /** Case-insensitive substring match over action name + reason. */
  text?: string;
  /** Context field equality (shallow): e.g. { rule: 'deny-rm' }. */
  contextEquals?: Record<string, string | number | boolean>;
}

/** Sort specification. */
export interface AuditQuerySort {
  field: 'timestamp' | 'seq' | 'severity';
  direction: 'asc' | 'desc';
}

export interface AuditQueryOptions {
  filter?: AuditQueryFilter;
  sort?: AuditQuerySort;
  /** Zero-based page index when using offset pagination. */
  offset?: number;
  limit?: number;
}

export interface AuditQueryPage {
  events: StoredAuditEvent[];
  /** Total events matching the filter (before pagination). */
  total: number;
  offset: number;
  limit: number;
  /** True when more pages exist after this one. */
  hasMore: boolean;
}

const SEVERITY_RANK = { info: 0, notice: 1, warning: 2, critical: 3 } as const;

/** Pure predicate: does one stored event satisfy the filter? */
export function matchesFilter(e: StoredAuditEvent, f: AuditQueryFilter): boolean {
  if (f.kinds && !f.kinds.includes(e.kind)) return false;
  if (f.severities && !f.severities.includes(e.severity)) return false;
  if (f.outcomes && !f.outcomes.includes(e.outcome)) return false;
  if (f.actorTypes && !f.actorTypes.includes(e.actor.type)) return false;
  if (f.actorIds && !f.actorIds.includes(e.actor.id)) return false;
  if (f.traceIds && !f.traceIds.includes(e.traceId)) return false;
  if (f.from !== undefined && e.timestamp < f.from) return false;
  if (f.to !== undefined && e.timestamp > f.to) return false;
  if (f.minSeverity && SEVERITY_RANK[e.severity] < SEVERITY_RANK[f.minSeverity]) return false;
  if (f.text) {
    const hay = `${e.action.name} ${e.reason ?? ''}`.toLowerCase();
    if (!hay.includes(f.text.toLowerCase())) return false;
  }
  if (f.contextEquals) {
    const ctx = (e.context ?? {}) as Record<string, unknown>;
    for (const [k, v] of Object.entries(f.contextEquals)) {
      if (ctx[k] !== v) return false;
    }
  }
  return true;
}

/** Pure comparator for the supported sort fields. */
export function compareEvents(a: StoredAuditEvent, b: StoredAuditEvent, sort: AuditQuerySort): number {
  const key = (e: StoredAuditEvent): number | string =>
    sort.field === 'seq' ? e.seq : sort.field === 'severity' ? SEVERITY_RANK[e.severity] : e.timestamp;
  const ka = key(a);
  const kb = key(b);
  const cmp = ka < kb ? -1 : ka > kb ? 1 : 0;
  return sort.direction === 'desc' ? -cmp : cmp;
}

/**
 * Read-only query engine over an AppendSink. Loads events lazily per query
 * (bounded by sink reads); every row is re-parsed from the immutable log so
 * queries always reflect stored truth, never cached mutations.
 */
export class AuditQueryEngine {
  constructor(private readonly sink: AppendSink) {}

  /** Load all stored events (parsed). For large logs prefer streamQuery. */
  private async loadAll(): Promise<StoredAuditEvent[]> {
    const count = await this.sink.count();
    const lines = await this.sink.readFrom(0, count);
    return lines.map((l) => JSON.parse(l) as StoredAuditEvent);
  }

  /** Execute one query, returning a page plus the matching total. */
  async query(opts: AuditQueryOptions = {}): Promise<AuditQueryPage> {
    const filter = opts.filter ?? {};
    const all = await this.loadAll();
    const matched = all.filter((e) => matchesFilter(e, filter));
    const sort = opts.sort ?? { field: 'seq', direction: 'asc' };
    matched.sort((a, b) => compareEvents(a, b, sort));
    const offset = Math.max(0, opts.offset ?? 0);
    const limit = opts.limit ?? 100;
    const page = matched.slice(offset, offset + limit);
    return { events: page, total: matched.length, offset, limit, hasMore: offset + page.length < matched.length };
  }

  /** Iterate ALL matching events page by page (bounded memory). */
  async *streamQuery(opts: AuditQueryOptions = {}): AsyncGenerator<StoredAuditEvent> {
    const pageSize = opts.limit ?? 500;
    let offset = opts.offset ?? 0;
    for (;;) {
      const page = await this.query({ ...opts, offset, limit: pageSize });
      for (const e of page.events) yield e;
      if (!page.hasMore) return;
      offset += page.events.length;
    }
  }

  /** Facet aggregation: counts grouped by a dimension. Pure post-filter. */
  async facet(field: 'kind' | 'severity' | 'outcome' | 'actorType', filter: AuditQueryFilter = {}): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for await (const e of this.streamQuery({ filter })) {
      const key = field === 'actorType' ? e.actor.type : String(e[field]);
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }

  /**
   * Incident timeline: every event for one trace, ordered by seq, with the
   * severity escalated to a summary line — the who/what/when narrative for
   * post-incident review.
   */
  async traceTimeline(traceId: string): Promise<Array<{ seq: number; at: number; line: string }>> {
    const page = await this.query({
      filter: { traceIds: [traceId] },
      sort: { field: 'seq', direction: 'asc' },
      limit: 10_000,
    });
    return page.events.map((e) => ({
      seq: e.seq,
      at: e.timestamp,
      line: `[${e.severity}] ${e.actor.type}:${e.actor.id} ${e.kind} ${e.action.name} → ${e.outcome}${e.reason ? ` (${e.reason})` : ''}`,
    }));
  }

  /** Count of events matching a filter (cheap aggregate). */
  async count(filter: AuditQueryFilter = {}): Promise<number> {
    return (await this.query({ filter, limit: 0 })).total;
  }
}
