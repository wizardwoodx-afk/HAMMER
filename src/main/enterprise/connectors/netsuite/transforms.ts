/**
 * SelfImpulse Enterprise Agent Platform — Connector: netsuite
 * src/connectors/netsuite/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for VendorBill (wire format before transform). */
export interface RawVendorBillRow {
  [field: string]: unknown;
}

/** Normalized diff between two VendorBill states. */
export interface VendorBillDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw netsuite wire row into a typed VendorBill. */
export function transformVendorBill(raw: RawVendorBillRow): Partial<import('./types.js').VendorBill> {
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
  assign('billId', 'bil_ld', 'string');
  assign('vendorId', 'vendo_rd', 'string');
  assign('amount', 'amount', 'number');
  assign('dueDate', 'du_eate', 'string');
  assign('status', 'status', 'string');
  assign('poNumber', 'p_oumber', 'string');
  assign('approvalCode', 'approva_lode', 'string');
  assign('currency', 'currency', 'string');
  return out as Partial<import('./types.js').VendorBill>;
}

/** Dedup key for VendorBill: stable identity across vendor pagination quirks. */
export function dedupKeyForVendorBill(row: Partial<import('./types.js').VendorBill>): string {
  return [row.billId].map((part) => String(part ?? '')).join('|');
}

/** Diff two VendorBill states field by field. */
export function diffVendorBill(entityId: string, before: Partial<import('./types.js').VendorBill>, after: Partial<import('./types.js').VendorBill>): VendorBillDiff {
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
export function transformVendorBillBatch(rows: readonly RawVendorBillRow[]): Array<Partial<import('./types.js').VendorBill>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').VendorBill>> = [];
  for (const raw of rows) {
    const transformed = transformVendorBill(raw);
    const key = dedupKeyForVendorBill(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for AccountReconciliation (wire format before transform). */
export interface RawAccountReconciliationRow {
  [field: string]: unknown;
}

/** Normalized diff between two AccountReconciliation states. */
export interface AccountReconciliationDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw netsuite wire row into a typed AccountReconciliation. */
export function transformAccountReconciliation(raw: RawAccountReconciliationRow): Partial<import('./types.js').AccountReconciliation> {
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
  assign('reconId', 'reco_nd', 'string');
  assign('account', 'account', 'string');
  assign('period', 'period', 'string');
  assign('statementBalance', 'statemen_talance', 'number');
  assign('systemBalance', 'syste_malance', 'number');
  assign('difference', 'difference', 'number');
  assign('status', 'status', 'string');
  assign('matchingRules', 'matchin_gules', 'string');
  return out as Partial<import('./types.js').AccountReconciliation>;
}

/** Dedup key for AccountReconciliation: stable identity across vendor pagination quirks. */
export function dedupKeyForAccountReconciliation(row: Partial<import('./types.js').AccountReconciliation>): string {
  return [row.reconId].map((part) => String(part ?? '')).join('|');
}

/** Diff two AccountReconciliation states field by field. */
export function diffAccountReconciliation(entityId: string, before: Partial<import('./types.js').AccountReconciliation>, after: Partial<import('./types.js').AccountReconciliation>): AccountReconciliationDiff {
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
export function transformAccountReconciliationBatch(rows: readonly RawAccountReconciliationRow[]): Array<Partial<import('./types.js').AccountReconciliation>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').AccountReconciliation>> = [];
  for (const raw of rows) {
    const transformed = transformAccountReconciliation(raw);
    const key = dedupKeyForAccountReconciliation(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

