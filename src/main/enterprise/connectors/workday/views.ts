/**
 * SelfImpulse Enterprise Agent Platform — Connector: workday
 * src/connectors/workday/views.ts
 *
 * Read-model analytics views over Workday entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group Worker rows by 'workerType' and count + sum numeric fields. */
export function workerGroupBy(rows: readonly Partial<import('./types.js').Worker>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['workerType'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for Worker rows. */
export function workerCount(rows: readonly Partial<import('./types.js').Worker>[]): { count: number } {
  return { count: rows.length };
}

/** Group Position rows by 'status' and count + sum numeric fields. */
export function positionGroupBy(rows: readonly Partial<import('./types.js').Position>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['status'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['daysOpen'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Position rows by daysOpen (descending). */
export function topPositionByDaysOpen(rows: readonly Partial<import('./types.js').Position>[], k: number): readonly Partial<import('./types.js').Position>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['daysOpen'] ?? 0) - Number((a as unknown as Record<string, unknown>)['daysOpen'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Position rows where daysOpen >= threshold. */
export function positionAboveThreshold(rows: readonly Partial<import('./types.js').Position>[], threshold: number): readonly Partial<import('./types.js').Position>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['daysOpen'] ?? 0) >= threshold);
}

/** Summarize daysOpen across all Position rows: total, average, min, max. */
export function positionSummary(rows: readonly Partial<import('./types.js').Position>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['daysOpen'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

