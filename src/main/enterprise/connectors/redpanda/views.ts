/**
 * SelfImpulse Enterprise Agent Platform — Connector: redpanda
 * src/connectors/redpanda/views.ts
 *
 * Read-model analytics views over Redpanda entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group RedpandaTopic rows by 'topicId' and count + sum numeric fields. */
export function redpandaTopicGroupBy(rows: readonly Partial<import('./types.js').RedpandaTopic>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['topicId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['bytesInPerSec'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K RedpandaTopic rows by bytesInPerSec (descending). */
export function topRedpandaTopicByBytesInPerSec(rows: readonly Partial<import('./types.js').RedpandaTopic>[], k: number): readonly Partial<import('./types.js').RedpandaTopic>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['bytesInPerSec'] ?? 0) - Number((a as unknown as Record<string, unknown>)['bytesInPerSec'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: RedpandaTopic rows where bytesInPerSec >= threshold. */
export function redpandaTopicAboveThreshold(rows: readonly Partial<import('./types.js').RedpandaTopic>[], threshold: number): readonly Partial<import('./types.js').RedpandaTopic>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['bytesInPerSec'] ?? 0) >= threshold);
}

/** Summarize bytesInPerSec across all RedpandaTopic rows: total, average, min, max. */
export function redpandaTopicSummary(rows: readonly Partial<import('./types.js').RedpandaTopic>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['bytesInPerSec'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group Broker rows by 'brokerId' and count + sum numeric fields. */
export function brokerGroupBy(rows: readonly Partial<import('./types.js').Broker>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['brokerId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['diskUsedPct'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Broker rows by diskUsedPct (descending). */
export function topBrokerByDiskUsedPct(rows: readonly Partial<import('./types.js').Broker>[], k: number): readonly Partial<import('./types.js').Broker>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['diskUsedPct'] ?? 0) - Number((a as unknown as Record<string, unknown>)['diskUsedPct'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Broker rows where diskUsedPct >= threshold. */
export function brokerAboveThreshold(rows: readonly Partial<import('./types.js').Broker>[], threshold: number): readonly Partial<import('./types.js').Broker>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['diskUsedPct'] ?? 0) >= threshold);
}

/** Summarize diskUsedPct across all Broker rows: total, average, min, max. */
export function brokerSummary(rows: readonly Partial<import('./types.js').Broker>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['diskUsedPct'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

