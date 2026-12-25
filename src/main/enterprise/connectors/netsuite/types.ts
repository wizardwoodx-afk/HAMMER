/**
 * SelfImpulse Enterprise Agent Platform — Connector: NetSuite
 *
 * Entity types, filters and validators for NetSuite.
 *
 * Category: ERP & Finance
 * NetSuite cloud ERP: vendor bills, journal approvals, account reconciliation.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('netsuite.<tool>'). */
export const CONNECTOR_ID = 'netsuite';

/** VendorBill entity in NetSuite. */
export interface VendorBill {
  /** Bill internal id */
  billId: string;
  /** Vendor id */
  vendorId: string;
  /** Bill total [FINANCIAL] */
  amount?: number;
  /** Payment due */
  dueDate?: string;
  /** Open/Paid/Overdue */
  status?: string;
  /** Related PO */
  poNumber?: string;
  /** Approval code */
  approvalCode?: string;
  /** Currency */
  currency?: string;
}

/** AccountReconciliation entity in NetSuite. */
export interface AccountReconciliation {
  /** Reconciliation id */
  reconId: string;
  /** GL account */
  account: string;
  /** Period */
  period?: string;
  /** Statement balance [FINANCIAL] */
  statementBalance?: number;
  /** System balance [FINANCIAL] */
  systemBalance?: number;
  /** Break amount [FINANCIAL] */
  difference?: number;
  /** Open/Matched/Adjusted */
  status?: string;
  /** Rules applied */
  matchingRules?: readonly string[];
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  VendorBill: ['amount'],
  AccountReconciliation: ['statementBalance', 'systemBalance', 'difference'],
};

/** Query filter for list operations. */
export interface NetsuiteFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by billId. */
  billId?: string;
  /** Filter by vendorId. */
  vendorId?: string;
  /** Filter by amount. */
  amount?: number;
  /** Filter by dueDate. */
  dueDate?: string;
  /** Filter by status. */
  status?: string;
}

/** Validate a VendorBill payload before it is sent to NetSuite. */
export function validateVendorBill(value: Partial<VendorBill>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.billId || typeof value.billId !== 'string' || (value.billId as string).length === 0) errors.push('billId is required (string)');
  if (!value.vendorId || typeof value.vendorId !== 'string' || (value.vendorId as string).length === 0) errors.push('vendorId is required (string)');
  const sensitive = SENSITIVE_FIELDS.VendorBill as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a AccountReconciliation payload before it is sent to NetSuite. */
export function validateAccountReconciliation(value: Partial<AccountReconciliation>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.reconId || typeof value.reconId !== 'string' || (value.reconId as string).length === 0) errors.push('reconId is required (string)');
  if (!value.account || typeof value.account !== 'string' || (value.account as string).length === 0) errors.push('account is required (string)');
  const sensitive = SENSITIVE_FIELDS.AccountReconciliation as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

