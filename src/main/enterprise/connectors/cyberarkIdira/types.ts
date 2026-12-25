/**
 * SelfImpulse Enterprise Agent Platform — Connector: CyberArk (Idira)
 *
 * Entity types, filters and validators for CyberArk (Idira).
 *
 * Category: Identity & NHI
 * Machine identity security: secrets, standing privilege elimination.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('cyberarkIdira.<tool>'). */
export const CONNECTOR_ID = 'cyberarkIdira';

/** Safe entity in CyberArk (Idira). */
export interface Safe {
  /** Safe id */
  safeId: string;
  /** Safe name */
  name: string;
  /** Members */
  memberCount?: number;
  /** Rotation cadence */
  rotationPolicyDays?: number;
  /** Last rotated */
  lastRotation?: string;
  /** Policy compliance */
  compliant?: boolean;
}

/** MachineAccount entity in CyberArk (Idira). */
export interface MachineAccount {
  /** Account id */
  accountId: string;
  /** Target platform */
  platform?: string;
  /** Password/Key/Cert [CREDENTIALS] */
  secretType?: string;
  /** Has standing access */
  standingPrivilege?: boolean;
  /** JIT mode on */
  jitEnabled?: boolean;
  /** Last use */
  lastUsed?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Safe: [],
  MachineAccount: ['secretType'],
};

/** Query filter for list operations. */
export interface CyberarkIdiraFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by safeId. */
  safeId?: string;
  /** Filter by name. */
  name?: string;
  /** Filter by memberCount. */
  memberCount?: number;
  /** Filter by rotationPolicyDays. */
  rotationPolicyDays?: number;
  /** Filter by lastRotation. */
  lastRotation?: string;
}

/** Validate a Safe payload before it is sent to CyberArk (Idira). */
export function validateSafe(value: Partial<Safe>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.safeId || typeof value.safeId !== 'string' || (value.safeId as string).length === 0) errors.push('safeId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.Safe as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a MachineAccount payload before it is sent to CyberArk (Idira). */
export function validateMachineAccount(value: Partial<MachineAccount>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.accountId || typeof value.accountId !== 'string' || (value.accountId as string).length === 0) errors.push('accountId is required (string)');
  const sensitive = SENSITIVE_FIELDS.MachineAccount as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

