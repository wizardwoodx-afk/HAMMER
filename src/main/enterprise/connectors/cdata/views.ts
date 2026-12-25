/**
 * SelfImpulse Enterprise Agent Platform — Connector: cdata
 * src/connectors/cdata/views.ts
 *
 * Read-model analytics views over Cdata entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group Connection rows by 'sourceKind' and count + sum numeric fields. */
export function connectionGroupBy(rows: readonly Partial<import('./types.js').Connection>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['sourceKind'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for Connection rows. */
export function connectionCount(rows: readonly Partial<import('./types.js').Connection>[]): { count: number } {
  return { count: rows.length };
}

/** Group VirtualTool rows by 'toolId' and count + sum numeric fields. */
export function virtualToolGroupBy(rows: readonly Partial<import('./types.js').VirtualTool>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['toolId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['rowLimit'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K VirtualTool rows by rowLimit (descending). */
export function topVirtualToolByRowLimit(rows: readonly Partial<import('./types.js').VirtualTool>[], k: number): readonly Partial<import('./types.js').VirtualTool>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['rowLimit'] ?? 0) - Number((a as unknown as Record<string, unknown>)['rowLimit'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: VirtualTool rows where rowLimit >= threshold. */
export function virtualToolAboveThreshold(rows: readonly Partial<import('./types.js').VirtualTool>[], threshold: number): readonly Partial<import('./types.js').VirtualTool>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['rowLimit'] ?? 0) >= threshold);
}

/** Summarize rowLimit across all VirtualTool rows: total, average, min, max. */
export function virtualToolSummary(rows: readonly Partial<import('./types.js').VirtualTool>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['rowLimit'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

