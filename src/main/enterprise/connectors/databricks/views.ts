/**
 * SelfImpulse Enterprise Agent Platform — Connector: databricks
 * src/connectors/databricks/views.ts
 *
 * Read-model analytics views over Databricks entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group Job rows by 'lastRunState' and count + sum numeric fields. */
export function jobGroupBy(rows: readonly Partial<import('./types.js').Job>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['lastRunState'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['avgDurationMs'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Job rows by avgDurationMs (descending). */
export function topJobByAvgDurationMs(rows: readonly Partial<import('./types.js').Job>[], k: number): readonly Partial<import('./types.js').Job>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['avgDurationMs'] ?? 0) - Number((a as unknown as Record<string, unknown>)['avgDurationMs'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Job rows where avgDurationMs >= threshold. */
export function jobAboveThreshold(rows: readonly Partial<import('./types.js').Job>[], threshold: number): readonly Partial<import('./types.js').Job>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['avgDurationMs'] ?? 0) >= threshold);
}

/** Summarize avgDurationMs across all Job rows: total, average, min, max. */
export function jobSummary(rows: readonly Partial<import('./types.js').Job>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['avgDurationMs'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group UnityCatalogGrant rows by 'grantId' and count + sum numeric fields. */
export function unityCatalogGrantGroupBy(rows: readonly Partial<import('./types.js').UnityCatalogGrant>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['grantId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for UnityCatalogGrant rows. */
export function unityCatalogGrantCount(rows: readonly Partial<import('./types.js').UnityCatalogGrant>[]): { count: number } {
  return { count: rows.length };
}

