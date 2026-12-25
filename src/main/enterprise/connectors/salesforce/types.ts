/**
 * SelfImpulse Enterprise Agent Platform — Connector: Salesforce
 *
 * Entity types, filters and validators for Salesforce.
 *
 * Category: CRM & Revenue
 * Customer records and sales automation: lead triage, deal briefings, refunds, omnichannel customer resolution.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('salesforce.<tool>'). */
export const CONNECTOR_ID = 'salesforce';

/** Lead entity in Salesforce. */
export interface Lead {
  /** Salesforce Lead ID (18-char) */
  leadId: string;
  /** First name [PII] */
  firstName?: string;
  /** Last name [PII] */
  lastName: string;
  /** Primary email [PII] */
  email: string;
  /** Company name */
  company: string;
  /** Acquisition source */
  leadSource?: string;
  /** Working / Qualified / Unqualified */
  status?: string;
  /** Annual revenue USD [FINANCIAL] */
  annualRevenue?: number;
  /** Owning rep user id */
  ownerId?: string;
  /** Created date ISO */
  createdAt?: string;
}

/** Opportunity entity in Salesforce. */
export interface Opportunity {
  /** Opportunity ID */
  opportunityId: string;
  /** Deal name */
  name: string;
  /** Related account */
  accountId?: string;
  /** Pipeline stage */
  stage: string;
  /** Deal amount USD [FINANCIAL] */
  amount?: number;
  /** Win probability 0-100 */
  probability?: number;
  /** Expected close date */
  closeDate?: string;
  /** Primary competitor */
  competitor?: string;
  /** Next step description */
  nextStep?: string;
  /** Stage change timestamp */
  lastStageChangeAt?: string;
}

/** Case entity in Salesforce. */
export interface Case {
  /** Case number */
  caseId: string;
  /** Case subject */
  subject: string;
  /** Case body */
  description?: string;
  /** New / Working / Escalated */
  status?: string;
  /** Low/Medium/High/Urgent */
  priority?: string;
  /** Phone/Email/Web/Chat */
  origin?: string;
  /** Requester contact [PII] */
  contactId?: string;
  /** Service entitlement */
  entitlementId?: string;
  /** SLA breach deadline */
  slaDueAt?: string;
  /** Escalation flag */
  escalated?: boolean;
}

/** Account entity in Salesforce. */
export interface Account {
  /** Account ID */
  accountId: string;
  /** Account name */
  name: string;
  /** Industry vertical */
  industry?: string;
  /** Operating region */
  region?: string;
  /** Customer tier */
  tier?: string;
  /** Health score 0-100 */
  healthScore?: number;
  /** Annual recurring revenue [FINANCIAL] */
  arrUsd?: number;
  /** Next renewal date */
  renewalDate?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Lead: ['firstName', 'lastName', 'email', 'annualRevenue'],
  Opportunity: ['amount'],
  Case: ['contactId'],
  Account: ['arrUsd'],
};

/** Query filter for list operations. */
export interface SalesforceFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by leadId. */
  leadId?: string;
  /** Filter by firstName. */
  firstName?: string;
  /** Filter by lastName. */
  lastName?: string;
  /** Filter by email. */
  email?: string;
  /** Filter by company. */
  company?: string;
}

/** Validate a Lead payload before it is sent to Salesforce. */
export function validateLead(value: Partial<Lead>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.leadId || typeof value.leadId !== 'string' || (value.leadId as string).length === 0) errors.push('leadId is required (string)');
  if (!value.lastName || typeof value.lastName !== 'string' || (value.lastName as string).length === 0) errors.push('lastName is required (string)');
  if (!value.email || typeof value.email !== 'string' || (value.email as string).length === 0) errors.push('email is required (string)');
  if (!value.company || typeof value.company !== 'string' || (value.company as string).length === 0) errors.push('company is required (string)');
  const sensitive = SENSITIVE_FIELDS.Lead as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a Opportunity payload before it is sent to Salesforce. */
export function validateOpportunity(value: Partial<Opportunity>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.opportunityId || typeof value.opportunityId !== 'string' || (value.opportunityId as string).length === 0) errors.push('opportunityId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  if (!value.stage || typeof value.stage !== 'string' || (value.stage as string).length === 0) errors.push('stage is required (string)');
  const sensitive = SENSITIVE_FIELDS.Opportunity as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a Case payload before it is sent to Salesforce. */
export function validateCase(value: Partial<Case>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.caseId || typeof value.caseId !== 'string' || (value.caseId as string).length === 0) errors.push('caseId is required (string)');
  if (!value.subject || typeof value.subject !== 'string' || (value.subject as string).length === 0) errors.push('subject is required (string)');
  const sensitive = SENSITIVE_FIELDS.Case as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a Account payload before it is sent to Salesforce. */
export function validateAccount(value: Partial<Account>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.accountId || typeof value.accountId !== 'string' || (value.accountId as string).length === 0) errors.push('accountId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.Account as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

