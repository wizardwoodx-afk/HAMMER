/**
 * SelfImpulse Enterprise Agent Platform — Connector: oracleEbs
 * src/connectors/oracleEbs/views.ts
 *
 * Read-model analytics views over OracleEbs entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group ApInvoice rows by 'approvalStatus' and count + sum numeric fields. */
export function apInvoiceGroupBy(rows: readonly Partial<import('./types.js').ApInvoice>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['approvalStatus'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['invoiceAmount'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K ApInvoice rows by invoiceAmount (descending). */
export function topApInvoiceByInvoiceAmount(rows: readonly Partial<import('./types.js').ApInvoice>[], k: number): readonly Partial<import('./types.js').ApInvoice>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['invoiceAmount'] ?? 0) - Number((a as unknown as Record<string, unknown>)['invoiceAmount'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: ApInvoice rows where invoiceAmount >= threshold. */
export function apInvoiceAboveThreshold(rows: readonly Partial<import('./types.js').ApInvoice>[], threshold: number): readonly Partial<import('./types.js').ApInvoice>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['invoiceAmount'] ?? 0) >= threshold);
}

/** Summarize invoiceAmount across all ApInvoice rows: total, average, min, max. */
export function apInvoiceSummary(rows: readonly Partial<import('./types.js').ApInvoice>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['invoiceAmount'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group GlBalance rows by 'periodName' and count + sum numeric fields. */
export function glBalanceGroupBy(rows: readonly Partial<import('./types.js').GlBalance>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['periodName'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['accountedDr'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K GlBalance rows by accountedDr (descending). */
export function topGlBalanceByAccountedDr(rows: readonly Partial<import('./types.js').GlBalance>[], k: number): readonly Partial<import('./types.js').GlBalance>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['accountedDr'] ?? 0) - Number((a as unknown as Record<string, unknown>)['accountedDr'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: GlBalance rows where accountedDr >= threshold. */
export function glBalanceAboveThreshold(rows: readonly Partial<import('./types.js').GlBalance>[], threshold: number): readonly Partial<import('./types.js').GlBalance>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['accountedDr'] ?? 0) >= threshold);
}

/** Summarize accountedDr across all GlBalance rows: total, average, min, max. */
export function glBalanceSummary(rows: readonly Partial<import('./types.js').GlBalance>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['accountedDr'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

