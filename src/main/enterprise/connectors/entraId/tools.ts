/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Entra ID
 *
 * Governed tool definitions (ToolSetEntry) for Microsoft Entra ID.
 *
 * Category: Identity & NHI
 * Entra ID agent identity governance: service principals, access reviews, conditional access.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Microsoft Entra ID. */
export function buildEntraIdTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'entraId.entra_user.list',
      name: 'List EntraUser',
      description: 'List EntraUser records from Microsoft Entra ID with query-time field projection.',
      requiredScopes: ['entraId:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, objectId: { type: 'string', description: 'Object id' }, upn: { type: 'string', description: 'User principal name' }, accountEnabled: { type: 'boolean', description: 'Enabled flag' }, signInRisk: { type: 'string', description: 'Risk level' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'entraId.entra_user.get',
      name: 'Get EntraUser',
      description: 'Fetch one EntraUser from Microsoft Entra ID by id (field-level RBAC applies).',
      requiredScopes: ['entraId:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Object id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'entraId.service_principal.list',
      name: 'List ServicePrincipal',
      description: 'List ServicePrincipal records from Microsoft Entra ID with query-time field projection.',
      requiredScopes: ['entraId:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, spId: { type: 'string', description: 'Service principal id' }, displayName: { type: 'string', description: 'SP name' }, appOwnerTenantId: { type: 'string', description: 'Owning tenant' }, permissions: { type: 'string', description: 'Delegated permissions' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'entraId.service_principal.get',
      name: 'Get ServicePrincipal',
      description: 'Fetch one ServicePrincipal from Microsoft Entra ID by id (field-level RBAC applies).',
      requiredScopes: ['entraId:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Service principal id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'entraId.access_review.list',
      name: 'List AccessReview',
      description: 'List AccessReview records from Microsoft Entra ID with query-time field projection.',
      requiredScopes: ['entraId:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, reviewId: { type: 'string', description: 'Review id' }, scope: { type: 'string', description: 'Reviewed scope' }, status: { type: 'string', description: 'NotStarted/InProgress/Completed' }, reviewers: { type: 'string', description: 'Assigned reviewers' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'entraId.access_review.get',
      name: 'Get AccessReview',
      description: 'Fetch one AccessReview from Microsoft Entra ID by id (field-level RBAC applies).',
      requiredScopes: ['entraId:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Review id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'entraId.risky_sign_ins',
      name: 'RiskySignIns',
      description: 'Run risky sign ins over EntraUser data in Microsoft Entra ID; read-only analysis with query-time authorization.',
      requiredScopes: ['entraId:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'entraId.expiring_credentials',
      name: 'ExpiringCredentials',
      description: 'Run expiring credentials over ServicePrincipal data in Microsoft Entra ID; read-only analysis with query-time authorization.',
      requiredScopes: ['entraId:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'entraId.least_privilege_delta',
      name: 'LeastPrivilegeDelta',
      description: 'Run least privilege delta over ServicePrincipal data in Microsoft Entra ID; read-only analysis with query-time authorization.',
      requiredScopes: ['entraId:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'entraId.overdue_reviews',
      name: 'OverdueReviews',
      description: 'Run overdue reviews over AccessReview data in Microsoft Entra ID; read-only analysis with query-time authorization.',
      requiredScopes: ['entraId:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Microsoft Entra ID entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'EntraUser':
      return ['upn'];
    case 'ServicePrincipal':
      return ['permissions'];
    case 'AccessReview':
      return [];
    default:
      return [];
  }
}
