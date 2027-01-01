/**
 * SelfImpulse Enterprise Agent Platform — Connector: MongoDB Atlas
 *
 * Governed tool definitions (ToolSetEntry) for MongoDB Atlas.
 *
 * Category: Data & Streaming
 * Document retrieval for agent memory and operational data.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for MongoDB Atlas. */
export function buildMongodbTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'mongodb.collection.list',
      name: 'List Collection',
      description: 'List Collection records from MongoDB Atlas with query-time field projection.',
      requiredScopes: ['mongodb:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, collectionId: { type: 'string', description: 'Namespace db.collection' }, documentCount: { type: 'number', description: 'Docs' }, avgSizeBytes: { type: 'number', description: 'Avg doc size' }, indexes: { type: 'string', description: 'Index definitions' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'mongodb.collection.get',
      name: 'Get Collection',
      description: 'Fetch one Collection from MongoDB Atlas by id (field-level RBAC applies).',
      requiredScopes: ['mongodb:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Namespace db.collection' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'mongodb.document.list',
      name: 'List Document',
      description: 'List Document records from MongoDB Atlas with query-time field projection.',
      requiredScopes: ['mongodb:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, documentId: { type: 'string', description: 'Document _id' }, collection: { type: 'string', description: 'Namespace' }, fields: { type: 'string', description: 'Field map' }, version: { type: 'number', description: 'Doc version' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'mongodb.document.get',
      name: 'Get Document',
      description: 'Fetch one Document from MongoDB Atlas by id (field-level RBAC applies).',
      requiredScopes: ['mongodb:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Document _id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'mongodb.collections_needing_indexes',
      name: 'CollectionsNeedingIndexes',
      description: 'Run collections needing indexes over Collection data in MongoDB Atlas; read-only analysis with query-time authorization.',
      requiredScopes: ['mongodb:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for MongoDB Atlas entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Collection':
      return [];
    case 'Document':
      return [];
    default:
      return [];
  }
}
