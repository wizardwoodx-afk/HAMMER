/**
 * SelfImpulse Enterprise Agent Platform — Connector: jira
 * src/connectors/jira/views.ts
 *
 * Read-model analytics views over Jira entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group Issue rows by 'issueType' and count + sum numeric fields. */
export function issueGroupBy(rows: readonly Partial<import('./types.js').Issue>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['issueType'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['storyPoints'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Issue rows by storyPoints (descending). */
export function topIssueByStoryPoints(rows: readonly Partial<import('./types.js').Issue>[], k: number): readonly Partial<import('./types.js').Issue>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['storyPoints'] ?? 0) - Number((a as unknown as Record<string, unknown>)['storyPoints'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Issue rows where storyPoints >= threshold. */
export function issueAboveThreshold(rows: readonly Partial<import('./types.js').Issue>[], threshold: number): readonly Partial<import('./types.js').Issue>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['storyPoints'] ?? 0) >= threshold);
}

/** Summarize storyPoints across all Issue rows: total, average, min, max. */
export function issueSummary(rows: readonly Partial<import('./types.js').Issue>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['storyPoints'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group Sprint rows by 'sprintId' and count + sum numeric fields. */
export function sprintGroupBy(rows: readonly Partial<import('./types.js').Sprint>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['sprintId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['committedPoints'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Sprint rows by committedPoints (descending). */
export function topSprintByCommittedPoints(rows: readonly Partial<import('./types.js').Sprint>[], k: number): readonly Partial<import('./types.js').Sprint>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['committedPoints'] ?? 0) - Number((a as unknown as Record<string, unknown>)['committedPoints'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Sprint rows where committedPoints >= threshold. */
export function sprintAboveThreshold(rows: readonly Partial<import('./types.js').Sprint>[], threshold: number): readonly Partial<import('./types.js').Sprint>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['committedPoints'] ?? 0) >= threshold);
}

/** Summarize committedPoints across all Sprint rows: total, average, min, max. */
export function sprintSummary(rows: readonly Partial<import('./types.js').Sprint>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['committedPoints'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

