/**
 * SelfImpulse Enterprise Agent Platform — Connector: Jira
 *
 * Governed tool definitions (ToolSetEntry) for Jira.
 *
 * Category: ITSM & DevOps
 * Engineering work management: sprint analysis, vulnerability tickets, release tracking.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Jira. */
export function buildJiraTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'jira.issue.list',
      name: 'List Issue',
      description: 'List Issue records from Jira with query-time field projection.',
      requiredScopes: ['jira:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, issueKey: { type: 'string', description: 'Issue key (PROJ-123)' }, summary: { type: 'string', description: 'Issue summary' }, issueType: { type: 'string', description: 'Bug/Story/Task/Epic' }, status: { type: 'string', description: 'Workflow status' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'jira.issue.get',
      name: 'Get Issue',
      description: 'Fetch one Issue from Jira by id (field-level RBAC applies).',
      requiredScopes: ['jira:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Issue key (PROJ-123)' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'jira.sprint.list',
      name: 'List Sprint',
      description: 'List Sprint records from Jira with query-time field projection.',
      requiredScopes: ['jira:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, sprintId: { type: 'string', description: 'Sprint id' }, name: { type: 'string', description: 'Sprint name' }, startDate: { type: 'string', description: 'Start' }, endDate: { type: 'string', description: 'Planned end' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'jira.sprint.get',
      name: 'Get Sprint',
      description: 'Fetch one Sprint from Jira by id (field-level RBAC applies).',
      requiredScopes: ['jira:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Sprint id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'jira.security_sla_report',
      name: 'SecuritySlaReport',
      description: 'Run security sla report over Issue data in Jira; read-only analysis with query-time authorization.',
      requiredScopes: ['jira:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'jira.unassigned_backlog',
      name: 'UnassignedBacklog',
      description: 'Run unassigned backlog over Issue data in Jira; read-only analysis with query-time authorization.',
      requiredScopes: ['jira:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'jira.carryover_analysis',
      name: 'CarryoverAnalysis',
      description: 'Run carryover analysis over Sprint data in Jira; read-only analysis with query-time authorization.',
      requiredScopes: ['jira:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Jira entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Issue':
      return ['assignee'];
    case 'Sprint':
      return [];
    default:
      return [];
  }
}
