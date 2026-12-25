/**
 * SelfImpulse Enterprise Agent Platform — Connector: Oracle E-Business Suite
 *
 * Entity types, filters and validators for Oracle E-Business Suite.
 *
 * Category: ERP & Finance
 * Legacy Oracle ERP operations: AP/AR automation, GL reconciliation, expense audit.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('oracleEbs.<tool>'). */
export const CONNECTOR_ID = 'oracleEbs';

/** ApInvoice entity in Oracle E-Business Suite. */
export interface ApInvoice {
  /** AP invoice id */
  invoiceId: number;
  /** Invoice number */
  invoiceNum?: string;
  /** Vendor id */
  vendorId: number;
  /** Invoice amount [FINANCIAL] */
  invoiceAmount: number;
  /** Amount paid [FINANCIAL] */
  amountPaid?: number;
  /** Approval state */
  approvalStatus?: string;
  /** Hold reason code */
  holdReason?: string;
  /** Invoice date */
  invoiceDate?: string;
  /** Payment terms date */
  termsDate?: string;
}

/** GlBalance entity in Oracle E-Business Suite. */
export interface GlBalance {
  /** Ledger id */
  ledgerId: number;
  /** Period name */
  periodName: string;
  /** Account code combination */
  codeCombination: string;
  /** Entered debit [FINANCIAL] */
  enteredDr?: number;
  /** Entered credit [FINANCIAL] */
  enteredCr?: number;
  /** Accounted debit [FINANCIAL] */
  accountedDr?: number;
  /** Accounted credit [FINANCIAL] */
  accountedCr?: number;
  /** Currency */
  currency?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  ApInvoice: ['invoiceAmount', 'amountPaid'],
  GlBalance: ['enteredDr', 'enteredCr', 'accountedDr', 'accountedCr'],
};

/** Query filter for list operations. */
export interface OracleEbsFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by invoiceId. */
  invoiceId?: number;
  /** Filter by invoiceNum. */
  invoiceNum?: string;
  /** Filter by vendorId. */
  vendorId?: number;
  /** Filter by invoiceAmount. */
  invoiceAmount?: number;
  /** Filter by amountPaid. */
  amountPaid?: number;
}

/** Validate a ApInvoice payload before it is sent to Oracle E-Business Suite. */
export function validateApInvoice(value: Partial<ApInvoice>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (value.invoiceId === undefined || value.invoiceId === null || Number.isNaN(value.invoiceId as number)) errors.push('invoiceId is required (number)');
  if (value.vendorId === undefined || value.vendorId === null || Number.isNaN(value.vendorId as number)) errors.push('vendorId is required (number)');
  if (value.invoiceAmount === undefined || value.invoiceAmount === null || Number.isNaN(value.invoiceAmount as number)) errors.push('invoiceAmount is required (number)');
  const sensitive = SENSITIVE_FIELDS.ApInvoice as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a GlBalance payload before it is sent to Oracle E-Business Suite. */
export function validateGlBalance(value: Partial<GlBalance>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (value.ledgerId === undefined || value.ledgerId === null || Number.isNaN(value.ledgerId as number)) errors.push('ledgerId is required (number)');
  if (!value.periodName || typeof value.periodName !== 'string' || (value.periodName as string).length === 0) errors.push('periodName is required (string)');
  if (!value.codeCombination || typeof value.codeCombination !== 'string' || (value.codeCombination as string).length === 0) errors.push('codeCombination is required (string)');
  const sensitive = SENSITIVE_FIELDS.GlBalance as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

