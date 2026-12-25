/**
 * SelfImpulse Enterprise Agent Platform — Connector: sap
 * src/connectors/sap/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for Invoice (wire format before transform). */
export interface RawInvoiceRow {
  [field: string]: unknown;
}

/** Normalized diff between two Invoice states. */
export interface InvoiceDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw sap wire row into a typed Invoice. */
export function transformInvoice(raw: RawInvoiceRow): Partial<import('./types.js').Invoice> {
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
  assign('invoiceId', 'INVOICE_ID', 'string');
  assign('supplierId', 'SUPPLIER_ID', 'string');
  assign('poNumber', 'PO_NUMBER', 'string');
  assign('amount', 'AMOUNT', 'number');
  assign('currency', 'CURRENCY', 'string');
  assign('postingDate', 'POSTING_DATE', 'string');
  assign('glAccount', 'GL_ACCOUNT', 'string');
  assign('costCenter', 'COST_CENTER', 'string');
  assign('taxCode', 'TAX_CODE', 'string');
  assign('status', 'STATUS', 'string');
  return out as Partial<import('./types.js').Invoice>;
}

/** Dedup key for Invoice: stable identity across vendor pagination quirks. */
export function dedupKeyForInvoice(row: Partial<import('./types.js').Invoice>): string {
  return [row.invoiceId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Invoice states field by field. */
export function diffInvoice(entityId: string, before: Partial<import('./types.js').Invoice>, after: Partial<import('./types.js').Invoice>): InvoiceDiff {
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
export function transformInvoiceBatch(rows: readonly RawInvoiceRow[]): Array<Partial<import('./types.js').Invoice>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Invoice>> = [];
  for (const raw of rows) {
    const transformed = transformInvoice(raw);
    const key = dedupKeyForInvoice(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for PurchaseOrder (wire format before transform). */
export interface RawPurchaseOrderRow {
  [field: string]: unknown;
}

/** Normalized diff between two PurchaseOrder states. */
export interface PurchaseOrderDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw sap wire row into a typed PurchaseOrder. */
export function transformPurchaseOrder(raw: RawPurchaseOrderRow): Partial<import('./types.js').PurchaseOrder> {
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
  assign('poNumber', 'PO_NUMBER', 'string');
  assign('supplierId', 'SUPPLIER_ID', 'string');
  assign('orderedAmount', 'ORDERED_AMOUNT', 'number');
  assign('deliveredAmount', 'DELIVERED_AMOUNT', 'number');
  assign('invoicedAmount', 'INVOICED_AMOUNT', 'number');
  assign('buyer', 'BUYER', 'string');
  assign('approvalStatus', 'APPROVAL_STATUS', 'string');
  assign('items', 'ITEMS', 'string');
  assign('requestedDelivery', 'REQUESTED_DELIVERY', 'string');
  return out as Partial<import('./types.js').PurchaseOrder>;
}

/** Dedup key for PurchaseOrder: stable identity across vendor pagination quirks. */
export function dedupKeyForPurchaseOrder(row: Partial<import('./types.js').PurchaseOrder>): string {
  return [row.poNumber].map((part) => String(part ?? '')).join('|');
}

/** Diff two PurchaseOrder states field by field. */
export function diffPurchaseOrder(entityId: string, before: Partial<import('./types.js').PurchaseOrder>, after: Partial<import('./types.js').PurchaseOrder>): PurchaseOrderDiff {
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
export function transformPurchaseOrderBatch(rows: readonly RawPurchaseOrderRow[]): Array<Partial<import('./types.js').PurchaseOrder>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').PurchaseOrder>> = [];
  for (const raw of rows) {
    const transformed = transformPurchaseOrder(raw);
    const key = dedupKeyForPurchaseOrder(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for JournalEntry (wire format before transform). */
export interface RawJournalEntryRow {
  [field: string]: unknown;
}

/** Normalized diff between two JournalEntry states. */
export interface JournalEntryDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw sap wire row into a typed JournalEntry. */
export function transformJournalEntry(raw: RawJournalEntryRow): Partial<import('./types.js').JournalEntry> {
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
  assign('entryId', 'ENTRY_ID', 'string');
  assign('period', 'PERIOD', 'string');
  assign('glAccount', 'GL_ACCOUNT', 'string');
  assign('debit', 'DEBIT', 'number');
  assign('credit', 'CREDIT', 'number');
  assign('reference', 'REFERENCE', 'string');
  assign('subledger', 'SUBLEDGER', 'string');
  assign('reversalOf', 'REVERSAL_OF', 'string');
  assign('status', 'STATUS', 'string');
  return out as Partial<import('./types.js').JournalEntry>;
}

/** Dedup key for JournalEntry: stable identity across vendor pagination quirks. */
export function dedupKeyForJournalEntry(row: Partial<import('./types.js').JournalEntry>): string {
  return [row.entryId].map((part) => String(part ?? '')).join('|');
}

/** Diff two JournalEntry states field by field. */
export function diffJournalEntry(entityId: string, before: Partial<import('./types.js').JournalEntry>, after: Partial<import('./types.js').JournalEntry>): JournalEntryDiff {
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
export function transformJournalEntryBatch(rows: readonly RawJournalEntryRow[]): Array<Partial<import('./types.js').JournalEntry>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').JournalEntry>> = [];
  for (const raw of rows) {
    const transformed = transformJournalEntry(raw);
    const key = dedupKeyForJournalEntry(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for Supplier (wire format before transform). */
export interface RawSupplierRow {
  [field: string]: unknown;
}

/** Normalized diff between two Supplier states. */
export interface SupplierDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw sap wire row into a typed Supplier. */
export function transformSupplier(raw: RawSupplierRow): Partial<import('./types.js').Supplier> {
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
  assign('supplierId', 'SUPPLIER_ID', 'string');
  assign('name', 'NAME', 'string');
  assign('taxId', 'TAX_ID', 'string');
  assign('bankIban', 'BANK_IBAN', 'string');
  assign('country', 'COUNTRY', 'string');
  assign('riskRating', 'RISK_RATING', 'string');
  assign('onboardedAt', 'ONBOARDED_AT', 'string');
  return out as Partial<import('./types.js').Supplier>;
}

/** Dedup key for Supplier: stable identity across vendor pagination quirks. */
export function dedupKeyForSupplier(row: Partial<import('./types.js').Supplier>): string {
  return [row.supplierId].map((part) => String(part ?? '')).join('|');
}

/** Diff two Supplier states field by field. */
export function diffSupplier(entityId: string, before: Partial<import('./types.js').Supplier>, after: Partial<import('./types.js').Supplier>): SupplierDiff {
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
export function transformSupplierBatch(rows: readonly RawSupplierRow[]): Array<Partial<import('./types.js').Supplier>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').Supplier>> = [];
  for (const raw of rows) {
    const transformed = transformSupplier(raw);
    const key = dedupKeyForSupplier(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

