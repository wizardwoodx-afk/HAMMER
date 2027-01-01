/**
 * SelfImpulse Enterprise Agent Platform — Connector: confluent
 * src/connectors/confluent/views.ts
 *
 * Read-model analytics views over Confluent entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group Topic rows by 'topicId' and count + sum numeric fields. */
export function topicGroupBy(rows: readonly Partial<import('./types.js').Topic>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['topicId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['partitions'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Topic rows by partitions (descending). */
export function topTopicByPartitions(rows: readonly Partial<import('./types.js').Topic>[], k: number): readonly Partial<import('./types.js').Topic>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['partitions'] ?? 0) - Number((a as unknown as Record<string, unknown>)['partitions'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Topic rows where partitions >= threshold. */
export function topicAboveThreshold(rows: readonly Partial<import('./types.js').Topic>[], threshold: number): readonly Partial<import('./types.js').Topic>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['partitions'] ?? 0) >= threshold);
}

/** Summarize partitions across all Topic rows: total, average, min, max. */
export function topicSummary(rows: readonly Partial<import('./types.js').Topic>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['partitions'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group ConsumerGroup rows by 'groupId' and count + sum numeric fields. */
export function consumerGroupGroupBy(rows: readonly Partial<import('./types.js').ConsumerGroup>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['groupId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['lagTotal'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K ConsumerGroup rows by lagTotal (descending). */
export function topConsumerGroupByLagTotal(rows: readonly Partial<import('./types.js').ConsumerGroup>[], k: number): readonly Partial<import('./types.js').ConsumerGroup>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['lagTotal'] ?? 0) - Number((a as unknown as Record<string, unknown>)['lagTotal'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: ConsumerGroup rows where lagTotal >= threshold. */
export function consumerGroupAboveThreshold(rows: readonly Partial<import('./types.js').ConsumerGroup>[], threshold: number): readonly Partial<import('./types.js').ConsumerGroup>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['lagTotal'] ?? 0) >= threshold);
}

/** Summarize lagTotal across all ConsumerGroup rows: total, average, min, max. */
export function consumerGroupSummary(rows: readonly Partial<import('./types.js').ConsumerGroup>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['lagTotal'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

