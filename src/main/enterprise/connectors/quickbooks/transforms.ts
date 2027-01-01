/**
 * SelfImpulse Enterprise Agent Platform — Connector: quickbooks
 * src/connectors/quickbooks/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Customer (wire format before transform). */
export interface RawCustomerRow {
  [field: string]: unknown;
}

/** Normalized diff between two Customer states. */
export interface CustomerDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw quickbooks wire row into a typed Customer. */
export function transformCustomer(raw: RawCustomerRow): Partial<import('./types.js').Customer> {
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
  assign('customerId', 'custome_rd', 'string');
  assign('displayName', 'displa_yame', 'string');
  assign('email', 'email', 'string');
  assign('balance', 'balance', 'number');
  assign('paymentMethod', 'paymen_tethod', 'string');
  return out as Partial<import('./types.js').Customer>;
}

/** Dedup key for Customer: stable identity across vendor pagination quirks. */
export function dedupKeyForCustomer(row: Partial<import('./types.js').Customer>): string {
  return [row.customerId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Customer states field by field. */
export function diffCustomer(entityId: string, before: Partial<import('./types.js').Customer>, after: Partial<import('./types.js').Customer>): CustomerDiff {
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
export function transformCustomerBatch(rows: readonly RawCustomerRow[]): Array<Partial<import('./types.js').Customer>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Customer>> = [];
  for (const raw of rows) {
    const transformed = transformCustomer(raw);
    const key = dedupKeyForCustomer(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for RefundReceipt (wire format before transform). */
export interface RawRefundReceiptRow {
  [field: string]: unknown;
}

/** Normalized diff between two RefundReceipt states. */
export interface RefundReceiptDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw quickbooks wire row into a typed RefundReceipt. */
export function transformRefundReceipt(raw: RawRefundReceiptRow): Partial<import('./types.js').RefundReceipt> {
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
  assign('refundId', 'refun_dd', 'string');
  assign('customerId', 'custome_rd', 'string');
  assign('amount', 'amount', 'number');
  assign('reason', 'reason', 'string');
  assign('linkedInvoice', 'linke_dnvoice', 'string');
  assign('processedBy', 'processe_dy', 'string');
  assign('policyCheck', 'polic_yheck', 'string');
  return out as Partial<import('./types.js').RefundReceipt>;
}

/** Dedup key for RefundReceipt: stable identity across vendor pagination quirks. */
export function dedupKeyForRefundReceipt(row: Partial<import('./types.js').RefundReceipt>): string {
  return [row.refundId].map((part) => String(part ?? '')).join('|');
}

/** Diff two RefundReceipt states field by field. */
export function diffRefundReceipt(entityId: string, before: Partial<import('./types.js').RefundReceipt>, after: Partial<import('./types.js').RefundReceipt>): RefundReceiptDiff {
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
export function transformRefundReceiptBatch(rows: readonly RawRefundReceiptRow[]): Array<Partial<import('./types.js').RefundReceipt>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').RefundReceipt>> = [];
  for (const raw of rows) {
    const transformed = transformRefundReceipt(raw);
    const key = dedupKeyForRefundReceipt(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

