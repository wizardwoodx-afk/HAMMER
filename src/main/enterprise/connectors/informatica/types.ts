/**
 * SelfImpulse Enterprise Agent Platform — Connector: Informatica
 *
 * Entity types, filters and validators for Informatica.
 *
 * Category: Data & Streaming
 * Data integration and quality pipelines.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('informatica.<tool>'). */
export const CONNECTOR_ID = 'informatica';

/** IntegrationTask entity in Informatica. */
export interface IntegrationTask {
  /** Task id */
  taskId: string;
  /** Task name */
  name: string;
  /** Mapping/DRS/SS */
  type?: string;
  /** Outcome */
  lastRunStatus?: string;
  /** Volume */
  rowsProcessed?: number;
  /** Runtime */
  durationMs?: number;
  /** Data quality score */
  qualityScore?: number;
}

/** DataQualityRule entity in Informatica. */
export interface DataQualityRule {
  /** Rule id */
  ruleId: string;
  /** Guarded column */
  column?: string;
  /** Pattern/Range/Referential */
  ruleType?: string;
  /** Failures */
  violations?: number;
  /** Check time */
  lastEvaluated?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  IntegrationTask: [],
  DataQualityRule: [],
};

/** Query filter for list operations. */
export interface InformaticaFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by taskId. */
  taskId?: string;
  /** Filter by name. */
  name?: string;
  /** Filter by type. */
  type?: string;
  /** Filter by lastRunStatus. */
  lastRunStatus?: string;
  /** Filter by rowsProcessed. */
  rowsProcessed?: number;
}

/** Validate a IntegrationTask payload before it is sent to Informatica. */
export function validateIntegrationTask(value: Partial<IntegrationTask>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.taskId || typeof value.taskId !== 'string' || (value.taskId as string).length === 0) errors.push('taskId is required (string)');
  if (!value.name || typeof value.name !== 'string' || (value.name as string).length === 0) errors.push('name is required (string)');
  const sensitive = SENSITIVE_FIELDS.IntegrationTask as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a DataQualityRule payload before it is sent to Informatica. */
export function validateDataQualityRule(value: Partial<DataQualityRule>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.ruleId || typeof value.ruleId !== 'string' || (value.ruleId as string).length === 0) errors.push('ruleId is required (string)');
  const sensitive = SENSITIVE_FIELDS.DataQualityRule as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

