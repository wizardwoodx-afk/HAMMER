/**
 * SelfImpulse Enterprise Agent Platform — Connector: snowflake
 * src/connectors/snowflake/views.ts
 *
 * Read-model analytics views over Snowflake entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group SnowflakeTable rows by 'tableId' and count + sum numeric fields. */
export function snowflakeTableGroupBy(rows: readonly Partial<import('./types.js').SnowflakeTable>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['tableId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['rowCount'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K SnowflakeTable rows by rowCount (descending). */
export function topSnowflakeTableByRowCount(rows: readonly Partial<import('./types.js').SnowflakeTable>[], k: number): readonly Partial<import('./types.js').SnowflakeTable>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['rowCount'] ?? 0) - Number((a as unknown as Record<string, unknown>)['rowCount'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: SnowflakeTable rows where rowCount >= threshold. */
export function snowflakeTableAboveThreshold(rows: readonly Partial<import('./types.js').SnowflakeTable>[], threshold: number): readonly Partial<import('./types.js').SnowflakeTable>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['rowCount'] ?? 0) >= threshold);
}

/** Summarize rowCount across all SnowflakeTable rows: total, average, min, max. */
export function snowflakeTableSummary(rows: readonly Partial<import('./types.js').SnowflakeTable>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['rowCount'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group Query rows by 'queryId' and count + sum numeric fields. */
export function queryGroupBy(rows: readonly Partial<import('./types.js').Query>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['queryId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['elapsedMs'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Query rows by elapsedMs (descending). */
export function topQueryByElapsedMs(rows: readonly Partial<import('./types.js').Query>[], k: number): readonly Partial<import('./types.js').Query>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['elapsedMs'] ?? 0) - Number((a as unknown as Record<string, unknown>)['elapsedMs'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Query rows where elapsedMs >= threshold. */
export function queryAboveThreshold(rows: readonly Partial<import('./types.js').Query>[], threshold: number): readonly Partial<import('./types.js').Query>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['elapsedMs'] ?? 0) >= threshold);
}

/** Summarize elapsedMs across all Query rows: total, average, min, max. */
export function querySummary(rows: readonly Partial<import('./types.js').Query>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['elapsedMs'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

