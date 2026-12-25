/**
 * SelfImpulse Enterprise Agent Platform — Connector: truefoundry
 * src/connectors/truefoundry/views.ts
 *
 * Read-model analytics views over Truefoundry entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group AgentService rows by 'authnMode' and count + sum numeric fields. */
export function agentServiceGroupBy(rows: readonly Partial<import('./types.js').AgentService>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['authnMode'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for AgentService rows. */
export function agentServiceCount(rows: readonly Partial<import('./types.js').AgentService>[]): { count: number } {
  return { count: rows.length };
}

/** Group RouteMetric rows by 'metricId' and count + sum numeric fields. */
export function routeMetricGroupBy(rows: readonly Partial<import('./types.js').RouteMetric>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['metricId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['errorRate'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K RouteMetric rows by errorRate (descending). */
export function topRouteMetricByErrorRate(rows: readonly Partial<import('./types.js').RouteMetric>[], k: number): readonly Partial<import('./types.js').RouteMetric>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['errorRate'] ?? 0) - Number((a as unknown as Record<string, unknown>)['errorRate'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: RouteMetric rows where errorRate >= threshold. */
export function routeMetricAboveThreshold(rows: readonly Partial<import('./types.js').RouteMetric>[], threshold: number): readonly Partial<import('./types.js').RouteMetric>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['errorRate'] ?? 0) >= threshold);
}

/** Summarize errorRate across all RouteMetric rows: total, average, min, max. */
export function routeMetricSummary(rows: readonly Partial<import('./types.js').RouteMetric>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['errorRate'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

