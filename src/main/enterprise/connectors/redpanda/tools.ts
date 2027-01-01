/**
 * SelfImpulse Enterprise Agent Platform — Connector: Redpanda
 *
 * Governed tool definitions (ToolSetEntry) for Redpanda.
 *
 * Category: Data & Streaming
 * Low-latency Kafka-compatible streaming.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Redpanda. */
export function buildRedpandaTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'redpanda.redpanda_topic.list',
      name: 'List RedpandaTopic',
      description: 'List RedpandaTopic records from Redpanda with query-time field projection.',
      requiredScopes: ['redpanda:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, topicId: { type: 'string', description: 'Topic name' }, partitions: { type: 'number', description: 'Partitions' }, compaction: { type: 'boolean', description: 'Compacted' }, bytesInPerSec: { type: 'number', description: 'Ingest rate' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'redpanda.redpanda_topic.get',
      name: 'Get RedpandaTopic',
      description: 'Fetch one RedpandaTopic from Redpanda by id (field-level RBAC applies).',
      requiredScopes: ['redpanda:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Topic name' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'redpanda.broker.list',
      name: 'List Broker',
      description: 'List Broker records from Redpanda with query-time field projection.',
      requiredScopes: ['redpanda:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, brokerId: { type: 'string', description: 'Broker id' }, rack: { type: 'string', description: 'Rack' }, diskUsedPct: { type: 'number', description: 'Disk usage' }, leaders: { type: 'number', description: 'Leader partitions' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'redpanda.broker.get',
      name: 'Get Broker',
      description: 'Fetch one Broker from Redpanda by id (field-level RBAC applies).',
      requiredScopes: ['redpanda:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Broker id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'redpanda.topics_near_quota',
      name: 'TopicsNearQuota',
      description: 'Run topics near quota over RedpandaTopic data in Redpanda; read-only analysis with query-time authorization.',
      requiredScopes: ['redpanda:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'redpanda.overloaded_brokers',
      name: 'OverloadedBrokers',
      description: 'Run overloaded brokers over Broker data in Redpanda; read-only analysis with query-time authorization.',
      requiredScopes: ['redpanda:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Redpanda entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'RedpandaTopic':
      return [];
    case 'Broker':
      return [];
    default:
      return [];
  }
}
