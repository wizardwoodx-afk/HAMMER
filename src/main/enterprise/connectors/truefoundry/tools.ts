/**
 * SelfImpulse Enterprise Agent Platform — Connector: TrueFoundry
 *
 * Governed tool definitions (ToolSetEntry) for TrueFoundry.
 *
 * Category: MCP Gateways
 * Agent gateway for governed tool routing and audit trails.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for TrueFoundry. */
export function buildTruefoundryTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'truefoundry.agent_service.list',
      name: 'List AgentService',
      description: 'List AgentService records from TrueFoundry with query-time field projection.',
      requiredScopes: ['truefoundry:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['credentials', 'confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, serviceId: { type: 'string', description: 'Service id' }, name: { type: 'string', description: 'Service name' }, toolSources: { type: 'string', description: 'Connected MCP servers' }, authnMode: { type: 'string', description: 'Identity mode' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'truefoundry.agent_service.get',
      name: 'Get AgentService',
      description: 'Fetch one AgentService from TrueFoundry by id (field-level RBAC applies).',
      requiredScopes: ['truefoundry:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['credentials', 'confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Service id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'truefoundry.route_metric.list',
      name: 'List RouteMetric',
      description: 'List RouteMetric records from TrueFoundry with query-time field projection.',
      requiredScopes: ['truefoundry:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, metricId: { type: 'string', description: 'Metric id' }, toolId: { type: 'string', description: 'Tool' }, p95LatencyMs: { type: 'number', description: 'Latency' }, errorRate: { type: 'number', description: 'Failure ratio' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'truefoundry.route_metric.get',
      name: 'Get RouteMetric',
      description: 'Fetch one RouteMetric from TrueFoundry by id (field-level RBAC applies).',
      requiredScopes: ['truefoundry:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Metric id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'truefoundry.cross_tenant_services',
      name: 'CrossTenantServices',
      description: 'Run cross tenant services over AgentService data in TrueFoundry; read-only analysis with query-time authorization.',
      requiredScopes: ['truefoundry:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['credentials', 'confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'truefoundry.slos_breaching',
      name: 'SlosBreaching',
      description: 'Run slos breaching over RouteMetric data in TrueFoundry; read-only analysis with query-time authorization.',
      requiredScopes: ['truefoundry:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for TrueFoundry entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'AgentService':
      return ['authnMode', 'allowedTenants'];
    case 'RouteMetric':
      return [];
    default:
      return [];
  }
}
