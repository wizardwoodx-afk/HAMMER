/**
 * SelfImpulse Enterprise Agent Platform — Connector: oneIdentity
 * src/connectors/oneIdentity/views.ts
 *
 * Read-model analytics views over OneIdentity entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group AccessRequest rows by 'status' and count + sum numeric fields. */
export function accessRequestGroupBy(rows: readonly Partial<import('./types.js').AccessRequest>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['status'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for AccessRequest rows. */
export function accessRequestCount(rows: readonly Partial<import('./types.js').AccessRequest>[]): { count: number } {
  return { count: rows.length };
}

/** Group BirthrightRole rows by 'roleId' and count + sum numeric fields. */
export function birthrightRoleGroupBy(rows: readonly Partial<import('./types.js').BirthrightRole>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['roleId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['assigneeCount'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K BirthrightRole rows by assigneeCount (descending). */
export function topBirthrightRoleByAssigneeCount(rows: readonly Partial<import('./types.js').BirthrightRole>[], k: number): readonly Partial<import('./types.js').BirthrightRole>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['assigneeCount'] ?? 0) - Number((a as unknown as Record<string, unknown>)['assigneeCount'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: BirthrightRole rows where assigneeCount >= threshold. */
export function birthrightRoleAboveThreshold(rows: readonly Partial<import('./types.js').BirthrightRole>[], threshold: number): readonly Partial<import('./types.js').BirthrightRole>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['assigneeCount'] ?? 0) >= threshold);
}

/** Summarize assigneeCount across all BirthrightRole rows: total, average, min, max. */
export function birthrightRoleSummary(rows: readonly Partial<import('./types.js').BirthrightRole>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['assigneeCount'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

