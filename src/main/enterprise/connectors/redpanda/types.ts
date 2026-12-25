/**
 * SelfImpulse Enterprise Agent Platform — Connector: Redpanda
 *
 * Entity types, filters and validators for Redpanda.
 *
 * Category: Data & Streaming
 * Low-latency Kafka-compatible streaming.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('redpanda.<tool>'). */
export const CONNECTOR_ID = 'redpanda';

/** RedpandaTopic entity in Redpanda. */
export interface RedpandaTopic {
  /** Topic name */
  topicId: string;
  /** Partitions */
  partitions?: number;
  /** Compacted */
  compaction?: boolean;
  /** Ingest rate */
  bytesInPerSec?: number;
  /** Tiered */
  tieredStorage?: boolean;
}

/** Broker entity in Redpanda. */
export interface Broker {
  /** Broker id */
  brokerId: string;
  /** Rack */
  rack?: string;
  /** Disk usage */
  diskUsedPct?: number;
  /** Leader partitions */
  leaders?: number;
  /** Uptime */
  uptimeSec?: number;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  RedpandaTopic: [],
  Broker: [],
};

/** Query filter for list operations. */
export interface RedpandaFilter {
  /** Agent NHI performing the query (OBO binding). */
  agentId: string;
  /** Maximum records returned (pagination guard). */
  limit: number;
  /** Opaque continuation cursor. */
  cursor?: string;
  /** Filter by topicId. */
  topicId?: string;
  /** Filter by partitions. */
  partitions?: number;
  /** Filter by compaction. */
  compaction?: boolean;
  /** Filter by bytesInPerSec. */
  bytesInPerSec?: number;
  /** Filter by tieredStorage. */
  tieredStorage?: boolean;
}

/** Validate a RedpandaTopic payload before it is sent to Redpanda. */
export function validateRedpandaTopic(value: Partial<RedpandaTopic>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.topicId || typeof value.topicId !== 'string' || (value.topicId as string).length === 0) errors.push('topicId is required (string)');
  const sensitive = SENSITIVE_FIELDS.RedpandaTopic as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a Broker payload before it is sent to Redpanda. */
export function validateBroker(value: Partial<Broker>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.brokerId || typeof value.brokerId !== 'string' || (value.brokerId as string).length === 0) errors.push('brokerId is required (string)');
  const sensitive = SENSITIVE_FIELDS.Broker as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

