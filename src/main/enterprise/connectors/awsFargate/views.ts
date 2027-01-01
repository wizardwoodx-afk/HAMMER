/**
 * SelfImpulse Enterprise Agent Platform — Connector: awsFargate
 * src/connectors/awsFargate/views.ts
 *
 * Read-model analytics views over AwsFargate entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group TaskDefinition rows by 'taskDefId' and count + sum numeric fields. */
export function taskDefinitionGroupBy(rows: readonly Partial<import('./types.js').TaskDefinition>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['taskDefId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['cpuUnits'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K TaskDefinition rows by cpuUnits (descending). */
export function topTaskDefinitionByCpuUnits(rows: readonly Partial<import('./types.js').TaskDefinition>[], k: number): readonly Partial<import('./types.js').TaskDefinition>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['cpuUnits'] ?? 0) - Number((a as unknown as Record<string, unknown>)['cpuUnits'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: TaskDefinition rows where cpuUnits >= threshold. */
export function taskDefinitionAboveThreshold(rows: readonly Partial<import('./types.js').TaskDefinition>[], threshold: number): readonly Partial<import('./types.js').TaskDefinition>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['cpuUnits'] ?? 0) >= threshold);
}

/** Summarize cpuUnits across all TaskDefinition rows: total, average, min, max. */
export function taskDefinitionSummary(rows: readonly Partial<import('./types.js').TaskDefinition>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['cpuUnits'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group FargateTask rows by 'status' and count + sum numeric fields. */
export function fargateTaskGroupBy(rows: readonly Partial<import('./types.js').FargateTask>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['status'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['costUsd'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K FargateTask rows by costUsd (descending). */
export function topFargateTaskByCostUsd(rows: readonly Partial<import('./types.js').FargateTask>[], k: number): readonly Partial<import('./types.js').FargateTask>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['costUsd'] ?? 0) - Number((a as unknown as Record<string, unknown>)['costUsd'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: FargateTask rows where costUsd >= threshold. */
export function fargateTaskAboveThreshold(rows: readonly Partial<import('./types.js').FargateTask>[], threshold: number): readonly Partial<import('./types.js').FargateTask>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['costUsd'] ?? 0) >= threshold);
}

/** Summarize costUsd across all FargateTask rows: total, average, min, max. */
export function fargateTaskSummary(rows: readonly Partial<import('./types.js').FargateTask>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['costUsd'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

