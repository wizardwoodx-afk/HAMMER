/**
 * SelfImpulse Enterprise Agent Platform — Connector: Couchbase
 *
 * Entity types, filters and validators for Couchbase.
 *
 * Category: Data & Streaming
 * High-performance document and mobile sync data.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('couchbase.<tool>'). */
export const CONNECTOR_ID = 'couchbase';

/** Bucket entity in Couchbase. */
export interface Bucket {
  /** Bucket name */
  bucketId: string;
  /** RAM quota */
  ramQuotaMb?: number;
  /** Replica count */
  replicas?: number;
  /** Eviction mode */
  evictionPolicy?: string;
  /** Durability */
  durabilityLevel?: string;
  /** Documents */
  itemCount?: number;
}

/** Scope entity in Couchbase. */
export interface Scope {
  /** Scope name */
  scopeId: string;
  /** Parent bucket */
  bucket: string;
  /** Collection list */
  collections?: readonly string[];
  /** Indexed for analytics */
  analyticsIndex?: boolean;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Bucket: [],
  Scope: [],
};

/** Query filter for list operations. */
export interface CouchbaseFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by bucketId. */
  bucketId?: string;
  /** Filter by ramQuotaMb. */
  ramQuotaMb?: number;
  /** Filter by replicas. */
  replicas?: number;
  /** Filter by evictionPolicy. */
  evictionPolicy?: string;
  /** Filter by durabilityLevel. */
  durabilityLevel?: string;
}

/** Validate a Bucket payload before it is sent to Couchbase. */
export function validateBucket(value: Partial<Bucket>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.bucketId || typeof value.bucketId !== 'string' || (value.bucketId as string).length === 0) errors.push('bucketId is required (string)');
  const sensitive = SENSITIVE_FIELDS.Bucket as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a Scope payload before it is sent to Couchbase. */
export function validateScope(value: Partial<Scope>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.scopeId || typeof value.scopeId !== 'string' || (value.scopeId as string).length === 0) errors.push('scopeId is required (string)');
  if (!value.bucket || typeof value.bucket !== 'string' || (value.bucket as string).length === 0) errors.push('bucket is required (string)');
  const sensitive = SENSITIVE_FIELDS.Scope as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

