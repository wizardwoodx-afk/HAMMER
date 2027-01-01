/**
 * SelfImpulse Enterprise Agent Platform — Connector: Teradata
 *
 * Governed tool definitions (ToolSetEntry) for Teradata.
 *
 * Category: Data & Streaming
 * Enterprise data warehouse queries and workload management.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Teradata. */
export function buildTeradataTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'teradata.teradata_table.list',
      name: 'List TeradataTable',
      description: 'List TeradataTable records from Teradata with query-time field projection.',
      requiredScopes: ['teradata:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, tableId: { type: 'string', description: 'Database.table' }, rowCount: { type: 'number', description: 'Rows' }, lastStatsCollect: { type: 'string', description: 'Statistics age' }, skewFactor: { type: 'number', description: 'Distribution skew' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'teradata.teradata_table.get',
      name: 'Get TeradataTable',
      description: 'Fetch one TeradataTable from Teradata by id (field-level RBAC applies).',
      requiredScopes: ['teradata:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Database.table' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'teradata.workload_rule.list',
      name: 'List WorkloadRule',
      description: 'List WorkloadRule records from Teradata with query-time field projection.',
      requiredScopes: ['teradata:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, ruleId: { type: 'string', description: 'Rule name' }, workload: { type: 'string', description: 'Managed workload' }, throttle: { type: 'string', description: 'Throttle state' }, priority: { type: 'string', description: 'Scheduler priority' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'teradata.workload_rule.get',
      name: 'Get WorkloadRule',
      description: 'Fetch one WorkloadRule from Teradata by id (field-level RBAC applies).',
      requiredScopes: ['teradata:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Rule name' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'teradata.stale_stats',
      name: 'StaleStats',
      description: 'Run stale stats over TeradataTable data in Teradata; read-only analysis with query-time authorization.',
      requiredScopes: ['teradata:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'teradata.starved_workloads',
      name: 'StarvedWorkloads',
      description: 'Run starved workloads over WorkloadRule data in Teradata; read-only analysis with query-time authorization.',
      requiredScopes: ['teradata:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Teradata entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'TeradataTable':
      return [];
    case 'WorkloadRule':
      return [];
    default:
      return [];
  }
}
