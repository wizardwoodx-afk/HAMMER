/**
 * SelfImpulse Enterprise Agent Platform — Connector: lunarMcpx
 * src/connectors/lunarMcpx/views.ts
 *
 * Read-model analytics views over LunarMcpx entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group TrafficPolicy rows by 'policyId' and count + sum numeric fields. */
export function trafficPolicyGroupBy(rows: readonly Partial<import('./types.js').TrafficPolicy>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['policyId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['quotaPerDay'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K TrafficPolicy rows by quotaPerDay (descending). */
export function topTrafficPolicyByQuotaPerDay(rows: readonly Partial<import('./types.js').TrafficPolicy>[], k: number): readonly Partial<import('./types.js').TrafficPolicy>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['quotaPerDay'] ?? 0) - Number((a as unknown as Record<string, unknown>)['quotaPerDay'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: TrafficPolicy rows where quotaPerDay >= threshold. */
export function trafficPolicyAboveThreshold(rows: readonly Partial<import('./types.js').TrafficPolicy>[], threshold: number): readonly Partial<import('./types.js').TrafficPolicy>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['quotaPerDay'] ?? 0) >= threshold);
}

/** Summarize quotaPerDay across all TrafficPolicy rows: total, average, min, max. */
export function trafficPolicySummary(rows: readonly Partial<import('./types.js').TrafficPolicy>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['quotaPerDay'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group AbuseSignal rows by 'signalId' and count + sum numeric fields. */
export function abuseSignalGroupBy(rows: readonly Partial<import('./types.js').AbuseSignal>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['signalId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['occurrences'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K AbuseSignal rows by occurrences (descending). */
export function topAbuseSignalByOccurrences(rows: readonly Partial<import('./types.js').AbuseSignal>[], k: number): readonly Partial<import('./types.js').AbuseSignal>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['occurrences'] ?? 0) - Number((a as unknown as Record<string, unknown>)['occurrences'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: AbuseSignal rows where occurrences >= threshold. */
export function abuseSignalAboveThreshold(rows: readonly Partial<import('./types.js').AbuseSignal>[], threshold: number): readonly Partial<import('./types.js').AbuseSignal>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['occurrences'] ?? 0) >= threshold);
}

/** Summarize occurrences across all AbuseSignal rows: total, average, min, max. */
export function abuseSignalSummary(rows: readonly Partial<import('./types.js').AbuseSignal>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['occurrences'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

