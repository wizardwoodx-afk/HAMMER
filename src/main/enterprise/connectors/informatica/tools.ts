/**
 * SelfImpulse Enterprise Agent Platform — Connector: Informatica
 *
 * Governed tool definitions (ToolSetEntry) for Informatica.
 *
 * Category: Data & Streaming
 * Data integration and quality pipelines.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Informatica. */
export function buildInformaticaTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'informatica.integration_task.list',
      name: 'List IntegrationTask',
      description: 'List IntegrationTask records from Informatica with query-time field projection.',
      requiredScopes: ['informatica:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, taskId: { type: 'string', description: 'Task id' }, name: { type: 'string', description: 'Task name' }, type: { type: 'string', description: 'Mapping/DRS/SS' }, lastRunStatus: { type: 'string', description: 'Outcome' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'informatica.integration_task.get',
      name: 'Get IntegrationTask',
      description: 'Fetch one IntegrationTask from Informatica by id (field-level RBAC applies).',
      requiredScopes: ['informatica:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Task id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'informatica.data_quality_rule.list',
      name: 'List DataQualityRule',
      description: 'List DataQualityRule records from Informatica with query-time field projection.',
      requiredScopes: ['informatica:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, ruleId: { type: 'string', description: 'Rule id' }, column: { type: 'string', description: 'Guarded column' }, ruleType: { type: 'string', description: 'Pattern/Range/Referential' }, violations: { type: 'number', description: 'Failures' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'informatica.data_quality_rule.get',
      name: 'Get DataQualityRule',
      description: 'Fetch one DataQualityRule from Informatica by id (field-level RBAC applies).',
      requiredScopes: ['informatica:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Rule id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'informatica.failed_recent_runs',
      name: 'FailedRecentRuns',
      description: 'Run failed recent runs over IntegrationTask data in Informatica; read-only analysis with query-time authorization.',
      requiredScopes: ['informatica:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'informatica.columns_with_violations',
      name: 'ColumnsWithViolations',
      description: 'Run columns with violations over DataQualityRule data in Informatica; read-only analysis with query-time authorization.',
      requiredScopes: ['informatica:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Informatica entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'IntegrationTask':
      return [];
    case 'DataQualityRule':
      return [];
    default:
      return [];
  }
}
