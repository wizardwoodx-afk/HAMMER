/**
 * SelfImpulse Enterprise Agent Platform — Connector: quickbooks
 * src/connectors/quickbooks/views.ts
 *
 * Read-model analytics views over Quickbooks entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group Customer rows by 'customerId' and count + sum numeric fields. */
export function customerGroupBy(rows: readonly Partial<import('./types.js').Customer>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['customerId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['balance'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Customer rows by balance (descending). */
export function topCustomerByBalance(rows: readonly Partial<import('./types.js').Customer>[], k: number): readonly Partial<import('./types.js').Customer>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['balance'] ?? 0) - Number((a as unknown as Record<string, unknown>)['balance'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Customer rows where balance >= threshold. */
export function customerAboveThreshold(rows: readonly Partial<import('./types.js').Customer>[], threshold: number): readonly Partial<import('./types.js').Customer>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['balance'] ?? 0) >= threshold);
}

/** Summarize balance across all Customer rows: total, average, min, max. */
export function customerSummary(rows: readonly Partial<import('./types.js').Customer>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['balance'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group RefundReceipt rows by 'refundId' and count + sum numeric fields. */
export function refundReceiptGroupBy(rows: readonly Partial<import('./types.js').RefundReceipt>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['refundId'] ?? 'unknown');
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

/** Top-K RefundReceipt rows by amount (descending). */
export function topRefundReceiptByAmount(rows: readonly Partial<import('./types.js').RefundReceipt>[], k: number): readonly Partial<import('./types.js').RefundReceipt>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['amount'] ?? 0) - Number((a as unknown as Record<string, unknown>)['amount'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: RefundReceipt rows where amount >= threshold. */
export function refundReceiptAboveThreshold(rows: readonly Partial<import('./types.js').RefundReceipt>[], threshold: number): readonly Partial<import('./types.js').RefundReceipt>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['amount'] ?? 0) >= threshold);
}

/** Summarize amount across all RefundReceipt rows: total, average, min, max. */
export function refundReceiptSummary(rows: readonly Partial<import('./types.js').RefundReceipt>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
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

