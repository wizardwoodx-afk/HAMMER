/**
 * SelfImpulse Enterprise Agent Platform — Connector: Okta (incl. Okta for AI Agents)
 *
 * Entity types, filters and validators for Okta (incl. Okta for AI Agents).
 *
 * Category: Identity & NHI
 * Workforce and agent IAM: NHI governance, app assignments, device posture.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('okta.<tool>'). */
export const CONNECTOR_ID = 'okta';

/** OktaUser entity in Okta (incl. Okta for AI Agents). */
export interface OktaUser {
  /** Okta user id */
  userId: string;
  /** Login email [PII] */
  login: string;
  /** STAGED/ACTIVE/DEPROVISIONED */
  status?: string;
  /** Last login time */
  lastLogin?: string;
  /** MFA state */
  mfaEnrolled?: boolean;
  /** Manager id */
  manager?: string;
  /** Group memberships */
  groups?: readonly string[];
}

/** AppAssignment entity in Okta (incl. Okta for AI Agents). */
export interface AppAssignment {
  /** Assignment id */
  assignmentId: string;
  /** Okta app id */
  appId: string;
  /** Assigned user */
  userId?: string;
  /** Granted scopes [CONFIDENTIAL] */
  scopes?: readonly string[];
  /** USER/GROUP/AGENT */
  assignmentType?: string;
  /** Last use */
  lastUsed?: string;
  /** Detected risks */
  riskFlags?: readonly string[];
}

/** AgentIdentity entity in Okta (incl. Okta for AI Agents). */
export interface AgentIdentity {
  /** Okta agent identity id */
  agentId: string;
  /** Agent display name */
  displayName: string;
  /** Owning human [PII] */
  ownerSubject?: string;
  /** JIT/DPOP/STATIC [CREDENTIALS] */
  credentialType: string;
  /** Credential expiry */
  expiresAt?: string;
  /** Agent scopes [CONFIDENTIAL] */
  scopes?: readonly string[];
  /** Revocation flag */
  revoked?: boolean;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  OktaUser: ['login'],
  AppAssignment: ['scopes'],
  AgentIdentity: ['ownerSubject', 'credentialType', 'scopes'],
};

/** Query filter for list operations. */
export interface OktaFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by userId. */
  userId?: string;
  /** Filter by login. */
  login?: string;
  /** Filter by status. */
  status?: string;
  /** Filter by lastLogin. */
  lastLogin?: string;
  /** Filter by mfaEnrolled. */
  mfaEnrolled?: boolean;
}

/** Validate a OktaUser payload before it is sent to Okta (incl. Okta for AI Agents). */
export function validateOktaUser(value: Partial<OktaUser>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.userId || typeof value.userId !== 'string' || (value.userId as string).length === 0) errors.push('userId is required (string)');
  if (!value.login || typeof value.login !== 'string' || (value.login as string).length === 0) errors.push('login is required (string)');
  const sensitive = SENSITIVE_FIELDS.OktaUser as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a AppAssignment payload before it is sent to Okta (incl. Okta for AI Agents). */
export function validateAppAssignment(value: Partial<AppAssignment>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.assignmentId || typeof value.assignmentId !== 'string' || (value.assignmentId as string).length === 0) errors.push('assignmentId is required (string)');
  if (!value.appId || typeof value.appId !== 'string' || (value.appId as string).length === 0) errors.push('appId is required (string)');
  const sensitive = SENSITIVE_FIELDS.AppAssignment as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a AgentIdentity payload before it is sent to Okta (incl. Okta for AI Agents). */
export function validateAgentIdentity(value: Partial<AgentIdentity>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.agentId || typeof value.agentId !== 'string' || (value.agentId as string).length === 0) errors.push('agentId is required (string)');
  if (!value.displayName || typeof value.displayName !== 'string' || (value.displayName as string).length === 0) errors.push('displayName is required (string)');
  if (!value.credentialType || typeof value.credentialType !== 'string' || (value.credentialType as string).length === 0) errors.push('credentialType is required (string)');
  const sensitive = SENSITIVE_FIELDS.AgentIdentity as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

