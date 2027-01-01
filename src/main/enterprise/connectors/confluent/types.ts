/**
 * SelfImpulse Enterprise Agent Platform — Connector: Confluent (Kafka)
 *
 * Entity types, filters and validators for Confluent (Kafka).
 *
 * Category: Data & Streaming
 * Real-time event streams triggering multi-agent networks.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

/** Connector id used in tool ids ('confluent.<tool>'). */
export const CONNECTOR_ID = 'confluent';

/** Topic entity in Confluent (Kafka). */
export interface Topic {
  /** Topic name */
  topicId: string;
  /** Partition count */
  partitions?: number;
  /** RF */
  replicationFactor?: number;
  /** Retention */
  retentionMs?: number;
  /** Msg/s in */
  inThroughput?: number;
  /** Msg/s out */
  outThroughput?: number;
  /** Contains personal data */
  sensitiveSchema?: boolean;
}

/** ConsumerGroup entity in Confluent (Kafka). */
export interface ConsumerGroup {
  /** Group id */
  groupId: string;
  /** Live members */
  members?: number;
  /** Aggregate lag */
  lagTotal?: number;
  /** Worst partition */
  maxLagPartition?: string;
  /** Stable/Rebalancing */
  state?: string;
}

/** Field names carrying regulated data classes (masking pipeline input). */
export const SENSITIVE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Topic: [],
  ConsumerGroup: [],
};

/** Query filter for list operations. */
export interface ConfluentFilter {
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
  /** Filter by replicationFactor. */
  replicationFactor?: number;
  /** Filter by retentionMs. */
  retentionMs?: number;
  /** Filter by inThroughput. */
  inThroughput?: number;
}

/** Validate a Topic payload before it is sent to Confluent (Kafka). */
export function validateTopic(value: Partial<Topic>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.topicId || typeof value.topicId !== 'string' || (value.topicId as string).length === 0) errors.push('topicId is required (string)');
  const sensitive = SENSITIVE_FIELDS.Topic as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Validate a ConsumerGroup payload before it is sent to Confluent (Kafka). */
export function validateConsumerGroup(value: Partial<ConsumerGroup>): { valid: boolean; errors: readonly string[] } {
  const errors: string[] = [];
  if (!value.groupId || typeof value.groupId !== 'string' || (value.groupId as string).length === 0) errors.push('groupId is required (string)');
  const sensitive = SENSITIVE_FIELDS.ConsumerGroup as readonly string[];
  for (const field of sensitive) {
    const fieldValue = (value as unknown as Record<string, unknown>)[field];
    if (typeof fieldValue === 'string' && fieldValue.length > 0) {
      errors.push('SECURITY: field ' + field + ' must be masked before validation; connector received raw value');
    }
  }
  return { valid: errors.length === 0, errors };
}

