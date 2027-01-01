/**
 * SelfImpulse Enterprise Agent Platform — Connector: msFabric
 * src/connectors/msFabric/views.ts
 *
 * Read-model analytics views over MsFabric entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group Workspace rows by 'workspaceId' and count + sum numeric fields. */
export function workspaceGroupBy(rows: readonly Partial<import('./types.js').Workspace>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['workspaceId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['itemQuota'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Workspace rows by itemQuota (descending). */
export function topWorkspaceByItemQuota(rows: readonly Partial<import('./types.js').Workspace>[], k: number): readonly Partial<import('./types.js').Workspace>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['itemQuota'] ?? 0) - Number((a as unknown as Record<string, unknown>)['itemQuota'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Workspace rows where itemQuota >= threshold. */
export function workspaceAboveThreshold(rows: readonly Partial<import('./types.js').Workspace>[], threshold: number): readonly Partial<import('./types.js').Workspace>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['itemQuota'] ?? 0) >= threshold);
}

/** Summarize itemQuota across all Workspace rows: total, average, min, max. */
export function workspaceSummary(rows: readonly Partial<import('./types.js').Workspace>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['itemQuota'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group DataItem rows by 'type' and count + sum numeric fields. */
export function dataItemGroupBy(rows: readonly Partial<import('./types.js').DataItem>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['type'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for DataItem rows. */
export function dataItemCount(rows: readonly Partial<import('./types.js').DataItem>[]): { count: number } {
  return { count: rows.length };
}

