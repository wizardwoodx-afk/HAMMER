/**
 * SelfImpulse Enterprise Agent Platform — Connector: informatica
 * src/connectors/informatica/views.ts
 *
 * Read-model analytics views over Informatica entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group IntegrationTask rows by 'type' and count + sum numeric fields. */
export function integrationTaskGroupBy(rows: readonly Partial<import('./types.js').IntegrationTask>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['type'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['durationMs'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K IntegrationTask rows by durationMs (descending). */
export function topIntegrationTaskByDurationMs(rows: readonly Partial<import('./types.js').IntegrationTask>[], k: number): readonly Partial<import('./types.js').IntegrationTask>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['durationMs'] ?? 0) - Number((a as unknown as Record<string, unknown>)['durationMs'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: IntegrationTask rows where durationMs >= threshold. */
export function integrationTaskAboveThreshold(rows: readonly Partial<import('./types.js').IntegrationTask>[], threshold: number): readonly Partial<import('./types.js').IntegrationTask>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['durationMs'] ?? 0) >= threshold);
}

/** Summarize durationMs across all IntegrationTask rows: total, average, min, max. */
export function integrationTaskSummary(rows: readonly Partial<import('./types.js').IntegrationTask>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['durationMs'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group DataQualityRule rows by 'ruleType' and count + sum numeric fields. */
export function dataQualityRuleGroupBy(rows: readonly Partial<import('./types.js').DataQualityRule>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['ruleType'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['violations'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K DataQualityRule rows by violations (descending). */
export function topDataQualityRuleByViolations(rows: readonly Partial<import('./types.js').DataQualityRule>[], k: number): readonly Partial<import('./types.js').DataQualityRule>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['violations'] ?? 0) - Number((a as unknown as Record<string, unknown>)['violations'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: DataQualityRule rows where violations >= threshold. */
export function dataQualityRuleAboveThreshold(rows: readonly Partial<import('./types.js').DataQualityRule>[], threshold: number): readonly Partial<import('./types.js').DataQualityRule>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['violations'] ?? 0) >= threshold);
}

/** Summarize violations across all DataQualityRule rows: total, average, min, max. */
export function dataQualityRuleSummary(rows: readonly Partial<import('./types.js').DataQualityRule>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['violations'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

