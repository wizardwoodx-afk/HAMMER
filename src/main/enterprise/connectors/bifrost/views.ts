/**
 * SelfImpulse Enterprise Agent Platform — Connector: bifrost
 * src/connectors/bifrost/views.ts
 *
 * Read-model analytics views over Bifrost entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group BifrostRoute rows by 'routeId' and count + sum numeric fields. */
export function bifrostRouteGroupBy(rows: readonly Partial<import('./types.js').BifrostRoute>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['routeId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['rateLimit'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K BifrostRoute rows by rateLimit (descending). */
export function topBifrostRouteByRateLimit(rows: readonly Partial<import('./types.js').BifrostRoute>[], k: number): readonly Partial<import('./types.js').BifrostRoute>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['rateLimit'] ?? 0) - Number((a as unknown as Record<string, unknown>)['rateLimit'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: BifrostRoute rows where rateLimit >= threshold. */
export function bifrostRouteAboveThreshold(rows: readonly Partial<import('./types.js').BifrostRoute>[], threshold: number): readonly Partial<import('./types.js').BifrostRoute>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['rateLimit'] ?? 0) >= threshold);
}

/** Summarize rateLimit across all BifrostRoute rows: total, average, min, max. */
export function bifrostRouteSummary(rows: readonly Partial<import('./types.js').BifrostRoute>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['rateLimit'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group GatewayConfig rows by 'configId' and count + sum numeric fields. */
export function gatewayConfigGroupBy(rows: readonly Partial<import('./types.js').GatewayConfig>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['configId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['maxConcurrent'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K GatewayConfig rows by maxConcurrent (descending). */
export function topGatewayConfigByMaxConcurrent(rows: readonly Partial<import('./types.js').GatewayConfig>[], k: number): readonly Partial<import('./types.js').GatewayConfig>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['maxConcurrent'] ?? 0) - Number((a as unknown as Record<string, unknown>)['maxConcurrent'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: GatewayConfig rows where maxConcurrent >= threshold. */
export function gatewayConfigAboveThreshold(rows: readonly Partial<import('./types.js').GatewayConfig>[], threshold: number): readonly Partial<import('./types.js').GatewayConfig>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['maxConcurrent'] ?? 0) >= threshold);
}

/** Summarize maxConcurrent across all GatewayConfig rows: total, average, min, max. */
export function gatewayConfigSummary(rows: readonly Partial<import('./types.js').GatewayConfig>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['maxConcurrent'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

