/**
 * SelfImpulse Enterprise Agent Platform — Connector: oracleEbs
 * src/connectors/oracleEbs/transforms.ts
 *
 * Field-mapping / ETL transforms between raw vendor payloads and the
 * platform's typed entities: normalization, dedup keys, change diffs and
 * batch transform with dedup. Sensitive fields flow through masking
 * hooks before entering agent context (see policy obligations).
 */

/** Raw vendor row shape for ApInvoice (wire format before transform). */
export interface RawApInvoiceRow {
  [field: string]: unknown;
}

/** Normalized diff between two ApInvoice states. */
export interface ApInvoiceDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw oracleEbs wire row into a typed ApInvoice. */
export function transformApInvoice(raw: RawApInvoiceRow): Partial<import('./types.js').ApInvoice> {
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
  assign('invoiceId', 'invoic_ed', 'number');
  assign('invoiceNum', 'invoic_eum', 'string');
  assign('vendorId', 'vendo_rd', 'number');
  assign('invoiceAmount', 'invoic_emount', 'number');
  assign('amountPaid', 'amoun_taid', 'number');
  assign('approvalStatus', 'approva_ltatus', 'string');
  assign('holdReason', 'hol_deason', 'string');
  assign('invoiceDate', 'invoic_eate', 'string');
  assign('termsDate', 'term_sate', 'string');
  return out as Partial<import('./types.js').ApInvoice>;
}

/** Dedup key for ApInvoice: stable identity across vendor pagination quirks. */
export function dedupKeyForApInvoice(row: Partial<import('./types.js').ApInvoice>): string {
  return [row.invoiceId].map((part) => String(part ?? '')).join('|');
}

/** Diff two ApInvoice states field by field. */
export function diffApInvoice(entityId: string, before: Partial<import('./types.js').ApInvoice>, after: Partial<import('./types.js').ApInvoice>): ApInvoiceDiff {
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
export function transformApInvoiceBatch(rows: readonly RawApInvoiceRow[]): Array<Partial<import('./types.js').ApInvoice>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').ApInvoice>> = [];
  for (const raw of rows) {
    const transformed = transformApInvoice(raw);
    const key = dedupKeyForApInvoice(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

/** Raw vendor row shape for GlBalance (wire format before transform). */
export interface RawGlBalanceRow {
  [field: string]: unknown;
}

/** Normalized diff between two GlBalance states. */
export interface GlBalanceDiff {
  entityId: string;
  changedFields: readonly string[];
  before: Readonly<Record<string, unknown>>;
  after: Readonly<Record<string, unknown>>;
}

/** Transform a raw oracleEbs wire row into a typed GlBalance. */
export function transformGlBalance(raw: RawGlBalanceRow): Partial<import('./types.js').GlBalance> {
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
  assign('ledgerId', 'ledge_rd', 'number');
  assign('periodName', 'perio_dame', 'string');
  assign('codeCombination', 'cod_eombination', 'string');
  assign('enteredDr', 'entere_dr', 'number');
  assign('enteredCr', 'entere_dr', 'number');
  assign('accountedDr', 'accounte_dr', 'number');
  assign('accountedCr', 'accounte_dr', 'number');
  assign('currency', 'currency', 'string');
  return out as Partial<import('./types.js').GlBalance>;
}

/** Dedup key for GlBalance: stable identity across vendor pagination quirks. */
export function dedupKeyForGlBalance(row: Partial<import('./types.js').GlBalance>): string {
  return [row.ledgerId].map((part) => String(part ?? '')).join('|');
}

/** Diff two GlBalance states field by field. */
export function diffGlBalance(entityId: string, before: Partial<import('./types.js').GlBalance>, after: Partial<import('./types.js').GlBalance>): GlBalanceDiff {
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
export function transformGlBalanceBatch(rows: readonly RawGlBalanceRow[]): Array<Partial<import('./types.js').GlBalance>> {
  const seen = new Set<string>();
  const out: Array<Partial<import('./types.js').GlBalance>> = [];
  for (const raw of rows) {
    const transformed = transformGlBalance(raw);
    const key = dedupKeyForGlBalance(transformed);
    if (seen.has(key)) continue; // dedupe
    seen.add(key);
    out.push(transformed);
  }
  return out;
}

