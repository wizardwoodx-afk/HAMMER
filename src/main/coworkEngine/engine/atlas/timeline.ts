// Activity timeline ingest, query, summary extraction and cursor codec.

/**
 * The timeline has two halves: an ingest side that turns bus envelopes into
 * deduped rows with one-line summaries, and a query side that serves filtered,
 * cursor-paginated pages plus the dashboard aggregates. A one-shot backfill
 * from an injected history seam lets the feed be useful immediately after a
 * restart. No subscription, timer or storage engine lives in this module.
 */

import type { AtlasConfig } from './config';
import type { AtlasState } from './state';
import type {
  ActivityBucket,
  BusHistoryFacade,
  JsonValue,
  Millis,
  TimelineEntry,
  TimelineLevel,
  TimelinePage,
  TimelineQueryOptions,
} from './types';
import { TIMELINE_LEVEL_RANKS } from './types';

/* -------------------------------------------------------------------------- */
/* Summary extraction                                                         */
/* -------------------------------------------------------------------------- */

/** Payload fields tried, in order, for a human summary line. */
const SUMMARY_FIELDS: readonly string[] = Object.freeze([
  'text',
  'summary',
  'title',
  'message',
  'reason',
  'name',
  'goal',
  'command',
  'action',
  'detail',
]);

/** Unwrap `{ type, data }`-style envelopes to the inner data object. */
function readSummarySource(payload: unknown): Record<string, unknown> {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return {};
  const record = payload as Record<string, unknown>;
  const data = record['data'];
  if (data !== null && typeof data === 'object' && !Array.isArray(data)) {
    return data as Record<string, unknown>;
  }
  return record;
}

/** Cap a summary at 200 characters on a single line. */
function clampSummary(text: string): string {
  const oneLine = text.replace(/[\r\n\t]+/g, ' ');
  return oneLine.length > 200 ? `${oneLine.slice(0, 199)}…` : oneLine;
}

/** Extract a one-line summary from a bus payload without throwing. */
export function extractSummary(envelopeType: string, payload: unknown): string {
  const source = readSummarySource(payload);
  for (const field of SUMMARY_FIELDS) {
    const value = source[field];
    if (typeof value === 'string' && value.trim().length > 0) return clampSummary(value.trim());
  }
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === 'string' && value.trim().length > 0) {
      return clampSummary(`${key}: ${value.trim()}`);
    }
  }
  const keys = Object.keys(source).slice(0, 4);
  return keys.length > 0 ? clampSummary(`${envelopeType} (${keys.join(', ')})`) : envelopeType;
}

/** JSON-safety clamp for payloads; null on cycles or unsupported values. */
function jsonSafe(value: unknown): JsonValue {
  if (value === undefined) return null;
  try {
    const round: unknown = JSON.parse(JSON.stringify(value));
    return round as JsonValue;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Cursor codec                                                               */
/* -------------------------------------------------------------------------- */

const CURSOR_PREFIX = 'v1.tl.';

/** Encode a cursor positioned strictly below `seq`. */
export function encodeTimelineCursor(seq: number): string {
  return `${CURSOR_PREFIX}${Math.max(0, Math.floor(seq)).toString(36)}`;
}

/** Decode an opaque cursor; malformed or foreign tokens fail honestly. */
export function decodeTimelineCursor(cursor: string): { readonly ok: true; readonly seq: number } | { readonly ok: false; readonly code: string; readonly message: string } {
  if (cursor.length === 0) {
    return { ok: false, code: 'validation', message: 'cursor is empty' };
  }
  if (cursor.length > 128) {
    return { ok: false, code: 'validation', message: 'cursor is oversized' };
  }
  if (!cursor.startsWith(CURSOR_PREFIX)) {
    return { ok: false, code: 'validation', message: 'cursor is not a timeline cursor' };
  }
  const seq = Number.parseInt(cursor.slice(CURSOR_PREFIX.length), 36);
  if (!Number.isFinite(seq) || seq < 0) {
    return { ok: false, code: 'validation', message: 'cursor sequence is not valid' };
  }
  return { ok: true, seq };
}

/* -------------------------------------------------------------------------- */
/* Ingest                                                                     */
/* -------------------------------------------------------------------------- */

/** Envelope shape accepted by the ingest side. */
export type TimelineEnvelope = Readonly<Record<string, unknown>>;

/** Ingest floor: trace rows are never persisted. */
const INGEST_FLOOR_RANK = 1;

function asLevel(value: unknown): TimelineLevel {
  const text = typeof value === 'string' ? value : 'info';
  const allowed: readonly string[] = ['trace', 'debug', 'info', 'notice', 'warning', 'critical'];
  return allowed.includes(text) ? (text as TimelineLevel) : 'info';
}

/** Pure ingest pump over injected state. */
export class TimelineIngest {
  private readonly state: AtlasState;

  constructor(state: AtlasState) {
    this.state = state;
  }

  /**
   * Persist one bus envelope as a timeline row. Malformed envelopes (missing
   * id or sequence) are skipped rather than given invented identities, and
   * trace-level noise stays out.
   */
  ingestEnvelope(event: TimelineEnvelope, fallbackTs: Millis): boolean {
    const id = typeof event['id'] === 'string' ? event['id'] : null;
    const seq = typeof event['seq'] === 'number' && Number.isFinite(event['seq']) ? event['seq'] : null;
    if (id === null || seq === null) return false;
    const level = asLevel(event['level']);
    if ((TIMELINE_LEVEL_RANKS[level] ?? 2) < INGEST_FLOOR_RANK) return false;
    const type = typeof event['type'] === 'string' ? event['type'] : 'unknown';
    const entry: TimelineEntry = {
      id,
      seq,
      ts: typeof event['ts'] === 'number' && Number.isFinite(event['ts']) ? event['ts'] : fallbackTs,
      type,
      level,
      missionId: typeof event['missionId'] === 'string' ? event['missionId'] : null,
      agentId: typeof event['agentId'] === 'string' ? event['agentId'] : null,
      toolCallId: typeof event['toolCallId'] === 'string' ? event['toolCallId'] : null,
      summary: extractSummary(type, event['payload']),
      payload: jsonSafe(event['payload']),
    };
    return this.state.insertTimelineEntry(entry);
  }

  /** Replay the newest window from an injected history seam once. */
  backfill(history: BusHistoryFacade, limit: number): number {
    if (limit <= 0) return 0;
    const headSeq = this.state.listTimeline().reduce((max, entry) => Math.max(max, entry.seq), 0);
    let inserted = 0;
    for (const envelope of history.since(headSeq, limit)) {
      if (this.ingestEnvelope(envelope, envelope.ts)) inserted += 1;
    }
    return inserted;
  }
}

/* -------------------------------------------------------------------------- */
/* Query                                                                      */
/* -------------------------------------------------------------------------- */

/** Aggregates over the persisted timeline, consumed by the dashboard. */
export interface TimelineStats {
  readonly persistedEntries: number;
  readonly lastEventAt: Millis | null;
  readonly headSeq: number;
  readonly activity: readonly ActivityBucket[];
  readonly byTypeTop: readonly { readonly type: string; readonly count: number }[];
}

/** Read side of the timeline with validation and pagination. */
export class TimelineQuery {
  private readonly state: AtlasState;
  private readonly config: AtlasConfig;
  private readonly now: () => Millis;

  constructor(state: AtlasState, config: AtlasConfig, now: () => Millis) {
    this.state = state;
    this.config = config;
    this.now = now;
  }

  /** Run one page query; an invalid cursor throws an honest validation error. */
  page(options: TimelineQueryOptions = {}): TimelinePage {
    const limit =
      options.limit !== undefined
        ? Math.min(Math.max(Math.floor(options.limit), 1), this.config.maxTimelinePageLimit)
        : this.config.timelinePageLimit;

    let afterSeq = Number.POSITIVE_INFINITY;
    if (options.cursor !== undefined && options.cursor.length > 0) {
      const decoded = decodeTimelineCursor(options.cursor);
      if (!decoded.ok) throw new Error(`cursor: ${decoded.message}`);
      afterSeq = decoded.seq;
    }

    const filter = options.filter;
    const minRank = filter?.minLevel === undefined ? 0 : TIMELINE_LEVEL_RANKS[filter.minLevel];
    const search = filter?.search?.trim().toLowerCase() ?? '';
    const entries = this.state.listTimeline();
    const headSeq = entries.reduce((max, entry) => Math.max(max, entry.seq), 0);

    const matched = entries.filter((entry) => {
      if (entry.seq >= afterSeq) return false;
      if (filter?.typePrefixes !== undefined && filter.typePrefixes.length > 0) {
        if (!filter.typePrefixes.some((prefix) => entry.type.startsWith(prefix))) return false;
      }
      if (filter?.missionId !== undefined && entry.missionId !== filter.missionId) return false;
      if (filter?.agentId !== undefined && entry.agentId !== filter.agentId) return false;
      if (minRank !== undefined && (TIMELINE_LEVEL_RANKS[entry.level] ?? 0) < minRank) return false;
      if (search.length > 0 && !entry.summary.toLowerCase().includes(search)) return false;
      return true;
    });

    const newestFirst = [...matched].reverse();
    const items = newestFirst.slice(0, limit);
    const last = items[items.length - 1];
    const hasMore = newestFirst.length > limit && last !== undefined;
    return {
      items,
      nextCursor: hasMore && last !== undefined ? encodeTimelineCursor(last.seq) : null,
      hasMore,
      headSeq,
    };
  }

  /** Dashboard aggregates over the persisted rows. */
  stats(activityDays: number): TimelineStats {
    const nowMs = this.now();
    const entries = this.state.listTimeline();
    const dayMs = 24 * 60 * 60 * 1000;
    const fromTs = nowMs - activityDays * dayMs;
    const buckets = new Map<number, number>();
    const typeCounts = new Map<string, number>();
    for (const entry of entries) {
      if (entry.ts >= fromTs && entry.ts <= nowMs) {
        const dayStart = Math.floor(entry.ts / dayMs) * dayMs;
        buckets.set(dayStart, (buckets.get(dayStart) ?? 0) + 1);
        typeCounts.set(entry.type, (typeCounts.get(entry.type) ?? 0) + 1);
      }
    }
    const activity: readonly ActivityBucket[] = [...buckets.entries()]
      .map(([dayStart, events]) => ({ dayStart, events }))
      .sort((a, b) => a.dayStart - b.dayStart);
    const byTypeTop = [...typeCounts.entries()]
      .map(([type, count]) => ({ type, count }))
      .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type))
      .slice(0, 6);
    return {
      persistedEntries: entries.length,
      lastEventAt: entries.length > 0 ? (entries[entries.length - 1]?.ts ?? null) : null,
      headSeq: entries.reduce((max, entry) => Math.max(max, entry.seq), 0),
      activity,
      byTypeTop,
    };
  }

  /** Apply age and size retention; returns rows removed. */
  sweep(retentionMs: number, maxRows: number): number {
    const cutoff = this.now() - retentionMs;
    return this.state.pruneTimelineOlderThan(cutoff) + this.state.trimTimelineTo(maxRows);
  }
}
