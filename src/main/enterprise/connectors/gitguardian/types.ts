/**
 * SelfImpulse Enterprise Agent Platform — Connector: GitGuardian
 *
 * Entity types, filters and validators for GitGuardian.
 *
 * Category: Identity & NHI
 * Secret exposure detection and rotation for machine identities.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('gitguardian.<tool>'). */
export const CONNECTOR_ID = 'gitguardian';

/** SecretIncident entity in GitGuardian. */
export interface SecretIncident {
  /** Incident id */
  incidentId: string;
  /** Detected secret type [CREDENTIALS] */
  secretKind: string;
  /** Leaked in repo */
  repository?: string;
  /** Commit hash */
  commit?: string;
  /** Valid/Unknown/Revoked */
  validity?: string;
  /** Occurrence count */
  occurrences?: number;
  /** First detection */
  firstSeen?: string;
  /** Rotation deadline */
  rotationDue?: string;
}

/** MonitoredRepo entity in GitGuardian. */
export interface MonitoredRepo {
  /** Repo id */
  repoId: string;
  /** Repo name */
  name: string;
  /** Public/Private */
  visibility?: string;
  /** Monitored branch % */
  branchCoverage?: number;
  /** Scan time */
  lastScan?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  SecretIncident: ['secretKind'],
  MonitoredRepo: [],
};

/** Query filter for list operations. */
export interface GitguardianFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by incidentId. */
  incidentId?: string;
  /** Filter by secretKind. */
  secretKind?: string;
  /** Filter by repository. */
  repository?: string;
  /** Filter by commit. */
  commit?: string;
  /** Filter by validity. */
  validity?: string;
}

/** Validate a SecretIncident payload before it is sent to GitGuardian. */
export function validateSecretIncident(value: Partial<SecretIncident>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.incidentId || typeof value.incidentId !== 'string' || (value.incidentId as string).length === 0) errors.push('incidentId is required (string)');
  if (!value.secretKind || typeof value.secretKind !== 'string' || (value.secretKind as string).length === 0) errors.push('secretKind is required (string)');
  const sensitive = SENSITIVE_FIELDS.SecretIncident as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a MonitoredRepo payload before it is sent to GitGuardian. */
export function validateMonitoredRepo(value: Partial<MonitoredRepo>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.repoId || typeof value.repoId !== 'string' || (value.repoId as string).length === 0) errors.push('repoId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.MonitoredRepo as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

