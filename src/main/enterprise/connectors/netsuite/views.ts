/**
 * SelfImpulse Enterprise Agent Platform — Connector: netsuite
 * src/connectors/netsuite/views.ts
 *
 * Read-model analytics views over Netsuite entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group VendorBill rows by 'status' and count + sum numeric fields. */
export function vendorBillGroupBy(rows: readonly Partial<import('./types.js').VendorBill>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['status'] ?? 'unknown');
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

/** Top-K VendorBill rows by amount (descending). */
export function topVendorBillByAmount(rows: readonly Partial<import('./types.js').VendorBill>[], k: number): readonly Partial<import('./types.js').VendorBill>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['amount'] ?? 0) - Number((a as unknown as Record<string, unknown>)['amount'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: VendorBill rows where amount >= threshold. */
export function vendorBillAboveThreshold(rows: readonly Partial<import('./types.js').VendorBill>[], threshold: number): readonly Partial<import('./types.js').VendorBill>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['amount'] ?? 0) >= threshold);
}

/** Summarize amount across all VendorBill rows: total, average, min, max. */
export function vendorBillSummary(rows: readonly Partial<import('./types.js').VendorBill>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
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

/** Group AccountReconciliation rows by 'status' and count + sum numeric fields. */
export function accountReconciliationGroupBy(rows: readonly Partial<import('./types.js').AccountReconciliation>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['status'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['statementBalance'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K AccountReconciliation rows by statementBalance (descending). */
export function topAccountReconciliationByStatementBalance(rows: readonly Partial<import('./types.js').AccountReconciliation>[], k: number): readonly Partial<import('./types.js').AccountReconciliation>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['statementBalance'] ?? 0) - Number((a as unknown as Record<string, unknown>)['statementBalance'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: AccountReconciliation rows where statementBalance >= threshold. */
export function accountReconciliationAboveThreshold(rows: readonly Partial<import('./types.js').AccountReconciliation>[], threshold: number): readonly Partial<import('./types.js').AccountReconciliation>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['statementBalance'] ?? 0) >= threshold);
}

/** Summarize statementBalance across all AccountReconciliation rows: total, average, min, max. */
export function accountReconciliationSummary(rows: readonly Partial<import('./types.js').AccountReconciliation>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['statementBalance'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

