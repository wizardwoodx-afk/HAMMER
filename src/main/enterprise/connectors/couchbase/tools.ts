/**
 * SelfImpulse Enterprise Agent Platform — Connector: Couchbase
 *
 * Governed tool definitions (ToolSetEntry) for Couchbase.
 *
 * Category: Data & Streaming
 * High-performance document and mobile sync data.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Couchbase. */
export function buildCouchbaseTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'couchbase.bucket.list',
      name: 'List Bucket',
      description: 'List Bucket records from Couchbase with query-time field projection.',
      requiredScopes: ['couchbase:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, bucketId: { type: 'string', description: 'Bucket name' }, ramQuotaMb: { type: 'number', description: 'RAM quota' }, replicas: { type: 'number', description: 'Replica count' }, evictionPolicy: { type: 'string', description: 'Eviction mode' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'couchbase.bucket.get',
      name: 'Get Bucket',
      description: 'Fetch one Bucket from Couchbase by id (field-level RBAC applies).',
      requiredScopes: ['couchbase:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Bucket name' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'couchbase.scope.list',
      name: 'List Scope',
      description: 'List Scope records from Couchbase with query-time field projection.',
      requiredScopes: ['couchbase:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, scopeId: { type: 'string', description: 'Scope name' }, bucket: { type: 'string', description: 'Parent bucket' }, collections: { type: 'string', description: 'Collection list' }, analyticsIndex: { type: 'boolean', description: 'Indexed for analytics' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'couchbase.scope.get',
      name: 'Get Scope',
      description: 'Fetch one Scope from Couchbase by id (field-level RBAC applies).',
      requiredScopes: ['couchbase:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Scope name' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'couchbase.buckets_below_replication',
      name: 'BucketsBelowReplication',
      description: 'Run buckets below replication over Bucket data in Couchbase; read-only analysis with query-time authorization.',
      requiredScopes: ['couchbase:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'couchbase.scopes_missing_analytics',
      name: 'ScopesMissingAnalytics',
      description: 'Run scopes missing analytics over Scope data in Couchbase; read-only analysis with query-time authorization.',
      requiredScopes: ['couchbase:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Couchbase entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Bucket':
      return [];
    case 'Scope':
      return [];
    default:
      return [];
  }
}
