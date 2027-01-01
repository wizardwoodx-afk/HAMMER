/**
 * SelfImpulse Enterprise Agent Platform — Connector: ServiceNow
 *
 * Entity types, filters and validators for ServiceNow.
 *
 * Category: ITSM & DevOps
 * Autonomous ticket triage, vulnerability patching, obsolete account removal workflows.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('servicenow.<tool>'). */
export const CONNECTOR_ID = 'servicenow';

/** Incident entity in ServiceNow. */
export interface Incident {
  /** Incident number */
  incidentId: string;
  /** Summary */
  shortDescription: string;
  /** 1/2/3 urgency */
  urgency?: string;
  /** 1/2/3 impact */
  impact?: string;
  /** Computed priority */
  priority?: string;
  /** Owning group */
  assignmentGroup?: string;
  /** Affected configuration item */
  cmdbCi?: string;
  /** New/In Progress/Resolved/Closed */
  state?: string;
  /** Creation timestamp */
  openedAt?: string;
  /** Bounce count */
  reassignmentCount?: number;
}

/** ChangeRequest entity in ServiceNow. */
export interface ChangeRequest {
  /** Change number */
  changeId: string;
  /** Change title */
  title: string;
  /** Standard/Normal/Emergency */
  type?: string;
  /** Risk score */
  risk?: string;
  /** CAB approval needed */
  cabRequired?: boolean;
  /** Implementation steps */
  implementationPlan?: string;
  /** Rollback steps */
  rollbackPlan?: string;
  /** Window start */
  windowStart?: string;
  /** Window end */
  windowEnd?: string;
}

/** Problem entity in ServiceNow. */
export interface Problem {
  /** Problem number */
  problemId: string;
  /** Known error flag */
  knownError?: boolean;
  /** Workaround text */
  workaround?: string;
  /** Related incidents */
  linkedIncidents?: readonly string[];
  /** RCA statement */
  rootCause?: string;
  /** Cause category */
  causeCode?: string;
}

/** CmdbItem entity in ServiceNow. */
export interface CmdbItem {
  /** CI sys id */
  ciId: string;
  /** CI name */
  name: string;
  /** CI class */
  class?: string;
  /** Prod/Staging/Dev */
  environment?: string;
  /** Owning team */
  owner?: string;
  /** Last audit date */
  lastAudit?: string;
  /** Business criticality */
  criticality?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Incident: [],
  ChangeRequest: [],
  Problem: [],
  CmdbItem: [],
};

/** Query filter for list operations. */
export interface ServicenowFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by incidentId. */
  incidentId?: string;
  /** Filter by shortDescription. */
  shortDescription?: string;
  /** Filter by urgency. */
  urgency?: string;
  /** Filter by impact. */
  impact?: string;
  /** Filter by priority. */
  priority?: string;
}

/** Validate a Incident payload before it is sent to ServiceNow. */
export function validateIncident(value: Partial<Incident>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.incidentId || typeof value.incidentId !== 'string' || (value.incidentId as string).length === 0) errors.push('incidentId is required (string)');
  if (!value.shortDescription || typeof value.shortDescription !== 'string' || (value.shortDescription as string).length === 0) errors.push('shortDescription is required (string)');
  const sensitive = SENSITIVE_FIELDS.Incident as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a ChangeRequest payload before it is sent to ServiceNow. */
export function validateChangeRequest(value: Partial<ChangeRequest>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.changeId || typeof value.changeId !== 'string' || (value.changeId as string).length === 0) errors.push('changeId is required (string)');
  if (!value.title || typeof value.title !== 'string' || (value.title as string).length === 0) errors.push('title is required (string)');
  const sensitive = SENSITIVE_FIELDS.ChangeRequest as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a Problem payload before it is sent to ServiceNow. */
export function validateProblem(value: Partial<Problem>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.problemId || typeof value.problemId !== 'string' || (value.problemId as string).length === 0) errors.push('problemId is required (string)');
  const sensitive = SENSITIVE_FIELDS.Problem as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a CmdbItem payload before it is sent to ServiceNow. */
export function validateCmdbItem(value: Partial<CmdbItem>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.ciId || typeof value.ciId !== 'string' || (value.ciId as string).length === 0) errors.push('ciId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.CmdbItem as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

