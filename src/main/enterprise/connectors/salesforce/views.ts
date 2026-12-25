/**
 * SelfImpulse Enterprise Agent Platform — Connector: salesforce
 * src/connectors/salesforce/views.ts
 *
 * Read-model analytics views over Salesforce entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group Lead rows by 'status' and count + sum numeric fields. */
export function leadGroupBy(rows: readonly Partial<import('./types.js').Lead>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['status'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['annualRevenue'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Lead rows by annualRevenue (descending). */
export function topLeadByAnnualRevenue(rows: readonly Partial<import('./types.js').Lead>[], k: number): readonly Partial<import('./types.js').Lead>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['annualRevenue'] ?? 0) - Number((a as unknown as Record<string, unknown>)['annualRevenue'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Lead rows where annualRevenue >= threshold. */
export function leadAboveThreshold(rows: readonly Partial<import('./types.js').Lead>[], threshold: number): readonly Partial<import('./types.js').Lead>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['annualRevenue'] ?? 0) >= threshold);
}

/** Summarize annualRevenue across all Lead rows: total, average, min, max. */
export function leadSummary(rows: readonly Partial<import('./types.js').Lead>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['annualRevenue'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group Opportunity rows by 'stage' and count + sum numeric fields. */
export function opportunityGroupBy(rows: readonly Partial<import('./types.js').Opportunity>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['stage'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['amount'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Opportunity rows by amount (descending). */
export function topOpportunityByAmount(rows: readonly Partial<import('./types.js').Opportunity>[], k: number): readonly Partial<import('./types.js').Opportunity>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['amount'] ?? 0) - Number((a as unknown as Record<string, unknown>)['amount'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Opportunity rows where amount >= threshold. */
export function opportunityAboveThreshold(rows: readonly Partial<import('./types.js').Opportunity>[], threshold: number): readonly Partial<import('./types.js').Opportunity>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['amount'] ?? 0) >= threshold);
}

/** Summarize amount across all Opportunity rows: total, average, min, max. */
export function opportunitySummary(rows: readonly Partial<import('./types.js').Opportunity>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['amount'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group Case rows by 'status' and count + sum numeric fields. */
export function caseGroupBy(rows: readonly Partial<import('./types.js').Case>[]): Readonly<Record<string, { count: number; average: number | null }>> {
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

/** Count view for Case rows. */
export function caseCount(rows: readonly Partial<import('./types.js').Case>[]): { count: number } {
  return { count: rows.length };
}

/** Group Account rows by 'accountId' and count + sum numeric fields. */
export function accountGroupBy(rows: readonly Partial<import('./types.js').Account>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['accountId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['healthScore'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Account rows by healthScore (descending). */
export function topAccountByHealthScore(rows: readonly Partial<import('./types.js').Account>[], k: number): readonly Partial<import('./types.js').Account>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['healthScore'] ?? 0) - Number((a as unknown as Record<string, unknown>)['healthScore'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Account rows where healthScore >= threshold. */
export function accountAboveThreshold(rows: readonly Partial<import('./types.js').Account>[], threshold: number): readonly Partial<import('./types.js').Account>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['healthScore'] ?? 0) >= threshold);
}

/** Summarize healthScore across all Account rows: total, average, min, max. */
export function accountSummary(rows: readonly Partial<import('./types.js').Account>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['healthScore'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

