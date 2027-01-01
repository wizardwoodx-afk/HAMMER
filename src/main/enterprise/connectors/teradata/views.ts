/**
 * SelfImpulse Enterprise Agent Platform — Connector: teradata
 * src/connectors/teradata/views.ts
 *
 * Read-model analytics views over Teradata entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group TeradataTable rows by 'dataClass' and count + sum numeric fields. */
export function teradataTableGroupBy(rows: readonly Partial<import('./types.js').TeradataTable>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['dataClass'] ?? 'unknown');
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

/** Top-K TeradataTable rows by rowCount (descending). */
export function topTeradataTableByRowCount(rows: readonly Partial<import('./types.js').TeradataTable>[], k: number): readonly Partial<import('./types.js').TeradataTable>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['rowCount'] ?? 0) - Number((a as unknown as Record<string, unknown>)['rowCount'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: TeradataTable rows where rowCount >= threshold. */
export function teradataTableAboveThreshold(rows: readonly Partial<import('./types.js').TeradataTable>[], threshold: number): readonly Partial<import('./types.js').TeradataTable>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['rowCount'] ?? 0) >= threshold);
}

/** Summarize rowCount across all TeradataTable rows: total, average, min, max. */
export function teradataTableSummary(rows: readonly Partial<import('./types.js').TeradataTable>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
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

/** Group WorkloadRule rows by 'priority' and count + sum numeric fields. */
export function workloadRuleGroupBy(rows: readonly Partial<import('./types.js').WorkloadRule>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['priority'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['queriesDelayed'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K WorkloadRule rows by queriesDelayed (descending). */
export function topWorkloadRuleByQueriesDelayed(rows: readonly Partial<import('./types.js').WorkloadRule>[], k: number): readonly Partial<import('./types.js').WorkloadRule>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['queriesDelayed'] ?? 0) - Number((a as unknown as Record<string, unknown>)['queriesDelayed'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: WorkloadRule rows where queriesDelayed >= threshold. */
export function workloadRuleAboveThreshold(rows: readonly Partial<import('./types.js').WorkloadRule>[], threshold: number): readonly Partial<import('./types.js').WorkloadRule>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['queriesDelayed'] ?? 0) >= threshold);
}

/** Summarize queriesDelayed across all WorkloadRule rows: total, average, min, max. */
export function workloadRuleSummary(rows: readonly Partial<import('./types.js').WorkloadRule>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['queriesDelayed'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

