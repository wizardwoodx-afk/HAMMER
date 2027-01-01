/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Fabric
 *
 * Governed tool definitions (ToolSetEntry) for Microsoft Fabric.
 *
 * Category: Data & Streaming
 * OneLake data items, capacity usage, workspaces.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Microsoft Fabric. */
export function buildMsFabricTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'msFabric.workspace.list',
      name: 'List Workspace',
      description: 'List Workspace records from Microsoft Fabric with query-time field projection.',
      requiredScopes: ['msFabric:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, workspaceId: { type: 'string', description: 'Workspace id' }, name: { type: 'string', description: 'Workspace name' }, capacityUnits: { type: 'string', description: 'Assigned capacity' }, domain: { type: 'string', description: 'Data domain' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'msFabric.workspace.get',
      name: 'Get Workspace',
      description: 'Fetch one Workspace from Microsoft Fabric by id (field-level RBAC applies).',
      requiredScopes: ['msFabric:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Workspace id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'msFabric.data_item.list',
      name: 'List DataItem',
      description: 'List DataItem records from Microsoft Fabric with query-time field projection.',
      requiredScopes: ['msFabric:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, itemId: { type: 'string', description: 'Item id' }, type: { type: 'string', description: 'Lakehouse/Warehouse/Notebook' }, workspaceId: { type: 'string', description: 'Parent workspace' }, endpoint: { type: 'string', description: 'SQL endpoint' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'msFabric.data_item.get',
      name: 'Get DataItem',
      description: 'Fetch one DataItem from Microsoft Fabric by id (field-level RBAC applies).',
      requiredScopes: ['msFabric:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Item id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'msFabric.workspaces_missing_labels',
      name: 'WorkspacesMissingLabels',
      description: 'Run workspaces missing labels over Workspace data in Microsoft Fabric; read-only analysis with query-time authorization.',
      requiredScopes: ['msFabric:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'msFabric.stale_refreshes',
      name: 'StaleRefreshes',
      description: 'Run stale refreshes over DataItem data in Microsoft Fabric; read-only analysis with query-time authorization.',
      requiredScopes: ['msFabric:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Microsoft Fabric entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Workspace':
      return [];
    case 'DataItem':
      return [];
    default:
      return [];
  }
}
