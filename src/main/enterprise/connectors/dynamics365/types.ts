/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Dynamics 365 Finance
 *
 * Entity types, filters and validators for Microsoft Dynamics 365 Finance.
 *
 * Category: ERP & Finance
 * D365 Finance & Operations automation: vendor payments, expense, ledger.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('dynamics365.<tool>'). */
export const CONNECTOR_ID = 'dynamics365';

/** VendorPayment entity in Microsoft Dynamics 365 Finance. */
export interface VendorPayment {
  /** Payment journal line id */
  paymentId: string;
  /** Vendor account */
  vendorAccount: string;
  /** Payment amount [FINANCIAL] */
  amount: number;
  /** Payment method */
  method?: string;
  /** Created/Sent/Settled/Returned */
  status?: string;
  /** Bank account used [FINANCIAL] */
  bankAccount?: string;
  /** Settlement date */
  settlementDate?: string;
  /** Return reason */
  returnReason?: string;
}

/** ExpenseReport entity in Microsoft Dynamics 365 Finance. */
export interface ExpenseReport {
  /** Expense report id */
  reportId: string;
  /** Submitting worker [PII] */
  workerId: string;
  /** Total claimed [FINANCIAL] */
  totalAmount?: number;
  /** Policy violations detected */
  policyFlags?: readonly string[];
  /** Draft/Pending/Approved/Paid */
  status?: string;
  /** Submission date */
  submittedAt?: string;
  /** Approver id */
  approver?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  VendorPayment: ['amount', 'bankAccount'],
  ExpenseReport: ['workerId', 'totalAmount'],
};

/** Query filter for list operations. */
export interface Dynamics365Filter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by paymentId. */
  paymentId?: string;
  /** Filter by vendorAccount. */
  vendorAccount?: string;
  /** Filter by amount. */
  amount?: number;
  /** Filter by method. */
  method?: string;
  /** Filter by status. */
  status?: string;
}

/** Validate a VendorPayment payload before it is sent to Microsoft Dynamics 365 Finance. */
export function validateVendorPayment(value: Partial<VendorPayment>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.paymentId || typeof value.paymentId !== 'string' || (value.paymentId as string).length === 0) errors.push('paymentId is required (string)');
  if (!value.vendorAccount || typeof value.vendorAccount !== 'string' || (value.vendorAccount as string).length === 0) errors.push('vendorAccount is required (string)');
  if (value.amount === undefined || value.amount === null || Number.isNaN(value.amount as number)) errors.push('amount is required (number)');
  const sensitive = SENSITIVE_FIELDS.VendorPayment as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a ExpenseReport payload before it is sent to Microsoft Dynamics 365 Finance. */
export function validateExpenseReport(value: Partial<ExpenseReport>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.reportId || typeof value.reportId !== 'string' || (value.reportId as string).length === 0) errors.push('reportId is required (string)');
  if (!value.workerId || typeof value.workerId !== 'string' || (value.workerId as string).length === 0) errors.push('workerId is required (string)');
  const sensitive = SENSITIVE_FIELDS.ExpenseReport as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

