/**
 * SelfImpulse Enterprise Agent Platform — Connector: dynamics365
 * src/connectors/dynamics365/views.ts
 *
 * Read-model analytics views over Dynamics365 entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group VendorPayment rows by 'status' and count + sum numeric fields. */
export function vendorPaymentGroupBy(rows: readonly Partial<import('./types.js').VendorPayment>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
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

/** Top-K VendorPayment rows by amount (descending). */
export function topVendorPaymentByAmount(rows: readonly Partial<import('./types.js').VendorPayment>[], k: number): readonly Partial<import('./types.js').VendorPayment>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['amount'] ?? 0) - Number((a as unknown as Record<string, unknown>)['amount'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: VendorPayment rows where amount >= threshold. */
export function vendorPaymentAboveThreshold(rows: readonly Partial<import('./types.js').VendorPayment>[], threshold: number): readonly Partial<import('./types.js').VendorPayment>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['amount'] ?? 0) >= threshold);
}

/** Summarize amount across all VendorPayment rows: total, average, min, max. */
export function vendorPaymentSummary(rows: readonly Partial<import('./types.js').VendorPayment>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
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

/** Group ExpenseReport rows by 'status' and count + sum numeric fields. */
export function expenseReportGroupBy(rows: readonly Partial<import('./types.js').ExpenseReport>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['status'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['totalAmount'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K ExpenseReport rows by totalAmount (descending). */
export function topExpenseReportByTotalAmount(rows: readonly Partial<import('./types.js').ExpenseReport>[], k: number): readonly Partial<import('./types.js').ExpenseReport>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['totalAmount'] ?? 0) - Number((a as unknown as Record<string, unknown>)['totalAmount'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: ExpenseReport rows where totalAmount >= threshold. */
export function expenseReportAboveThreshold(rows: readonly Partial<import('./types.js').ExpenseReport>[], threshold: number): readonly Partial<import('./types.js').ExpenseReport>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['totalAmount'] ?? 0) >= threshold);
}

/** Summarize totalAmount across all ExpenseReport rows: total, average, min, max. */
export function expenseReportSummary(rows: readonly Partial<import('./types.js').ExpenseReport>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['totalAmount'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

