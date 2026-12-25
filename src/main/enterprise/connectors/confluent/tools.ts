/**
 * SelfImpulse Enterprise Agent Platform — Connector: Confluent (Kafka)
 *
 * Governed tool definitions (ToolSetEntry) for Confluent (Kafka).
 *
 * Category: Data & Streaming
 * Real-time event streams triggering multi-agent networks.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Confluent (Kafka). */
export function buildConfluentTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'confluent.topic.list',
      name: 'List Topic',
      description: 'List Topic records from Confluent (Kafka) with query-time field projection.',
      requiredScopes: ['confluent:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, topicId: { type: 'string', description: 'Topic name' }, partitions: { type: 'number', description: 'Partition count' }, replicationFactor: { type: 'number', description: 'RF' }, retentionMs: { type: 'number', description: 'Retention' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'confluent.topic.get',
      name: 'Get Topic',
      description: 'Fetch one Topic from Confluent (Kafka) by id (field-level RBAC applies).',
      requiredScopes: ['confluent:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Topic name' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'confluent.consumer_group.list',
      name: 'List ConsumerGroup',
      description: 'List ConsumerGroup records from Confluent (Kafka) with query-time field projection.',
      requiredScopes: ['confluent:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, groupId: { type: 'string', description: 'Group id' }, members: { type: 'number', description: 'Live members' }, lagTotal: { type: 'number', description: 'Aggregate lag' }, maxLagPartition: { type: 'string', description: 'Worst partition' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'confluent.consumer_group.get',
      name: 'Get ConsumerGroup',
      description: 'Fetch one ConsumerGroup from Confluent (Kafka) by id (field-level RBAC applies).',
      requiredScopes: ['confluent:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Group id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'confluent.topics_without_schema',
      name: 'TopicsWithoutSchema',
      description: 'Run topics without schema over Topic data in Confluent (Kafka); read-only analysis with query-time authorization.',
      requiredScopes: ['confluent:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'confluent.lagging_groups',
      name: 'LaggingGroups',
      description: 'Run lagging groups over ConsumerGroup data in Confluent (Kafka); read-only analysis with query-time authorization.',
      requiredScopes: ['confluent:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Confluent (Kafka) entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Topic':
      return [];
    case 'ConsumerGroup':
      return [];
    default:
      return [];
  }
}
