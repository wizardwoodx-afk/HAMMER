/**
 * SelfImpulse Enterprise Agent Platform — Connector: Ping Identity
 *
 * Entity types, filters and validators for Ping Identity.
 *
 * Category: Identity & NHI
 * Ping IAM: workforce SSO, NHI token policies.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('pingIdentity.<tool>'). */
export const CONNECTOR_ID = 'pingIdentity';

/** PingUser entity in Ping Identity. */
export interface PingUser {
  /** Ping user id */
  userId: string;
  /** Email [PII] */
  email?: string;
  /** Account status */
  status?: string;
  /** Population */
  population?: string;
  /** Last authentication */
  lastAuth?: string;
  /** Computed risk */
  riskScore?: number;
}

/** TokenPolicy entity in Ping Identity. */
export interface TokenPolicy {
  /** Policy id */
  policyId: string;
  /** Policy name */
  name: string;
  /** Token TTL */
  tokenLifetimeSec?: number;
  /** Audiences */
  audiences?: readonly string[];
  /** Grantable scopes [CONFIDENTIAL] */
  scopes?: readonly string[];
  /** Enforcement flag */
  enforced?: boolean;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  PingUser: ['email'],
  TokenPolicy: ['scopes'],
};

/** Query filter for list operations. */
export interface PingIdentityFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by userId. */
  userId?: string;
  /** Filter by email. */
  email?: string;
  /** Filter by status. */
  status?: string;
  /** Filter by population. */
  population?: string;
  /** Filter by lastAuth. */
  lastAuth?: string;
}

/** Validate a PingUser payload before it is sent to Ping Identity. */
export function validatePingUser(value: Partial<PingUser>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.userId || typeof value.userId !== 'string' || (value.userId as string).length === 0) errors.push('userId is required (string)');
  const sensitive = SENSITIVE_FIELDS.PingUser as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a TokenPolicy payload before it is sent to Ping Identity. */
export function validateTokenPolicy(value: Partial<TokenPolicy>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.policyId || typeof value.policyId !== 'string' || (value.policyId as string).length === 0) errors.push('policyId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.TokenPolicy as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

