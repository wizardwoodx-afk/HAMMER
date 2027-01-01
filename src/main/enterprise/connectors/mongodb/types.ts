/**
 * SelfImpulse Enterprise Agent Platform — Connector: MongoDB Atlas
 *
 * Entity types, filters and validators for MongoDB Atlas.
 *
 * Category: Data & Streaming
 * Document retrieval for agent memory and operational data.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('mongodb.<tool>'). */
export const CONNECTOR_ID = 'mongodb';

/** Collection entity in MongoDB Atlas. */
export interface Collection {
  /** Namespace db.collection */
  collectionId: string;
  /** Docs */
  documentCount?: number;
  /** Avg doc size */
  avgSizeBytes?: number;
  /** Index definitions */
  indexes?: readonly string[];
  /** Sharding flag */
  sharded?: boolean;
  /** Data class label */
  sensitivity?: string;
}

/** Document entity in MongoDB Atlas. */
export interface Document {
  /** Document _id */
  documentId: string;
  /** Namespace */
  collection: string;
  /** Field map */
  fields?: Readonly<Record<string, unknown>>;
  /** Doc version */
  version?: number;
  /** Last write */
  lastModified?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Collection: [],
  Document: [],
};

/** Query filter for list operations. */
export interface MongodbFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by collectionId. */
  collectionId?: string;
  /** Filter by documentCount. */
  documentCount?: number;
  /** Filter by avgSizeBytes. */
  avgSizeBytes?: number;
  /** Filter by indexes. */
  indexes?: readonly string[];
  /** Filter by sharded. */
  sharded?: boolean;
}

/** Validate a Collection payload before it is sent to MongoDB Atlas. */
export function validateCollection(value: Partial<Collection>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.collectionId || typeof value.collectionId !== 'string' || (value.collectionId as string).length === 0) errors.push('collectionId is required (string)');
  const sensitive = SENSITIVE_FIELDS.Collection as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a Document payload before it is sent to MongoDB Atlas. */
export function validateDocument(value: Partial<Document>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.documentId || typeof value.documentId !== 'string' || (value.documentId as string).length === 0) errors.push('documentId is required (string)');
  if (!value.collection || typeof value.collection !== 'string' || (value.collection as string).length === 0) errors.push('collection is required (string)');
  const sensitive = SENSITIVE_FIELDS.Document as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

