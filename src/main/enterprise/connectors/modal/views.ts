/**
 * SelfImpulse Enterprise Agent Platform — Connector: modal
 * src/connectors/modal/views.ts
 *
 * Read-model analytics views over Modal entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group ModalSandbox rows by 'sandboxId' and count + sum numeric fields. */
export function modalSandboxGroupBy(rows: readonly Partial<import('./types.js').ModalSandbox>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['sandboxId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['coldStartMs'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K ModalSandbox rows by coldStartMs (descending). */
export function topModalSandboxByColdStartMs(rows: readonly Partial<import('./types.js').ModalSandbox>[], k: number): readonly Partial<import('./types.js').ModalSandbox>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['coldStartMs'] ?? 0) - Number((a as unknown as Record<string, unknown>)['coldStartMs'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: ModalSandbox rows where coldStartMs >= threshold. */
export function modalSandboxAboveThreshold(rows: readonly Partial<import('./types.js').ModalSandbox>[], threshold: number): readonly Partial<import('./types.js').ModalSandbox>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['coldStartMs'] ?? 0) >= threshold);
}

/** Summarize coldStartMs across all ModalSandbox rows: total, average, min, max. */
export function modalSandboxSummary(rows: readonly Partial<import('./types.js').ModalSandbox>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['coldStartMs'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group Execution rows by 'executionId' and count + sum numeric fields. */
export function executionGroupBy(rows: readonly Partial<import('./types.js').Execution>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['executionId'] ?? 'unknown');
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

/** Top-K Execution rows by durationMs (descending). */
export function topExecutionByDurationMs(rows: readonly Partial<import('./types.js').Execution>[], k: number): readonly Partial<import('./types.js').Execution>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['durationMs'] ?? 0) - Number((a as unknown as Record<string, unknown>)['durationMs'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Execution rows where durationMs >= threshold. */
export function executionAboveThreshold(rows: readonly Partial<import('./types.js').Execution>[], threshold: number): readonly Partial<import('./types.js').Execution>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['durationMs'] ?? 0) >= threshold);
}

/** Summarize durationMs across all Execution rows: total, average, min, max. */
export function executionSummary(rows: readonly Partial<import('./types.js').Execution>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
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

