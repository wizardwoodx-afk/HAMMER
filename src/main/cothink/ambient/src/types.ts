/** Types for ambient capture: surfaces, permissions, items, signals, and day bundles. */

/** Milliseconds since the UNIX epoch. */
export type EpochMs = number;

export type SurfaceId = string;
export type IngestId = string;

/** Work surfaces a host may hand items from. */
export const WorkSurfaceKind = {
  Email: 'email',
  Calendar: 'calendar',
  Messaging: 'messaging',
  Tickets: 'tickets',
  Documents: 'documents',
  Meetings: 'meetings',
  Commits: 'commits',
  Feeds: 'feeds',
  Drive: 'drive',
  Notes: 'notes',
} as const;

export type WorkSurfaceKindValue = (typeof WorkSurfaceKind)[keyof typeof WorkSurfaceKind];

/** One item the host has already fetched and passes in; nothing is fetched here. */
export interface SurfaceItem {
  readonly id: string;
  readonly surface: WorkSurfaceKindValue;
  readonly at: EpochMs;
  readonly title: string;
  readonly body: string;
  readonly participants: readonly string[];
}

/** Permission for one surface: whether it is on, and how far back it may read. */
export interface SurfacePermission {
  readonly surface: WorkSurfaceKindValue;
  readonly granted: boolean;
  readonly sinceDay: string;
  readonly note: string;
}

/** One recorded ingest: the item reduced to signals. */
export interface IngestEvent {
  readonly id: IngestId;
  readonly at: EpochMs;
  readonly surface: WorkSurfaceKindValue;
  readonly itemId: string;
  readonly dayKey: string;
  readonly signals: readonly AmbientSignal[];
  readonly reducedTo: readonly string[];
}

/** A signal pulled out of an item and handed on. */
export interface AmbientSignal {
  readonly kind: string;
  readonly statement: string;
  readonly confidence: number;
  readonly sourceSurface: WorkSurfaceKindValue;
}

/** What one day of capture produced. */
export interface DayBundle {
  readonly dayKey: string;
  readonly events: readonly IngestEvent[];
  readonly signalCount: number;
  readonly deduped: number;
}

/** Counts over everything currently held. */
export interface AmbientDiagnostics {
  readonly events: number;
  readonly signals: number;
  readonly deduped: number;
  readonly days: number;
  readonly perSurface: Readonly<Record<string, number>>;
}

/** Stable string hash for event ids and near-duplicate fingerprints. */
export function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Local calendar day key (YYYY-MM-DD) for a timestamp. */
export function dayKeyOf(at: EpochMs): string {
  const d = new Date(at);
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}
