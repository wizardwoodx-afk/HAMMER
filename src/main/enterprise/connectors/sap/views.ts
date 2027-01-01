/**
 * SelfImpulse Enterprise Agent Platform — Connector: sap
 * src/connectors/sap/views.ts
 *
 * Read-model analytics views over Sap entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group Invoice rows by 'status' and count + sum numeric fields. */
export function invoiceGroupBy(rows: readonly Partial<import('./types.js').Invoice>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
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

/** Top-K Invoice rows by amount (descending). */
export function topInvoiceByAmount(rows: readonly Partial<import('./types.js').Invoice>[], k: number): readonly Partial<import('./types.js').Invoice>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['amount'] ?? 0) - Number((a as unknown as Record<string, unknown>)['amount'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Invoice rows where amount >= threshold. */
export function invoiceAboveThreshold(rows: readonly Partial<import('./types.js').Invoice>[], threshold: number): readonly Partial<import('./types.js').Invoice>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['amount'] ?? 0) >= threshold);
}

/** Summarize amount across all Invoice rows: total, average, min, max. */
export function invoiceSummary(rows: readonly Partial<import('./types.js').Invoice>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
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

/** Group PurchaseOrder rows by 'approvalStatus' and count + sum numeric fields. */
export function purchaseOrderGroupBy(rows: readonly Partial<import('./types.js').PurchaseOrder>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['approvalStatus'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['orderedAmount'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K PurchaseOrder rows by orderedAmount (descending). */
export function topPurchaseOrderByOrderedAmount(rows: readonly Partial<import('./types.js').PurchaseOrder>[], k: number): readonly Partial<import('./types.js').PurchaseOrder>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['orderedAmount'] ?? 0) - Number((a as unknown as Record<string, unknown>)['orderedAmount'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: PurchaseOrder rows where orderedAmount >= threshold. */
export function purchaseOrderAboveThreshold(rows: readonly Partial<import('./types.js').PurchaseOrder>[], threshold: number): readonly Partial<import('./types.js').PurchaseOrder>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['orderedAmount'] ?? 0) >= threshold);
}

/** Summarize orderedAmount across all PurchaseOrder rows: total, average, min, max. */
export function purchaseOrderSummary(rows: readonly Partial<import('./types.js').PurchaseOrder>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['orderedAmount'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group JournalEntry rows by 'status' and count + sum numeric fields. */
export function journalEntryGroupBy(rows: readonly Partial<import('./types.js').JournalEntry>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['status'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['debit'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K JournalEntry rows by debit (descending). */
export function topJournalEntryByDebit(rows: readonly Partial<import('./types.js').JournalEntry>[], k: number): readonly Partial<import('./types.js').JournalEntry>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['debit'] ?? 0) - Number((a as unknown as Record<string, unknown>)['debit'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: JournalEntry rows where debit >= threshold. */
export function journalEntryAboveThreshold(rows: readonly Partial<import('./types.js').JournalEntry>[], threshold: number): readonly Partial<import('./types.js').JournalEntry>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['debit'] ?? 0) >= threshold);
}

/** Summarize debit across all JournalEntry rows: total, average, min, max. */
export function journalEntrySummary(rows: readonly Partial<import('./types.js').JournalEntry>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['debit'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group Supplier rows by 'supplierId' and count + sum numeric fields. */
export function supplierGroupBy(rows: readonly Partial<import('./types.js').Supplier>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['supplierId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for Supplier rows. */
export function supplierCount(rows: readonly Partial<import('./types.js').Supplier>[]): { count: number } {
  return { count: rows.length };
}

