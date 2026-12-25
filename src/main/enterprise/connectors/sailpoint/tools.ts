/**
 * SelfImpulse Enterprise Agent Platform — Connector: SailPoint
 *
 * Governed tool definitions (ToolSetEntry) for SailPoint.
 *
 * Category: Identity & NHI
 * Identity governance: certifications, entitlements, orphaned account detection.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for SailPoint. */
export function buildSailpointTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'sailpoint.identity.list',
      name: 'List Identity',
      description: 'List Identity records from SailPoint with query-time field projection.',
      requiredScopes: ['sailpoint:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, identityId: { type: 'string', description: 'Identity id' }, displayName: { type: 'string', description: 'Display name' }, correlated: { type: 'boolean', description: 'Correlated to worker' }, entitlementCount: { type: 'number', description: 'Entitlements' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sailpoint.identity.get',
      name: 'Get Identity',
      description: 'Fetch one Identity from SailPoint by id (field-level RBAC applies).',
      requiredScopes: ['sailpoint:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Identity id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sailpoint.certification.list',
      name: 'List Certification',
      description: 'List Certification records from SailPoint with query-time field projection.',
      requiredScopes: ['sailpoint:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, certId: { type: 'string', description: 'Certification id' }, campaign: { type: 'string', description: 'Campaign name' }, phase: { type: 'string', description: 'Phase' }, itemsTotal: { type: 'number', description: 'Item count' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sailpoint.certification.get',
      name: 'Get Certification',
      description: 'Fetch one Certification from SailPoint by id (field-level RBAC applies).',
      requiredScopes: ['sailpoint:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Certification id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sailpoint.orphaned_accounts',
      name: 'OrphanedAccounts',
      description: 'Run orphaned accounts over Identity data in SailPoint; read-only analysis with query-time authorization.',
      requiredScopes: ['sailpoint:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'sailpoint.stalled_certifications',
      name: 'StalledCertifications',
      description: 'Run stalled certifications over Certification data in SailPoint; read-only analysis with query-time authorization.',
      requiredScopes: ['sailpoint:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for SailPoint entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Identity':
      return ['displayName', 'manager'];
    case 'Certification':
      return [];
    default:
      return [];
  }
}
