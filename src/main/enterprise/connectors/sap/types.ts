/**
 * SelfImpulse Enterprise Agent Platform — Connector: SAP ERP
 *
 * Entity types, filters and validators for SAP ERP.
 *
 * Category: ERP & Finance
 * Financial and back-office operations: invoice matching, continuous ledger reconciliation, work-order approvals.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('sap.<tool>'). */
export const CONNECTOR_ID = 'sap';

/** Invoice entity in SAP ERP. */
export interface Invoice {
  /** Invoice document number */
  invoiceId: string;
  /** Supplier id */
  supplierId: string;
  /** Referenced purchase order */
  poNumber?: string;
  /** Invoice gross amount [FINANCIAL] */
  amount: number;
  /** ISO currency code */
  currency: string;
  /** Posting date */
  postingDate?: string;
  /** Target GL account */
  glAccount: string;
  /** Cost center */
  costCenter?: string;
  /** Tax code */
  taxCode?: string;
  /** Open/Matched/Posted/Disputed */
  status?: string;
}

/** PurchaseOrder entity in SAP ERP. */
export interface PurchaseOrder {
  /** PO number */
  poNumber: string;
  /** Supplier id */
  supplierId: string;
  /** Ordered value [FINANCIAL] */
  orderedAmount?: number;
  /** Delivered value [FINANCIAL] */
  deliveredAmount?: number;
  /** Invoiced value [FINANCIAL] */
  invoicedAmount?: number;
  /** Buyer user id */
  buyer?: string;
  /** Draft/Approved/Rejected */
  approvalStatus?: string;
  /** Line items */
  items?: readonly string[];
  /** Requested delivery date */
  requestedDelivery?: string;
}

/** JournalEntry entity in SAP ERP. */
export interface JournalEntry {
  /** Journal entry id */
  entryId: string;
  /** Fiscal period YYYY-MM */
  period?: string;
  /** GL account */
  glAccount: string;
  /** Debit amount [FINANCIAL] */
  debit?: number;
  /** Credit amount [FINANCIAL] */
  credit?: number;
  /** External reference */
  reference?: string;
  /** Originating subledger */
  subledger?: string;
  /** Reversal reference */
  reversalOf?: string;
  /** Draft/Posted/Reversed */
  status?: string;
}

/** Supplier entity in SAP ERP. */
export interface Supplier {
  /** Supplier number */
  supplierId: string;
  /** Supplier name */
  name: string;
  /** Tax registration id [FINANCIAL] */
  taxId?: string;
  /** Payment IBAN [FINANCIAL] */
  bankIban?: string;
  /** Country code */
  country?: string;
  /** Compliance risk rating */
  riskRating?: string;
  /** Onboarding date */
  onboardedAt?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Invoice: ['amount'],
  PurchaseOrder: ['orderedAmount', 'deliveredAmount', 'invoicedAmount'],
  JournalEntry: ['debit', 'credit'],
  Supplier: ['taxId', 'bankIban'],
};

/** Query filter for list operations. */
export interface SapFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by invoiceId. */
  invoiceId?: string;
  /** Filter by supplierId. */
  supplierId?: string;
  /** Filter by poNumber. */
  poNumber?: string;
  /** Filter by amount. */
  amount?: number;
  /** Filter by currency. */
  currency?: string;
}

/** Validate a Invoice payload before it is sent to SAP ERP. */
export function validateInvoice(value: Partial<Invoice>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.invoiceId || typeof value.invoiceId !== 'string' || (value.invoiceId as string).length === 0) errors.push('invoiceId is required (string)');
  if (!value.supplierId || typeof value.supplierId !== 'string' || (value.supplierId as string).length === 0) errors.push('supplierId is required (string)');
  if (value.amount === undefined || value.amount === null || Number.isNaN(value.amount as number)) errors.push('amount is required (number)');
  if (!value.currency || typeof value.currency !== 'string' || (value.currency as string).length === 0) errors.push('currency is required (string)');
  if (!value.glAccount || typeof value.glAccount !== 'string' || (value.glAccount as string).length === 0) errors.push('glAccount is required (string)');
  const sensitive = SENSITIVE_FIELDS.Invoice as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a PurchaseOrder payload before it is sent to SAP ERP. */
export function validatePurchaseOrder(value: Partial<PurchaseOrder>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.poNumber || typeof value.poNumber !== 'string' || (value.poNumber as string).length === 0) errors.push('poNumber is required (string)');
  if (!value.supplierId || typeof value.supplierId !== 'string' || (value.supplierId as string).length === 0) errors.push('supplierId is required (string)');
  const sensitive = SENSITIVE_FIELDS.PurchaseOrder as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a JournalEntry payload before it is sent to SAP ERP. */
export function validateJournalEntry(value: Partial<JournalEntry>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.entryId || typeof value.entryId !== 'string' || (value.entryId as string).length === 0) errors.push('entryId is required (string)');
  if (!value.glAccount || typeof value.glAccount !== 'string' || (value.glAccount as string).length === 0) errors.push('glAccount is required (string)');
  const sensitive = SENSITIVE_FIELDS.JournalEntry as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a Supplier payload before it is sent to SAP ERP. */
export function validateSupplier(value: Partial<Supplier>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.supplierId || typeof value.supplierId !== 'string' || (value.supplierId as string).length === 0) errors.push('supplierId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.Supplier as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

