/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Entra ID
 *
 * Entity types, filters and validators for Microsoft Entra ID.
 *
 * Category: Identity & NHI
 * Entra ID agent identity governance: service principals, access reviews, conditional access.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('entraId.<tool>'). */
export const CONNECTOR_ID = 'entraId';

/** EntraUser entity in Microsoft Entra ID. */
export interface EntraUser {
  /** Object id */
  objectId: string;
  /** User principal name [PII] */
  upn: string;
  /** Enabled flag */
  accountEnabled?: boolean;
  /** Risk level */
  signInRisk?: string;
  /** Registered methods */
  mfaMethods?: readonly string[];
  /** Job title */
  jobTitle?: string;
}

/** ServicePrincipal entity in Microsoft Entra ID. */
export interface ServicePrincipal {
  /** Service principal id */
  spId: string;
  /** SP name */
  displayName: string;
  /** Owning tenant */
  appOwnerTenantId?: string;
  /** Delegated permissions [CONFIDENTIAL] */
  permissions?: readonly string[];
  /** Credential expiry */
  certExpiry?: string;
  /** Owner notes */
  notes?: string;
}

/** AccessReview entity in Microsoft Entra ID. */
export interface AccessReview {
  /** Review id */
  reviewId: string;
  /** Reviewed scope */
  scope?: string;
  /** NotStarted/InProgress/Completed */
  status?: string;
  /** Assigned reviewers */
  reviewers?: readonly string[];
  /** Review deadline */
  deadline?: string;
  /** Denials recorded */
  deniedSoFar?: number;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  EntraUser: ['upn'],
  ServicePrincipal: ['permissions'],
  AccessReview: [],
};

/** Query filter for list operations. */
export interface EntraIdFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by objectId. */
  objectId?: string;
  /** Filter by upn. */
  upn?: string;
  /** Filter by accountEnabled. */
  accountEnabled?: boolean;
  /** Filter by signInRisk. */
  signInRisk?: string;
  /** Filter by mfaMethods. */
  mfaMethods?: readonly string[];
}

/** Validate a EntraUser payload before it is sent to Microsoft Entra ID. */
export function validateEntraUser(value: Partial<EntraUser>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.objectId || typeof value.objectId !== 'string' || (value.objectId as string).length === 0) errors.push('objectId is required (string)');
  if (!value.upn || typeof value.upn !== 'string' || (value.upn as string).length === 0) errors.push('upn is required (string)');
  const sensitive = SENSITIVE_FIELDS.EntraUser as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a ServicePrincipal payload before it is sent to Microsoft Entra ID. */
export function validateServicePrincipal(value: Partial<ServicePrincipal>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.spId || typeof value.spId !== 'string' || (value.spId as string).length === 0) errors.push('spId is required (string)');
  if (!value.displayName || typeof value.displayName !== 'string' || (value.displayName as string).length === 0) errors.push('displayName is required (string)');
  const sensitive = SENSITIVE_FIELDS.ServicePrincipal as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a AccessReview payload before it is sent to Microsoft Entra ID. */
export function validateAccessReview(value: Partial<AccessReview>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.reviewId || typeof value.reviewId !== 'string' || (value.reviewId as string).length === 0) errors.push('reviewId is required (string)');
  const sensitive = SENSITIVE_FIELDS.AccessReview as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

