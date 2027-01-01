/**
 * SelfImpulse Enterprise Agent Platform — Connector: One Identity
 *
 * Governed tool definitions (ToolSetEntry) for One Identity.
 *
 * Category: Identity & NHI
 * IGA: access requests, birthright provisioning, recertification.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for One Identity. */
export function buildOneIdentityTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'oneIdentity.access_request.list',
      name: 'List AccessRequest',
      description: 'List AccessRequest records from One Identity with query-time field projection.',
      requiredScopes: ['oneIdentity:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii', 'confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, requestId: { type: 'string', description: 'Request id' }, requester: { type: 'string', description: 'Requester' }, targetIdentity: { type: 'string', description: 'Beneficiary' }, entitlements: { type: 'string', description: 'Requested entitlements' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'oneIdentity.access_request.get',
      name: 'Get AccessRequest',
      description: 'Fetch one AccessRequest from One Identity by id (field-level RBAC applies).',
      requiredScopes: ['oneIdentity:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii', 'confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Request id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'oneIdentity.birthright_role.list',
      name: 'List BirthrightRole',
      description: 'List BirthrightRole records from One Identity with query-time field projection.',
      requiredScopes: ['oneIdentity:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, roleId: { type: 'string', description: 'Role id' }, name: { type: 'string', description: 'Role name' }, entitlements: { type: 'string', description: 'Included entitlements' }, assigneeCount: { type: 'number', description: 'Members' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'oneIdentity.birthright_role.get',
      name: 'Get BirthrightRole',
      description: 'Fetch one BirthrightRole from One Identity by id (field-level RBAC applies).',
      requiredScopes: ['oneIdentity:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Role id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'oneIdentity.pending_high_risk_requests',
      name: 'PendingHighRiskRequests',
      description: 'Run pending high risk requests over AccessRequest data in One Identity; read-only analysis with query-time authorization.',
      requiredScopes: ['oneIdentity:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii', 'confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'oneIdentity.unreviewed_roles',
      name: 'UnreviewedRoles',
      description: 'Run unreviewed roles over BirthrightRole data in One Identity; read-only analysis with query-time authorization.',
      requiredScopes: ['oneIdentity:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for One Identity entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'AccessRequest':
      return ['requester', 'targetIdentity', 'entitlements'];
    case 'BirthrightRole':
      return ['entitlements'];
    default:
      return [];
  }
}
