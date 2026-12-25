/**
 * SelfImpulse Enterprise Agent Platform — Connector: SharePoint
 *
 * Governed tool definitions (ToolSetEntry) for SharePoint.
 *
 * Category: Collaboration
 * Intranet content and list workflows: sites, lists, documents.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for SharePoint. */
export function buildSharepointTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'sharepoint.site.list',
      name: 'List Site',
      description: 'List Site records from SharePoint with query-time field projection.',
      requiredScopes: ['sharepoint:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, siteId: { type: 'string', description: 'Site id' }, url: { type: 'string', description: 'Site URL' }, title: { type: 'string', description: 'Site title' }, ownerGroup: { type: 'string', description: 'Owning group' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sharepoint.site.get',
      name: 'Get Site',
      description: 'Fetch one Site from SharePoint by id (field-level RBAC applies).',
      requiredScopes: ['sharepoint:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Site id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sharepoint.list_item.list',
      name: 'List ListItem',
      description: 'List ListItem records from SharePoint with query-time field projection.',
      requiredScopes: ['sharepoint:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, itemId: { type: 'string', description: 'Item id' }, listId: { type: 'string', description: 'List id' }, title: { type: 'string', description: 'Item title' }, status: { type: 'string', description: 'List status column' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sharepoint.list_item.get',
      name: 'Get ListItem',
      description: 'Fetch one ListItem from SharePoint by id (field-level RBAC applies).',
      requiredScopes: ['sharepoint:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Item id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sharepoint.sites_without_sensitivity_labels',
      name: 'SitesWithoutSensitivityLabels',
      description: 'Run sites without sensitivity labels over Site data in SharePoint; read-only analysis with query-time authorization.',
      requiredScopes: ['sharepoint:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sharepoint.overdue_list_items',
      name: 'OverdueListItems',
      description: 'Run overdue list items over ListItem data in SharePoint; read-only analysis with query-time authorization.',
      requiredScopes: ['sharepoint:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for SharePoint entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Site':
      return [];
    case 'ListItem':
      return ['assignedTo'];
    default:
      return [];
  }
}
