/**
 * SelfImpulse Enterprise Agent Platform — Connector: sailpoint
 * src/connectors/sailpoint/views.ts
 *
 * Read-model analytics views over Sailpoint entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group Identity rows by 'identityId' and count + sum numeric fields. */
export function identityGroupBy(rows: readonly Partial<import('./types.js').Identity>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['identityId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['entitlementCount'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Identity rows by entitlementCount (descending). */
export function topIdentityByEntitlementCount(rows: readonly Partial<import('./types.js').Identity>[], k: number): readonly Partial<import('./types.js').Identity>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['entitlementCount'] ?? 0) - Number((a as unknown as Record<string, unknown>)['entitlementCount'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Identity rows where entitlementCount >= threshold. */
export function identityAboveThreshold(rows: readonly Partial<import('./types.js').Identity>[], threshold: number): readonly Partial<import('./types.js').Identity>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['entitlementCount'] ?? 0) >= threshold);
}

/** Summarize entitlementCount across all Identity rows: total, average, min, max. */
export function identitySummary(rows: readonly Partial<import('./types.js').Identity>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['entitlementCount'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group Certification rows by 'certId' and count + sum numeric fields. */
export function certificationGroupBy(rows: readonly Partial<import('./types.js').Certification>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['certId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['itemsTotal'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Certification rows by itemsTotal (descending). */
export function topCertificationByItemsTotal(rows: readonly Partial<import('./types.js').Certification>[], k: number): readonly Partial<import('./types.js').Certification>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['itemsTotal'] ?? 0) - Number((a as unknown as Record<string, unknown>)['itemsTotal'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Certification rows where itemsTotal >= threshold. */
export function certificationAboveThreshold(rows: readonly Partial<import('./types.js').Certification>[], threshold: number): readonly Partial<import('./types.js').Certification>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['itemsTotal'] ?? 0) >= threshold);
}

/** Summarize itemsTotal across all Certification rows: total, average, min, max. */
export function certificationSummary(rows: readonly Partial<import('./types.js').Certification>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['itemsTotal'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

