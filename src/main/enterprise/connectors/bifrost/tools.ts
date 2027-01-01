/**
 * SelfImpulse Enterprise Agent Platform — Connector: Bifrost
 *
 * Governed tool definitions (ToolSetEntry) for Bifrost.
 *
 * Category: MCP Gateways
 * High-throughput AI gateway with OBO passthrough and RBAC.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Bifrost. */
export function buildBifrostTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'bifrost.bifrost_route.list',
      name: 'List BifrostRoute',
      description: 'List BifrostRoute records from Bifrost with query-time field projection.',
      requiredScopes: ['bifrost:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, routeId: { type: 'string', description: 'Route id' }, backend: { type: 'string', description: 'Target system' }, passthroughIdentity: { type: 'boolean', description: 'OBO enforced' }, rbacProfile: { type: 'string', description: 'Attached RBAC profile' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'bifrost.bifrost_route.get',
      name: 'Get BifrostRoute',
      description: 'Fetch one BifrostRoute from Bifrost by id (field-level RBAC applies).',
      requiredScopes: ['bifrost:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Route id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'bifrost.gateway_config.list',
      name: 'List GatewayConfig',
      description: 'List GatewayConfig records from Bifrost with query-time field projection.',
      requiredScopes: ['bifrost:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, configId: { type: 'string', description: 'Config id' }, maxConcurrent: { type: 'number', description: 'Concurrency cap' }, circuitThreshold: { type: 'number', description: 'Breaker trips at' }, tlsMin: { type: 'string', description: 'Minimum TLS' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'bifrost.gateway_config.get',
      name: 'Get GatewayConfig',
      description: 'Fetch one GatewayConfig from Bifrost by id (field-level RBAC applies).',
      requiredScopes: ['bifrost:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Config id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'bifrost.routes_without_audit',
      name: 'RoutesWithoutAudit',
      description: 'Run routes without audit over BifrostRoute data in Bifrost; read-only analysis with query-time authorization.',
      requiredScopes: ['bifrost:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'bifrost.non_fips_configs',
      name: 'NonFipsConfigs',
      description: 'Run non fips configs over GatewayConfig data in Bifrost; read-only analysis with query-time authorization.',
      requiredScopes: ['bifrost:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Bifrost entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'BifrostRoute':
      return ['rbacProfile'];
    case 'GatewayConfig':
      return [];
    default:
      return [];
  }
}
