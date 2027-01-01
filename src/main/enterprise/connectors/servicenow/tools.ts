/**
 * SelfImpulse Enterprise Agent Platform — Connector: ServiceNow
 *
 * Governed tool definitions (ToolSetEntry) for ServiceNow.
 *
 * Category: ITSM & DevOps
 * Autonomous ticket triage, vulnerability patching, obsolete account removal workflows.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for ServiceNow. */
export function buildServicenowTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'servicenow.incident.list',
      name: 'List Incident',
      description: 'List Incident records from ServiceNow with query-time field projection.',
      requiredScopes: ['servicenow:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, incidentId: { type: 'string', description: 'Incident number' }, shortDescription: { type: 'string', description: 'Summary' }, urgency: { type: 'string', description: '1/2/3 urgency' }, impact: { type: 'string', description: '1/2/3 impact' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'servicenow.incident.get',
      name: 'Get Incident',
      description: 'Fetch one Incident from ServiceNow by id (field-level RBAC applies).',
      requiredScopes: ['servicenow:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Incident number' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'servicenow.change_request.list',
      name: 'List ChangeRequest',
      description: 'List ChangeRequest records from ServiceNow with query-time field projection.',
      requiredScopes: ['servicenow:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, changeId: { type: 'string', description: 'Change number' }, title: { type: 'string', description: 'Change title' }, type: { type: 'string', description: 'Standard/Normal/Emergency' }, risk: { type: 'string', description: 'Risk score' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'servicenow.change_request.get',
      name: 'Get ChangeRequest',
      description: 'Fetch one ChangeRequest from ServiceNow by id (field-level RBAC applies).',
      requiredScopes: ['servicenow:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Change number' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'servicenow.problem.list',
      name: 'List Problem',
      description: 'List Problem records from ServiceNow with query-time field projection.',
      requiredScopes: ['servicenow:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, problemId: { type: 'string', description: 'Problem number' }, knownError: { type: 'boolean', description: 'Known error flag' }, workaround: { type: 'string', description: 'Workaround text' }, linkedIncidents: { type: 'string', description: 'Related incidents' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'servicenow.problem.get',
      name: 'Get Problem',
      description: 'Fetch one Problem from ServiceNow by id (field-level RBAC applies).',
      requiredScopes: ['servicenow:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Problem number' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'servicenow.cmdb_item.list',
      name: 'List CmdbItem',
      description: 'List CmdbItem records from ServiceNow with query-time field projection.',
      requiredScopes: ['servicenow:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, ciId: { type: 'string', description: 'CI sys id' }, name: { type: 'string', description: 'CI name' }, class: { type: 'string', description: 'CI class' }, environment: { type: 'string', description: 'Prod/Staging/Dev' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'servicenow.cmdb_item.get',
      name: 'Get CmdbItem',
      description: 'Fetch one CmdbItem from ServiceNow by id (field-level RBAC applies).',
      requiredScopes: ['servicenow:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'CI sys id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'servicenow.auto_triage',
      name: 'AutoTriage',
      description: 'Run auto triage over Incident data in ServiceNow; read-only analysis with query-time authorization.',
      requiredScopes: ['servicenow:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'servicenow.reassignment_offenders',
      name: 'ReassignmentOffenders',
      description: 'Run reassignment offenders over Incident data in ServiceNow; read-only analysis with query-time authorization.',
      requiredScopes: ['servicenow:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'servicenow.cab_readiness_check',
      name: 'CabReadinessCheck',
      description: 'Run cab readiness check over ChangeRequest data in ServiceNow; read-only analysis with query-time authorization.',
      requiredScopes: ['servicenow:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'servicenow.problem_trend',
      name: 'ProblemTrend',
      description: 'Run problem trend over Problem data in ServiceNow; read-only analysis with query-time authorization.',
      requiredScopes: ['servicenow:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'servicenow.unowned_cis',
      name: 'UnownedCis',
      description: 'Run unowned cis over CmdbItem data in ServiceNow; read-only analysis with query-time authorization.',
      requiredScopes: ['servicenow:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for ServiceNow entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Incident':
      return [];
    case 'ChangeRequest':
      return [];
    case 'Problem':
      return [];
    case 'CmdbItem':
      return [];
    default:
      return [];
  }
}
