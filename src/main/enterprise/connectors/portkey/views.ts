/**
 * SelfImpulse Enterprise Agent Platform — Connector: portkey
 * src/connectors/portkey/views.ts
 *
 * Read-model analytics views over Portkey entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group PortkeyRoute rows by 'cacheMode' and count + sum numeric fields. */
export function portkeyRouteGroupBy(rows: readonly Partial<import('./types.js').PortkeyRoute>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['cacheMode'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for PortkeyRoute rows. */
export function portkeyRouteCount(rows: readonly Partial<import('./types.js').PortkeyRoute>[]): { count: number } {
  return { count: rows.length };
}

/** Group CacheEntry rows by 'cacheId' and count + sum numeric fields. */
export function cacheEntryGroupBy(rows: readonly Partial<import('./types.js').CacheEntry>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['cacheId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['savedUsd'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K CacheEntry rows by savedUsd (descending). */
export function topCacheEntryBySavedUsd(rows: readonly Partial<import('./types.js').CacheEntry>[], k: number): readonly Partial<import('./types.js').CacheEntry>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['savedUsd'] ?? 0) - Number((a as unknown as Record<string, unknown>)['savedUsd'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: CacheEntry rows where savedUsd >= threshold. */
export function cacheEntryAboveThreshold(rows: readonly Partial<import('./types.js').CacheEntry>[], threshold: number): readonly Partial<import('./types.js').CacheEntry>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['savedUsd'] ?? 0) >= threshold);
}

/** Summarize savedUsd across all CacheEntry rows: total, average, min, max. */
export function cacheEntrySummary(rows: readonly Partial<import('./types.js').CacheEntry>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['savedUsd'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

