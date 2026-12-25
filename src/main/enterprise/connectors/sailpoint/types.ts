/**
 * SelfImpulse Enterprise Agent Platform — Connector: SailPoint
 *
 * Entity types, filters and validators for SailPoint.
 *
 * Category: Identity & NHI
 * Identity governance: certifications, entitlements, orphaned account detection.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('sailpoint.<tool>'). */
export const CONNECTOR_ID = 'sailpoint';

/** Identity entity in SailPoint. */
export interface Identity {
  /** Identity id */
  identityId: string;
  /** Display name [PII] */
  displayName: string;
  /** Correlated to worker */
  correlated?: boolean;
  /** Entitlements */
  entitlementCount?: number;
  /** Identity risk */
  riskScore?: number;
  /** Manager [PII] */
  manager?: string;
}

/** Certification entity in SailPoint. */
export interface Certification {
  /** Certification id */
  certId: string;
  /** Campaign name */
  campaign?: string;
  /** Phase */
  phase?: string;
  /** Item count */
  itemsTotal?: number;
  /** Revocations */
  itemsRevoked?: number;
  /** Due date */
  dueDate?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Identity: ['displayName', 'manager'],
  Certification: [],
};

/** Query filter for list operations. */
export interface SailpointFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by identityId. */
  identityId?: string;
  /** Filter by displayName. */
  displayName?: string;
  /** Filter by correlated. */
  correlated?: boolean;
  /** Filter by entitlementCount. */
  entitlementCount?: number;
  /** Filter by riskScore. */
  riskScore?: number;
}

/** Validate a Identity payload before it is sent to SailPoint. */
export function validateIdentity(value: Partial<Identity>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.identityId || typeof value.identityId !== 'string' || (value.identityId as string).length === 0) errors.push('identityId is required (string)');
  if (!value.displayName || typeof value.displayName !== 'string' || (value.displayName as string).length === 0) errors.push('displayName is required (string)');
  const sensitive = SENSITIVE_FIELDS.Identity as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a Certification payload before it is sent to SailPoint. */
export function validateCertification(value: Partial<Certification>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.certId || typeof value.certId !== 'string' || (value.certId as string).length === 0) errors.push('certId is required (string)');
  const sensitive = SENSITIVE_FIELDS.Certification as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

