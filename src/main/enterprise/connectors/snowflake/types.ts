/**
 * SelfImpulse Enterprise Agent Platform — Connector: Snowflake
 *
 * Entity types, filters and validators for Snowflake.
 *
 * Category: Data & Streaming
 * Governed structured retrieval and analytics queries.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('snowflake.<tool>'). */
export const CONNECTOR_ID = 'snowflake';

/** SnowflakeTable entity in Snowflake. */
export interface SnowflakeTable {
  /** Fully-qualified table name */
  tableId: string;
  /** Approximate rows */
  rowCount?: number;
  /** Storage bytes */
  bytes?: number;
  /** Object tagging */
  classificationTags?: readonly string[];
  /** Applied row policy */
  rowAccessPolicy?: string;
  /** Last DDL */
  lastAltered?: string;
}

/** Query entity in Snowflake. */
export interface Query {
  /** Query id */
  queryId: string;
  /** SQL text */
  sql: string;
  /** Compute used */
  warehouse?: string;
  /** Duration */
  elapsedMs?: number;
  /** Result size */
  rowsProduced?: number;
  /** Cost [FINANCIAL] */
  creditsUsed?: number;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  SnowflakeTable: [],
  Query: ['creditsUsed'],
};

/** Query filter for list operations. */
export interface SnowflakeFilter {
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
  /** Filter by bytes. */
  bytes?: number;
  /** Filter by classificationTags. */
  classificationTags?: readonly string[];
  /** Filter by rowAccessPolicy. */
  rowAccessPolicy?: string;
}

/** Validate a SnowflakeTable payload before it is sent to Snowflake. */
export function validateSnowflakeTable(value: Partial<SnowflakeTable>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.tableId || typeof value.tableId !== 'string' || (value.tableId as string).length === 0) errors.push('tableId is required (string)');
  const sensitive = SENSITIVE_FIELDS.SnowflakeTable as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a Query payload before it is sent to Snowflake. */
export function validateQuery(value: Partial<Query>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.queryId || typeof value.queryId !== 'string' || (value.queryId as string).length === 0) errors.push('queryId is required (string)');
  if (!value.sql || typeof value.sql !== 'string' || (value.sql as string).length === 0) errors.push('sql is required (string)');
  const sensitive = SENSITIVE_FIELDS.Query as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

