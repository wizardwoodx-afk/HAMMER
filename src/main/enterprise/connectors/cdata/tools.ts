/**
 * SelfImpulse Enterprise Agent Platform — Connector: CData Connect AI
 *
 * Governed tool definitions (ToolSetEntry) for CData Connect AI.
 *
 * Category: MCP Gateways
 * Governed MCP gateway: live enterprise sources without data replication.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for CData Connect AI. */
export function buildCdataTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'cdata.connection.list',
      name: 'List Connection',
      description: 'List Connection records from CData Connect AI with query-time field projection.',
      requiredScopes: ['cdata:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['credentials', 'confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, connectionId: { type: 'string', description: 'Connection id' }, sourceKind: { type: 'string', description: 'Upstream system' }, authMode: { type: 'string', description: 'OBO/Service' }, replicatesData: { type: 'boolean', description: 'Must be false for governed' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'cdata.connection.get',
      name: 'Get Connection',
      description: 'Fetch one Connection from CData Connect AI by id (field-level RBAC applies).',
      requiredScopes: ['cdata:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['credentials', 'confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Connection id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'cdata.virtual_tool.list',
      name: 'List VirtualTool',
      description: 'List VirtualTool records from CData Connect AI with query-time field projection.',
      requiredScopes: ['cdata:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, toolId: { type: 'string', description: 'Virtual tool id' }, connectionId: { type: 'string', description: 'Backing connection' }, sql: { type: 'string', description: 'Underlying query' }, rowLimit: { type: 'number', description: 'Max rows' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'cdata.virtual_tool.get',
      name: 'Get VirtualTool',
      description: 'Fetch one VirtualTool from CData Connect AI by id (field-level RBAC applies).',
      requiredScopes: ['cdata:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Virtual tool id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'cdata.non_ob_connections',
      name: 'NonObConnections',
      description: 'Run non ob connections over Connection data in CData Connect AI; read-only analysis with query-time authorization.',
      requiredScopes: ['cdata:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['credentials', 'confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'cdata.tools_without_masks',
      name: 'ToolsWithoutMasks',
      description: 'Run tools without masks over VirtualTool data in CData Connect AI; read-only analysis with query-time authorization.',
      requiredScopes: ['cdata:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for CData Connect AI entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Connection':
      return ['authMode', 'scope'];
    case 'VirtualTool':
      return [];
    default:
      return [];
  }
}
