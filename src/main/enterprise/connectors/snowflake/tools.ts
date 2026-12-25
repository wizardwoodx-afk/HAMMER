/**
 * SelfImpulse Enterprise Agent Platform — Connector: Snowflake
 *
 * Governed tool definitions (ToolSetEntry) for Snowflake.
 *
 * Category: Data & Streaming
 * Governed structured retrieval and analytics queries.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Snowflake. */
export function buildSnowflakeTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'snowflake.snowflake_table.list',
      name: 'List SnowflakeTable',
      description: 'List SnowflakeTable records from Snowflake with query-time field projection.',
      requiredScopes: ['snowflake:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, tableId: { type: 'string', description: 'Fully-qualified table name' }, rowCount: { type: 'number', description: 'Approximate rows' }, bytes: { type: 'number', description: 'Storage bytes' }, classificationTags: { type: 'string', description: 'Object tagging' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'snowflake.snowflake_table.get',
      name: 'Get SnowflakeTable',
      description: 'Fetch one SnowflakeTable from Snowflake by id (field-level RBAC applies).',
      requiredScopes: ['snowflake:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Fully-qualified table name' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'snowflake.query.list',
      name: 'List Query',
      description: 'List Query records from Snowflake with query-time field projection.',
      requiredScopes: ['snowflake:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, queryId: { type: 'string', description: 'Query id' }, sql: { type: 'string', description: 'SQL text' }, warehouse: { type: 'string', description: 'Compute used' }, elapsedMs: { type: 'number', description: 'Duration' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'snowflake.query.get',
      name: 'Get Query',
      description: 'Fetch one Query from Snowflake by id (field-level RBAC applies).',
      requiredScopes: ['snowflake:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Query id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'snowflake.tables_without_tags',
      name: 'TablesWithoutTags',
      description: 'Run tables without tags over SnowflakeTable data in Snowflake; read-only analysis with query-time authorization.',
      requiredScopes: ['snowflake:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'snowflake.expensive_queries',
      name: 'ExpensiveQueries',
      description: 'Run expensive queries over Query data in Snowflake; read-only analysis with query-time authorization.',
      requiredScopes: ['snowflake:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Snowflake entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'SnowflakeTable':
      return [];
    case 'Query':
      return ['creditsUsed'];
    default:
      return [];
  }
}
