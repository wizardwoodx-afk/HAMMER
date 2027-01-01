/**
 * SelfImpulse Enterprise Agent Platform — Connector: DocuSign
 *
 * Governed tool definitions (ToolSetEntry) for DocuSign.
 *
 * Category: HR & Legal
 * Automated contract and compliance review: envelopes, templates, signing status.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for DocuSign. */
export function buildDocusignTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'docusign.envelope.list',
      name: 'List Envelope',
      description: 'List Envelope records from DocuSign with query-time field projection.',
      requiredScopes: ['docusign:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, envelopeId: { type: 'string', description: 'Envelope id' }, templateId: { type: 'string', description: 'Template used' }, signers: { type: 'string', description: 'Signer list' }, status: { type: 'string', description: 'Sent/Delivered/Completed/Voided' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'docusign.envelope.get',
      name: 'Get Envelope',
      description: 'Fetch one Envelope from DocuSign by id (field-level RBAC applies).',
      requiredScopes: ['docusign:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Envelope id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'docusign.template.list',
      name: 'List Template',
      description: 'List Template records from DocuSign with query-time field projection.',
      requiredScopes: ['docusign:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, templateId: { type: 'string', description: 'Template id' }, name: { type: 'string', description: 'Template name' }, clauses: { type: 'string', description: 'Detected clause anchors' }, version: { type: 'string', description: 'Template version' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'docusign.template.get',
      name: 'Get Template',
      description: 'Fetch one Template from DocuSign by id (field-level RBAC applies).',
      requiredScopes: ['docusign:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Template id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'docusign.stuck_envelopes',
      name: 'StuckEnvelopes',
      description: 'Run stuck envelopes over Envelope data in DocuSign; read-only analysis with query-time authorization.',
      requiredScopes: ['docusign:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'docusign.clause_coverage',
      name: 'ClauseCoverage',
      description: 'Run clause coverage over Template data in DocuSign; read-only analysis with query-time authorization.',
      requiredScopes: ['docusign:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for DocuSign entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Envelope':
      return ['signers'];
    case 'Template':
      return [];
    default:
      return [];
  }
}
