/**
 * SelfImpulse Enterprise Agent Platform — Connector: One Identity
 *
 * Entity types, filters and validators for One Identity.
 *
 * Category: Identity & NHI
 * IGA: access requests, birthright provisioning, recertification.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('oneIdentity.<tool>'). */
export const CONNECTOR_ID = 'oneIdentity';

/** AccessRequest entity in One Identity. */
export interface AccessRequest {
  /** Request id */
  requestId: string;
  /** Requester [PII] */
  requester?: string;
  /** Beneficiary [PII] */
  targetIdentity?: string;
  /** Requested entitlements [CONFIDENTIAL] */
  entitlements?: readonly string[];
  /** Pending/Approved/Denied */
  status?: string;
  /** Business reason */
  justification?: string;
}

/** BirthrightRole entity in One Identity. */
export interface BirthrightRole {
  /** Role id */
  roleId: string;
  /** Role name */
  name: string;
  /** Included entitlements [CONFIDENTIAL] */
  entitlements?: readonly string[];
  /** Members */
  assigneeCount?: number;
  /** Review date */
  lastReviewed?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  AccessRequest: ['requester', 'targetIdentity', 'entitlements'],
  BirthrightRole: ['entitlements'],
};

/** Query filter for list operations. */
export interface OneIdentityFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by requestId. */
  requestId?: string;
  /** Filter by requester. */
  requester?: string;
  /** Filter by targetIdentity. */
  targetIdentity?: string;
  /** Filter by entitlements. */
  entitlements?: readonly string[];
  /** Filter by status. */
  status?: string;
}

/** Validate a AccessRequest payload before it is sent to One Identity. */
export function validateAccessRequest(value: Partial<AccessRequest>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.requestId || typeof value.requestId !== 'string' || (value.requestId as string).length === 0) errors.push('requestId is required (string)');
  const sensitive = SENSITIVE_FIELDS.AccessRequest as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a BirthrightRole payload before it is sent to One Identity. */
export function validateBirthrightRole(value: Partial<BirthrightRole>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.roleId || typeof value.roleId !== 'string' || (value.roleId as string).length === 0) errors.push('roleId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.BirthrightRole as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

