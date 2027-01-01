/**
 * SelfImpulse Enterprise Agent Platform — Connector: dynamics365
 * src/connectors/dynamics365/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for VendorPayment (wire format before transform). */
export interface RawVendorPaymentRow {
  [field: string]: unknown;
}

/** Normalized diff between two VendorPayment states. */
export interface VendorPaymentDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw dynamics365 wire row into a typed VendorPayment. */
export function transformVendorPayment(raw: RawVendorPaymentRow): Partial<import('./types.js').VendorPayment> {
  const out: Record<string, unknown> = {};
  const assign = (target: string, source: string, kind: 'string' | 'number' | 'boolean' = 'string') => {
    const value = raw[source] !== undefined ? raw[source] : raw[target];
    if (value === undefined || value === null) return;
    if (kind === 'number') {
      const num = Number(value);
      if (!Number.isNaN(num)) out[target] = num;
    } else if (kind === 'boolean') {
      out[target] = value === true || value === 'true' || value === 1;
    } else {
      out[target] = String(value);
    }
  };
  assign('paymentId', 'paymen_td', 'string');
  assign('vendorAccount', 'vendo_rccount', 'string');
  assign('amount', 'amount', 'number');
  assign('method', 'method', 'string');
  assign('status', 'status', 'string');
  assign('bankAccount', 'ban_kccount', 'string');
  assign('settlementDate', 'settlemen_tate', 'string');
  assign('returnReason', 'retur_neason', 'string');
  return out as Partial<import('./types.js').VendorPayment>;
}

/** Dedup key for VendorPayment: stable identity across vendor pagination quirks. */
export function dedupKeyForVendorPayment(row: Partial<import('./types.js').VendorPayment>): string {
  return [row.paymentId].map((part) => String(part ?? '')).join('|');
}

/** Diff two VendorPayment states field by field. */
export function diffVendorPayment(entityId: string, before: Partial<import('./types.js').VendorPayment>, after: Partial<import('./types.js').VendorPayment>): VendorPaymentDiff {
  const changed: string[] = [];
  const beforeRecord = before as unknown as Record<string, unknown>;
  const afterRecord = after as unknown as Record<string, unknown>;
  const fields = new Set([...Object.keys(beforeRecord), ...Object.keys(afterRecord)]);
  for (const field of fields) {
    if (JSON.stringify(beforeRecord[field]) !== JSON.stringify(afterRecord[field])) {
      changed.push(field);
    }
  }
  return { entityId, changedFields: changed, before: { ...beforeRecord }, after: { ...afterRecord } };
}

/** Batch transform with per-row masking hook application points. */
export function transformVendorPaymentBatch(rows: readonly RawVendorPaymentRow[]): Array<Partial<import('./types.js').VendorPayment>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').VendorPayment>> = [];
  for (const raw of rows) {
    const transformed = transformVendorPayment(raw);
    const key = dedupKeyForVendorPayment(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for ExpenseReport (wire format before transform). */
export interface RawExpenseReportRow {
  [field: string]: unknown;
}

/** Normalized diff between two ExpenseReport states. */
export interface ExpenseReportDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw dynamics365 wire row into a typed ExpenseReport. */
export function transformExpenseReport(raw: RawExpenseReportRow): Partial<import('./types.js').ExpenseReport> {
  const out: Record<string, unknown> = {};
  const assign = (target: string, source: string, kind: 'string' | 'number' | 'boolean' = 'string') => {
    const value = raw[source] !== undefined ? raw[source] : raw[target];
    if (value === undefined || value === null) return;
    if (kind === 'number') {
      const num = Number(value);
      if (!Number.isNaN(num)) out[target] = num;
    } else if (kind === 'boolean') {
      out[target] = value === true || value === 'true' || value === 1;
    } else {
      out[target] = String(value);
    }
  };
  assign('reportId', 'repor_td', 'string');
  assign('workerId', 'worke_rd', 'string');
  assign('totalAmount', 'tota_lmount', 'number');
  assign('policyFlags', 'polic_ylags', 'string');
  assign('status', 'status', 'string');
  assign('submittedAt', 'submitte_dt', 'string');
  assign('approver', 'approver', 'string');
  return out as Partial<import('./types.js').ExpenseReport>;
}

/** Dedup key for ExpenseReport: stable identity across vendor pagination quirks. */
export function dedupKeyForExpenseReport(row: Partial<import('./types.js').ExpenseReport>): string {
  return [row.reportId].map((part) => String(part ?? '')).join('|');
}

/** Diff two ExpenseReport states field by field. */
export function diffExpenseReport(entityId: string, before: Partial<import('./types.js').ExpenseReport>, after: Partial<import('./types.js').ExpenseReport>): ExpenseReportDiff {
  const changed: string[] = [];
  const beforeRecord = before as unknown as Record<string, unknown>;
  const afterRecord = after as unknown as Record<string, unknown>;
  const fields = new Set([...Object.keys(beforeRecord), ...Object.keys(afterRecord)]);
  for (const field of fields) {
    if (JSON.stringify(beforeRecord[field]) !== JSON.stringify(afterRecord[field])) {
      changed.push(field);
    }
  }
  return { entityId, changedFields: changed, before: { ...beforeRecord }, after: { ...afterRecord } };
}

/** Batch transform with per-row masking hook application points. */
export function transformExpenseReportBatch(rows: readonly RawExpenseReportRow[]): Array<Partial<import('./types.js').ExpenseReport>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').ExpenseReport>> = [];
  for (const raw of rows) {
    const transformed = transformExpenseReport(raw);
    const key = dedupKeyForExpenseReport(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

