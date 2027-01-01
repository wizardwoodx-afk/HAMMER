/**
 * SelfImpulse Enterprise Agent Platform — Connector: Workday
 *
 * Entity types, filters and validators for Workday.
 *
 * Category: HR & Legal
 * Onboarding/offboarding automation, position management, candidate screening support.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('workday.<tool>'). */
export const CONNECTOR_ID = 'workday';

/** Worker entity in Workday. */
export interface Worker {
  /** Worker id */
  workerId: string;
  /** Legal name [PII] */
  legalName: string;
  /** Work email [PII] */
  email?: string;
  /** Employee/Contractor */
  workerType?: string;
  /** Manager id [PII] */
  managerId?: string;
  /** Business unit */
  businessUnit?: string;
  /** Start date */
  startDate?: string;
  /** Termination date */
  terminationDate?: string;
  /** Provisioned access profiles */
  accessProfiles?: readonly string[];
}

/** Position entity in Workday. */
export interface Position {
  /** Position id */
  positionId: string;
  /** Job title */
  title: string;
  /** Job family */
  jobFamily?: string;
  /** Work location */
  location?: string;
  /** Hiring manager id [PII] */
  hiringManager?: string;
  /** Open/Filled/Closed */
  status?: string;
  /** Time to fill metric */
  daysOpen?: number;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Worker: ['legalName', 'email', 'managerId'],
  Position: ['hiringManager'],
};

/** Query filter for list operations. */
export interface WorkdayFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by workerId. */
  workerId?: string;
  /** Filter by legalName. */
  legalName?: string;
  /** Filter by email. */
  email?: string;
  /** Filter by workerType. */
  workerType?: string;
  /** Filter by managerId. */
  managerId?: string;
}

/** Validate a Worker payload before it is sent to Workday. */
export function validateWorker(value: Partial<Worker>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.workerId || typeof value.workerId !== 'string' || (value.workerId as string).length === 0) errors.push('workerId is required (string)');
  if (!value.legalName || typeof value.legalName !== 'string' || (value.legalName as string).length === 0) errors.push('legalName is required (string)');
  const sensitive = SENSITIVE_FIELDS.Worker as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a Position payload before it is sent to Workday. */
export function validatePosition(value: Partial<Position>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.positionId || typeof value.positionId !== 'string' || (value.positionId as string).length === 0) errors.push('positionId is required (string)');
  if (!value.title || typeof value.title !== 'string' || (value.title as string).length === 0) errors.push('title is required (string)');
  const sensitive = SENSITIVE_FIELDS.Position as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

