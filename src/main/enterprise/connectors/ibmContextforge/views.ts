/**
 * SelfImpulse Enterprise Agent Platform — Connector: ibmContextforge
 * src/connectors/ibmContextforge/views.ts
 *
 * Read-model analytics views over IbmContextforge entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group ContextSource rows by 'kind' and count + sum numeric fields. */
export function contextSourceGroupBy(rows: readonly Partial<import('./types.js').ContextSource>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['kind'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['indexFreshnessMs'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K ContextSource rows by indexFreshnessMs (descending). */
export function topContextSourceByIndexFreshnessMs(rows: readonly Partial<import('./types.js').ContextSource>[], k: number): readonly Partial<import('./types.js').ContextSource>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['indexFreshnessMs'] ?? 0) - Number((a as unknown as Record<string, unknown>)['indexFreshnessMs'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: ContextSource rows where indexFreshnessMs >= threshold. */
export function contextSourceAboveThreshold(rows: readonly Partial<import('./types.js').ContextSource>[], threshold: number): readonly Partial<import('./types.js').ContextSource>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['indexFreshnessMs'] ?? 0) >= threshold);
}

/** Summarize indexFreshnessMs across all ContextSource rows: total, average, min, max. */
export function contextSourceSummary(rows: readonly Partial<import('./types.js').ContextSource>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['indexFreshnessMs'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group AssemblyRecipe rows by 'recipeId' and count + sum numeric fields. */
export function assemblyRecipeGroupBy(rows: readonly Partial<import('./types.js').AssemblyRecipe>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['recipeId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['tokenBudget'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K AssemblyRecipe rows by tokenBudget (descending). */
export function topAssemblyRecipeByTokenBudget(rows: readonly Partial<import('./types.js').AssemblyRecipe>[], k: number): readonly Partial<import('./types.js').AssemblyRecipe>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['tokenBudget'] ?? 0) - Number((a as unknown as Record<string, unknown>)['tokenBudget'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: AssemblyRecipe rows where tokenBudget >= threshold. */
export function assemblyRecipeAboveThreshold(rows: readonly Partial<import('./types.js').AssemblyRecipe>[], threshold: number): readonly Partial<import('./types.js').AssemblyRecipe>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['tokenBudget'] ?? 0) >= threshold);
}

/** Summarize tokenBudget across all AssemblyRecipe rows: total, average, min, max. */
export function assemblyRecipeSummary(rows: readonly Partial<import('./types.js').AssemblyRecipe>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['tokenBudget'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

