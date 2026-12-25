/**
 * SelfImpulse Enterprise Agent Platform — Connector: Databricks
 *
 * Entity types, filters and validators for Databricks.
 *
 * Category: Data & Streaming
 * Lakehouse jobs, clusters, Unity Catalog governance.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('databricks.<tool>'). */
export const CONNECTOR_ID = 'databricks';

/** Job entity in Databricks. */
export interface Job {
  /** Job id */
  jobId: string;
  /** Job name */
  name: string;
  /** Cron schedule */
  schedule?: string;
  /** Run outcome */
  lastRunState?: string;
  /** Avg duration */
  avgDurationMs?: number;
  /** Owner [PII] */
  ownerEmail?: string;
  /** Cost estimate [FINANCIAL] */
  costPerRunUsd?: number;
}

/** UnityCatalogGrant entity in Databricks. */
export interface UnityCatalogGrant {
  /** Grant id */
  grantId: string;
  /** Grantee */
  principal: string;
  /** Privilege */
  privilege?: string;
  /** Object */
  securable?: string;
  /** Inherited flag */
  inherited?: boolean;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Job: ['ownerEmail', 'costPerRunUsd'],
  UnityCatalogGrant: [],
};

/** Query filter for list operations. */
export interface DatabricksFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by jobId. */
  jobId?: string;
  /** Filter by name. */
  name?: string;
  /** Filter by schedule. */
  schedule?: string;
  /** Filter by lastRunState. */
  lastRunState?: string;
  /** Filter by avgDurationMs. */
  avgDurationMs?: number;
}

/** Validate a Job payload before it is sent to Databricks. */
export function validateJob(value: Partial<Job>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.jobId || typeof value.jobId !== 'string' || (value.jobId as string).length === 0) errors.push('jobId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.Job as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a UnityCatalogGrant payload before it is sent to Databricks. */
export function validateUnityCatalogGrant(value: Partial<UnityCatalogGrant>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.grantId || typeof value.grantId !== 'string' || (value.grantId as string).length === 0) errors.push('grantId is required (string)');
  if (!value.principal || typeof value.principal !== 'string' || (value.principal as string).length === 0) errors.push('principal is required (string)');
  const sensitive = SENSITIVE_FIELDS.UnityCatalogGrant as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

