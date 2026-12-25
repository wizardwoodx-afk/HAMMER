/**
 * SelfImpulse Enterprise Agent Platform — Connector: entraId
 * src/connectors/entraId/views.ts
 *
 * Read-model analytics views over EntraId entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group EntraUser rows by 'objectId' and count + sum numeric fields. */
export function entraUserGroupBy(rows: readonly Partial<import('./types.js').EntraUser>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['objectId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for EntraUser rows. */
export function entraUserCount(rows: readonly Partial<import('./types.js').EntraUser>[]): { count: number } {
  return { count: rows.length };
}

/** Group ServicePrincipal rows by 'spId' and count + sum numeric fields. */
export function servicePrincipalGroupBy(rows: readonly Partial<import('./types.js').ServicePrincipal>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['spId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for ServicePrincipal rows. */
export function servicePrincipalCount(rows: readonly Partial<import('./types.js').ServicePrincipal>[]): { count: number } {
  return { count: rows.length };
}

/** Group AccessReview rows by 'status' and count + sum numeric fields. */
export function accessReviewGroupBy(rows: readonly Partial<import('./types.js').AccessReview>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['status'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['deniedSoFar'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K AccessReview rows by deniedSoFar (descending). */
export function topAccessReviewByDeniedSoFar(rows: readonly Partial<import('./types.js').AccessReview>[], k: number): readonly Partial<import('./types.js').AccessReview>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['deniedSoFar'] ?? 0) - Number((a as unknown as Record<string, unknown>)['deniedSoFar'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: AccessReview rows where deniedSoFar >= threshold. */
export function accessReviewAboveThreshold(rows: readonly Partial<import('./types.js').AccessReview>[], threshold: number): readonly Partial<import('./types.js').AccessReview>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['deniedSoFar'] ?? 0) >= threshold);
}

/** Summarize deniedSoFar across all AccessReview rows: total, average, min, max. */
export function accessReviewSummary(rows: readonly Partial<import('./types.js').AccessReview>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['deniedSoFar'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

