/**
 * SelfImpulse Enterprise Agent Platform — Connector: Aembit
 *
 * Entity types, filters and validators for Aembit.
 *
 * Category: Identity & NHI
 * Workload identity and access management: client-side policy enforcement for agents.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('aembit.<tool>'). */
export const CONNECTOR_ID = 'aembit';

/** Workload entity in Aembit. */
export interface Workload {
  /** Workload id */
  workloadId: string;
  /** Workload name */
  name: string;
  /** Client/Server */
  identityType?: string;
  /** Trust policy id */
  trustPolicy?: string;
  /** Attestation state */
  attestation?: string;
  /** Last seen */
  lastSeen?: string;
}

/** AccessPolicy entity in Aembit. */
export interface AccessPolicy {
  /** Policy id */
  policyId: string;
  /** Policy name */
  name: string;
  /** Client workloads */
  allowedWorkloads?: readonly string[];
  /** Protected resource */
  targetResource?: string;
  /** Match conditions [CONFIDENTIAL] */
  conditions?: readonly string[];
  /** Enforce/Monitor */
  mode?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Workload: [],
  AccessPolicy: ['conditions'],
};

/** Query filter for list operations. */
export interface AembitFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by workloadId. */
  workloadId?: string;
  /** Filter by name. */
  name?: string;
  /** Filter by identityType. */
  identityType?: string;
  /** Filter by trustPolicy. */
  trustPolicy?: string;
  /** Filter by attestation. */
  attestation?: string;
}

/** Validate a Workload payload before it is sent to Aembit. */
export function validateWorkload(value: Partial<Workload>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.workloadId || typeof value.workloadId !== 'string' || (value.workloadId as string).length === 0) errors.push('workloadId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.Workload as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a AccessPolicy payload before it is sent to Aembit. */
export function validateAccessPolicy(value: Partial<AccessPolicy>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.policyId || typeof value.policyId !== 'string' || (value.policyId as string).length === 0) errors.push('policyId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.AccessPolicy as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

