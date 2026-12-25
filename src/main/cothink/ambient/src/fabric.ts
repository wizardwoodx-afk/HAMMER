/** The ingest pipeline: permission gate, extraction, dedup, and one-tap day delete. */

import { dayKeyOf, stableHash, type EpochMs } from './types.js';
import type {
  AmbientDiagnostics,
  AmbientSignal,
  DayBundle,
  IngestEvent,
  SurfaceItem,
  SurfacePermission,
} from './types.js';

export interface AmbientFabricOptions {
  permissions?: readonly SurfacePermission[];
  extractors?: Readonly<Record<string, (item: SurfaceItem) => readonly AmbientSignal[]>>;
}

/** Events retained per process; older events fall out as new ones arrive. */
const EVENT_LIMIT = 500;

/** One fabric per process. It records items; it never pulls them in. */
export class AmbientFabric {
  private readonly events: IngestEvent[] = [];
  private readonly permissions: Readonly<Record<string, SurfacePermission>>;
  private readonly extractors: Readonly<Record<string, (item: SurfaceItem) => readonly AmbientSignal[]>>;
  private readonly seen = new Set<string>();

  constructor(options: AmbientFabricOptions = {}) {
    const map: Record<string, SurfacePermission> = {};
    for (const p of options.permissions ?? []) map[p.surface] = p;
    this.permissions = map;
    this.extractors = options.extractors ?? {};
  }

  /** Whether an item may be ingested under the current permissions. */
  allows(item: SurfaceItem): boolean {
    const permission = this.permissions[item.surface];
    if (!permission || !permission.granted) return false;
    return dayKeyOf(item.at) >= permission.sinceDay;
  }

  /** Ingest one item: gate, extract, dedup, record. */
  ingest(item: SurfaceItem): IngestEvent | null {
    if (!this.allows(item)) return null;

    const signals: AmbientSignal[] = [];
    for (const [key, extract] of Object.entries(this.extractors)) {
      if (!key.startsWith(item.surface) && key !== 'generic') continue;
      signals.push(...extract(item));
    }

    const deduped: string[] = [];
    const kept: AmbientSignal[] = [];
    for (const signal of signals) {
      const fingerprint = `sig_${stableHash(signal.kind + '|' + signal.statement)}`;
      if (this.seen.has(fingerprint)) {
        deduped.push(signal.statement);
        continue;
      }
      this.seen.add(fingerprint);
      kept.push(signal);
    }

    const event: IngestEvent = {
      id: `ing_${stableHash(item.surface + '|' + item.id + '|' + item.at)}`,
      at: item.at,
      surface: item.surface,
      itemId: item.id,
      dayKey: dayKeyOf(item.at),
      signals: kept,
      reducedTo: deduped,
    };
    this.events.push(event);
    if (this.events.length > EVENT_LIMIT) this.events.shift();
    return event;
  }

  /** The bundle for one day. */
  bundleFor(dayKey: string): DayBundle {
    const events = this.events.filter((e) => e.dayKey === dayKey);
    return {
      dayKey,
      events,
      signalCount: events.reduce((sum, e) => sum + e.signals.length, 0),
      deduped: events.reduce((sum, e) => sum + e.reducedTo.length, 0),
    };
  }

  /** Delete a day in one call. Extracted signals have already left the fabric. */
  deleteDay(dayKey: string): readonly IngestEvent[] {
    const doomed = this.events.filter((e) => e.dayKey === dayKey);
    for (const event of doomed) {
      this.events.splice(this.events.indexOf(event), 1);
    }
    return doomed;
  }

  /** Counts over the events still held. */
  diagnostics(): AmbientDiagnostics {
    const perSurface: Record<string, number> = {};
    let signals = 0;
    let deduped = 0;
    for (const event of this.events) {
      perSurface[event.surface] = (perSurface[event.surface] ?? 0) + 1;
      signals += event.signals.length;
      deduped += event.reducedTo.length;
    }
    return {
      events: this.events.length,
      signals,
      deduped,
      days: new Set(this.events.map((e) => e.dayKey)).size,
      perSurface,
    };
  }
}
