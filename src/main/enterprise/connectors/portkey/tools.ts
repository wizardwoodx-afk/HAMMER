/**
 * SelfImpulse Enterprise Agent Platform — Connector: Portkey
 *
 * Governed tool definitions (ToolSetEntry) for Portkey.
 *
 * Category: MCP Gateways
 * AI gateway: caching, fallbacks, guardrails, per-tool observability.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Portkey. */
export function buildPortkeyTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'portkey.portkey_route.list',
      name: 'List PortkeyRoute',
      description: 'List PortkeyRoute records from Portkey with query-time field projection.',
      requiredScopes: ['portkey:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, routeId: { type: 'string', description: 'Route id' }, upstream: { type: 'string', description: 'Model or tool' }, fallbacks: { type: 'string', description: 'Ordered fallbacks' }, cacheMode: { type: 'string', description: 'Semantic/exact/off' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'portkey.portkey_route.get',
      name: 'Get PortkeyRoute',
      description: 'Fetch one PortkeyRoute from Portkey by id (field-level RBAC applies).',
      requiredScopes: ['portkey:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Route id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'portkey.cache_entry.list',
      name: 'List CacheEntry',
      description: 'List CacheEntry records from Portkey with query-time field projection.',
      requiredScopes: ['portkey:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, cacheId: { type: 'string', description: 'Entry id' }, semanticKey: { type: 'string', description: 'Semantic key' }, hits: { type: 'number', description: 'Hit count' }, savedUsd: { type: 'number', description: 'Savings' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'portkey.cache_entry.get',
      name: 'Get CacheEntry',
      description: 'Fetch one CacheEntry from Portkey by id (field-level RBAC applies).',
      requiredScopes: ['portkey:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Entry id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'portkey.routes_without_guardrails',
      name: 'RoutesWithoutGuardrails',
      description: 'Run routes without guardrails over PortkeyRoute data in Portkey; read-only analysis with query-time authorization.',
      requiredScopes: ['portkey:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'portkey.unsafe_cached_pii',
      name: 'UnsafeCachedPii',
      description: 'Run unsafe cached pii over CacheEntry data in Portkey; read-only analysis with query-time authorization.',
      requiredScopes: ['portkey:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['financial'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Portkey entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'PortkeyRoute':
      return ['guardrails'];
    case 'CacheEntry':
      return ['savedUsd'];
    default:
      return [];
  }
}
