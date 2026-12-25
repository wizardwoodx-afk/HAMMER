/**
 * SelfImpulse Enterprise Agent Platform — Connector: mintmcp
 * src/connectors/mintmcp/views.ts
 *
 * Read-model analytics views over Mintmcp entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group McpServer rows by 'serverId' and count + sum numeric fields. */
export function mcpServerGroupBy(rows: readonly Partial<import('./types.js').McpServer>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['serverId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['toolCount'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K McpServer rows by toolCount (descending). */
export function topMcpServerByToolCount(rows: readonly Partial<import('./types.js').McpServer>[], k: number): readonly Partial<import('./types.js').McpServer>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['toolCount'] ?? 0) - Number((a as unknown as Record<string, unknown>)['toolCount'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: McpServer rows where toolCount >= threshold. */
export function mcpServerAboveThreshold(rows: readonly Partial<import('./types.js').McpServer>[], threshold: number): readonly Partial<import('./types.js').McpServer>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['toolCount'] ?? 0) >= threshold);
}

/** Summarize toolCount across all McpServer rows: total, average, min, max. */
export function mcpServerSummary(rows: readonly Partial<import('./types.js').McpServer>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['toolCount'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group ToolInvocationPolicy rows by 'policyId' and count + sum numeric fields. */
export function toolInvocationPolicyGroupBy(rows: readonly Partial<import('./types.js').ToolInvocationPolicy>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['policyId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['ratePerMinute'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K ToolInvocationPolicy rows by ratePerMinute (descending). */
export function topToolInvocationPolicyByRatePerMinute(rows: readonly Partial<import('./types.js').ToolInvocationPolicy>[], k: number): readonly Partial<import('./types.js').ToolInvocationPolicy>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['ratePerMinute'] ?? 0) - Number((a as unknown as Record<string, unknown>)['ratePerMinute'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: ToolInvocationPolicy rows where ratePerMinute >= threshold. */
export function toolInvocationPolicyAboveThreshold(rows: readonly Partial<import('./types.js').ToolInvocationPolicy>[], threshold: number): readonly Partial<import('./types.js').ToolInvocationPolicy>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['ratePerMinute'] ?? 0) >= threshold);
}

/** Summarize ratePerMinute across all ToolInvocationPolicy rows: total, average, min, max. */
export function toolInvocationPolicySummary(rows: readonly Partial<import('./types.js').ToolInvocationPolicy>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['ratePerMinute'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

