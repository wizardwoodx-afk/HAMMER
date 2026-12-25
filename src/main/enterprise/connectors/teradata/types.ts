/**
 * SelfImpulse Enterprise Agent Platform — Connector: Teradata
 *
 * Entity types, filters and validators for Teradata.
 *
 * Category: Data & Streaming
 * Enterprise data warehouse queries and workload management.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('teradata.<tool>'). */
export const CONNECTOR_ID = 'teradata';

/** TeradataTable entity in Teradata. */
export interface TeradataTable {
  /** Database.table */
  tableId: string;
  /** Rows */
  rowCount?: number;
  /** Statistics age */
  lastStatsCollect?: string;
  /** Distribution skew */
  skewFactor?: number;
  /** Sensitivity */
  dataClass?: string;
}

/** WorkloadRule entity in Teradata. */
export interface WorkloadRule {
  /** Rule name */
  ruleId: string;
  /** Managed workload */
  workload?: string;
  /** Throttle state */
  throttle?: string;
  /** Scheduler priority */
  priority?: string;
  /** Delayed count */
  queriesDelayed?: number;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  TeradataTable: [],
  WorkloadRule: [],
};

/** Query filter for list operations. */
export interface TeradataFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by tableId. */
  tableId?: string;
  /** Filter by rowCount. */
  rowCount?: number;
  /** Filter by lastStatsCollect. */
  lastStatsCollect?: string;
  /** Filter by skewFactor. */
  skewFactor?: number;
  /** Filter by dataClass. */
  dataClass?: string;
}

/** Validate a TeradataTable payload before it is sent to Teradata. */
export function validateTeradataTable(value: Partial<TeradataTable>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.tableId || typeof value.tableId !== 'string' || (value.tableId as string).length === 0) errors.push('tableId is required (string)');
  const sensitive = SENSITIVE_FIELDS.TeradataTable as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a WorkloadRule payload before it is sent to Teradata. */
export function validateWorkloadRule(value: Partial<WorkloadRule>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.ruleId || typeof value.ruleId !== 'string' || (value.ruleId as string).length === 0) errors.push('ruleId is required (string)');
  const sensitive = SENSITIVE_FIELDS.WorkloadRule as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

