/**
 * SelfImpulse Enterprise Agent Platform — Connector: Ping Identity
 *
 * Governed tool definitions (ToolSetEntry) for Ping Identity.
 *
 * Category: Identity & NHI
 * Ping IAM: workforce SSO, NHI token policies.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Ping Identity. */
export function buildPingIdentityTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'pingIdentity.ping_user.list',
      name: 'List PingUser',
      description: 'List PingUser records from Ping Identity with query-time field projection.',
      requiredScopes: ['pingIdentity:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, userId: { type: 'string', description: 'Ping user id' }, email: { type: 'string', description: 'Email' }, status: { type: 'string', description: 'Account status' }, population: { type: 'string', description: 'Population' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'pingIdentity.ping_user.get',
      name: 'Get PingUser',
      description: 'Fetch one PingUser from Ping Identity by id (field-level RBAC applies).',
      requiredScopes: ['pingIdentity:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Ping user id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'pingIdentity.token_policy.list',
      name: 'List TokenPolicy',
      description: 'List TokenPolicy records from Ping Identity with query-time field projection.',
      requiredScopes: ['pingIdentity:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, policyId: { type: 'string', description: 'Policy id' }, name: { type: 'string', description: 'Policy name' }, tokenLifetimeSec: { type: 'number', description: 'Token TTL' }, audiences: { type: 'string', description: 'Audiences' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'pingIdentity.token_policy.get',
      name: 'Get TokenPolicy',
      description: 'Fetch one TokenPolicy from Ping Identity by id (field-level RBAC applies).',
      requiredScopes: ['pingIdentity:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Policy id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'pingIdentity.high_risk_populations',
      name: 'HighRiskPopulations',
      description: 'Run high risk populations over PingUser data in Ping Identity; read-only analysis with query-time authorization.',
      requiredScopes: ['pingIdentity:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'pingIdentity.policies_with_long_ttl',
      name: 'PoliciesWithLongTtl',
      description: 'Run policies with long ttl over TokenPolicy data in Ping Identity; read-only analysis with query-time authorization.',
      requiredScopes: ['pingIdentity:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Ping Identity entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'PingUser':
      return ['email'];
    case 'TokenPolicy':
      return ['scopes'];
    default:
      return [];
  }
}
