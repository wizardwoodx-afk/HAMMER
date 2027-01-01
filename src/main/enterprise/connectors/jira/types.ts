/**
 * SelfImpulse Enterprise Agent Platform — Connector: Jira
 *
 * Entity types, filters and validators for Jira.
 *
 * Category: ITSM & DevOps
 * Engineering work management: sprint analysis, vulnerability tickets, release tracking.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('jira.<tool>'). */
export const CONNECTOR_ID = 'jira';

/** Issue entity in Jira. */
export interface Issue {
  /** Issue key (PROJ-123) */
  issueKey: string;
  /** Issue summary */
  summary: string;
  /** Bug/Story/Task/Epic */
  issueType?: string;
  /** Workflow status */
  status?: string;
  /** Assigned user [PII] */
  assignee?: string;
  /** Estimate */
  storyPoints?: number;
  /** Labels */
  labels?: readonly string[];
  /** Security clearance */
  securityLevel?: string;
  /** Security SLA breach */
  slaBreached?: boolean;
}

/** Sprint entity in Jira. */
export interface Sprint {
  /** Sprint id */
  sprintId: string;
  /** Sprint name */
  name: string;
  /** Start */
  startDate?: string;
  /** Planned end */
  endDate?: string;
  /** Committed estimate */
  committedPoints?: number;
  /** Completed estimate */
  completedPoints?: number;
  /** Carried issue keys */
  carryover?: readonly string[];
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Issue: ['assignee'],
  Sprint: [],
};

/** Query filter for list operations. */
export interface JiraFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by issueKey. */
  issueKey?: string;
  /** Filter by summary. */
  summary?: string;
  /** Filter by issueType. */
  issueType?: string;
  /** Filter by status. */
  status?: string;
  /** Filter by assignee. */
  assignee?: string;
}

/** Validate a Issue payload before it is sent to Jira. */
export function validateIssue(value: Partial<Issue>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.issueKey || typeof value.issueKey !== 'string' || (value.issueKey as string).length === 0) errors.push('issueKey is required (string)');
  if (!value.summary || typeof value.summary !== 'string' || (value.summary as string).length === 0) errors.push('summary is required (string)');
  const sensitive = SENSITIVE_FIELDS.Issue as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a Sprint payload before it is sent to Jira. */
export function validateSprint(value: Partial<Sprint>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.sprintId || typeof value.sprintId !== 'string' || (value.sprintId as string).length === 0) errors.push('sprintId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.Sprint as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

