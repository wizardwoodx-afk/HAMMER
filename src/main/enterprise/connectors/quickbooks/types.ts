/**
 * SelfImpulse Enterprise Agent Platform — Connector: QuickBooks Online
 *
 * Entity types, filters and validators for QuickBooks Online.
 *
 * Category: ERP & Finance
 * SMB finance operations: customer refunds, invoice status, expense review.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('quickbooks.<tool>'). */
export const CONNECTOR_ID = 'quickbooks';

/** Customer entity in QuickBooks Online. */
export interface Customer {
  /** QBO customer id */
  customerId: string;
  /** Display name [PII] */
  displayName: string;
  /** Email [PII] */
  email?: string;
  /** Open balance [FINANCIAL] */
  balance?: number;
  /** Preferred payment method */
  paymentMethod?: string;
}

/** RefundReceipt entity in QuickBooks Online. */
export interface RefundReceipt {
  /** Refund receipt id */
  refundId: string;
  /** Customer id */
  customerId: string;
  /** Refund amount [FINANCIAL] */
  amount: number;
  /** Refund reason */
  reason?: string;
  /** Original invoice */
  linkedInvoice?: string;
  /** Processing user */
  processedBy?: string;
  /** Entitlement policy result */
  policyCheck?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Customer: ['displayName', 'email', 'balance'],
  RefundReceipt: ['amount'],
};

/** Query filter for list operations. */
export interface QuickbooksFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by customerId. */
  customerId?: string;
  /** Filter by displayName. */
  displayName?: string;
  /** Filter by email. */
  email?: string;
  /** Filter by balance. */
  balance?: number;
  /** Filter by paymentMethod. */
  paymentMethod?: string;
}

/** Validate a Customer payload before it is sent to QuickBooks Online. */
export function validateCustomer(value: Partial<Customer>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.customerId || typeof value.customerId !== 'string' || (value.customerId as string).length === 0) errors.push('customerId is required (string)');
  if (!value.displayName || typeof value.displayName !== 'string' || (value.displayName as string).length === 0) errors.push('displayName is required (string)');
  const sensitive = SENSITIVE_FIELDS.Customer as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a RefundReceipt payload before it is sent to QuickBooks Online. */
export function validateRefundReceipt(value: Partial<RefundReceipt>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.refundId || typeof value.refundId !== 'string' || (value.refundId as string).length === 0) errors.push('refundId is required (string)');
  if (!value.customerId || typeof value.customerId !== 'string' || (value.customerId as string).length === 0) errors.push('customerId is required (string)');
  if (value.amount === undefined || value.amount === null || Number.isNaN(value.amount as number)) errors.push('amount is required (number)');
  const sensitive = SENSITIVE_FIELDS.RefundReceipt as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

