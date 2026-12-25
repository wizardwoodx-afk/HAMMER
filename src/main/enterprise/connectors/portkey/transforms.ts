/**
 * SelfImpulse Enterprise Agent Platform — Connector: portkey
 * src/connectors/portkey/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for PortkeyRoute (wire format before transform). */
export interface RawPortkeyRouteRow {
  [field: string]: unknown;
}

/** Normalized diff between two PortkeyRoute states. */
export interface PortkeyRouteDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw portkey wire row into a typed PortkeyRoute. */
export function transformPortkeyRoute(raw: RawPortkeyRouteRow): Partial<import('./types.js').PortkeyRoute> {
  const out: Record<string, unknown> = {};
  const assign = (target: string, source: string, kind: 'string' | 'number' | 'boolean' = 'string') => {
    const value = raw[source] !== undefined ? raw[source] : raw[target];
    if (value === undefined || value === null) return;
    if (kind === 'number') {
      const num = Number(value);
      if (!Number.isNaN(num)) out[target] = num;
    } else if (kind === 'boolean') {
      out[target] = value === true || value === 'true' || value === 1;
    } else {
      out[target] = String(value);
    }
  };
  assign('routeId', 'rout_ed', 'string');
  assign('upstream', 'upstream', 'string');
  assign('fallbacks', 'fallbacks', 'string');
  assign('cacheMode', 'cach_eode', 'string');
  assign('guardrails', 'guardrails', 'string');
  return out as Partial<import('./types.js').PortkeyRoute>;
}

/** Dedup key for PortkeyRoute: stable identity across vendor pagination quirks. */
export function dedupKeyForPortkeyRoute(row: Partial<import('./types.js').PortkeyRoute>): string {
  return [row.routeId].map((part) => String(part ?? '')).join('|');
}

/** Diff two PortkeyRoute states field by field. */
export function diffPortkeyRoute(entityId: string, before: Partial<import('./types.js').PortkeyRoute>, after: Partial<import('./types.js').PortkeyRoute>): PortkeyRouteDiff {
  const changed: string[] = [];
  const beforeRecord = before as unknown as Record<string, unknown>;
  const afterRecord = after as unknown as Record<string, unknown>;
  const fields = new Set([...Object.keys(beforeRecord), ...Object.keys(afterRecord)]);
  for (const field of fields) {
    if (JSON.stringify(beforeRecord[field]) !== JSON.stringify(afterRecord[field])) {
      changed.push(field);
    }
  }
  return { entityId, changedFields: changed, before: { ...beforeRecord }, after: { ...afterRecord } };
}

/** Batch transform with per-row masking hook application points. */
export function transformPortkeyRouteBatch(rows: readonly RawPortkeyRouteRow[]): Array<Partial<import('./types.js').PortkeyRoute>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').PortkeyRoute>> = [];
  for (const raw of rows) {
    const transformed = transformPortkeyRoute(raw);
    const key = dedupKeyForPortkeyRoute(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for CacheEntry (wire format before transform). */
export interface RawCacheEntryRow {
  [field: string]: unknown;
}

/** Normalized diff between two CacheEntry states. */
export interface CacheEntryDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw portkey wire row into a typed CacheEntry. */
export function transformCacheEntry(raw: RawCacheEntryRow): Partial<import('./types.js').CacheEntry> {
  const out: Record<string, unknown> = {};
  const assign = (target: string, source: string, kind: 'string' | 'number' | 'boolean' = 'string') => {
    const value = raw[source] !== undefined ? raw[source] : raw[target];
    if (value === undefined || value === null) return;
    if (kind === 'number') {
      const num = Number(value);
      if (!Number.isNaN(num)) out[target] = num;
    } else if (kind === 'boolean') {
      out[target] = value === true || value === 'true' || value === 1;
    } else {
      out[target] = String(value);
    }
  };
  assign('cacheId', 'cach_ed', 'string');
  assign('semanticKey', 'semanti_cey', 'string');
  assign('hits', 'hits', 'number');
  assign('savedUsd', 'save_dsd', 'number');
  assign('containsPii', 'contain_sii', 'boolean');
  return out as Partial<import('./types.js').CacheEntry>;
}

/** Dedup key for CacheEntry: stable identity across vendor pagination quirks. */
export function dedupKeyForCacheEntry(row: Partial<import('./types.js').CacheEntry>): string {
  return [row.cacheId].map((part) => String(part ?? '')).join('|');
}

/** Diff two CacheEntry states field by field. */
export function diffCacheEntry(entityId: string, before: Partial<import('./types.js').CacheEntry>, after: Partial<import('./types.js').CacheEntry>): CacheEntryDiff {
  const changed: string[] = [];
  const beforeRecord = before as unknown as Record<string, unknown>;
  const afterRecord = after as unknown as Record<string, unknown>;
  const fields = new Set([...Object.keys(beforeRecord), ...Object.keys(afterRecord)]);
  for (const field of fields) {
    if (JSON.stringify(beforeRecord[field]) !== JSON.stringify(afterRecord[field])) {
      changed.push(field);
    }
  }
  return { entityId, changedFields: changed, before: { ...beforeRecord }, after: { ...afterRecord } };
}

/** Batch transform with per-row masking hook application points. */
export function transformCacheEntryBatch(rows: readonly RawCacheEntryRow[]): Array<Partial<import('./types.js').CacheEntry>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').CacheEntry>> = [];
  for (const raw of rows) {
    const transformed = transformCacheEntry(raw);
    const key = dedupKeyForCacheEntry(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

