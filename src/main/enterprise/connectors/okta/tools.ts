/**
 * SelfImpulse Enterprise Agent Platform — Connector: Okta (incl. Okta for AI Agents)
 *
 * Governed tool definitions (ToolSetEntry) for Okta (incl. Okta for AI Agents).
 *
 * Category: Identity & NHI
 * Workforce and agent IAM: NHI governance, app assignments, device posture.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Okta (incl. Okta for AI Agents). */
export function buildOktaTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'okta.okta_user.list',
      name: 'List OktaUser',
      description: 'List OktaUser records from Okta (incl. Okta for AI Agents) with query-time field projection.',
      requiredScopes: ['okta:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, userId: { type: 'string', description: 'Okta user id' }, login: { type: 'string', description: 'Login email' }, status: { type: 'string', description: 'STAGED/ACTIVE/DEPROVISIONED' }, lastLogin: { type: 'string', description: 'Last login time' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'okta.okta_user.get',
      name: 'Get OktaUser',
      description: 'Fetch one OktaUser from Okta (incl. Okta for AI Agents) by id (field-level RBAC applies).',
      requiredScopes: ['okta:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Okta user id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'okta.app_assignment.list',
      name: 'List AppAssignment',
      description: 'List AppAssignment records from Okta (incl. Okta for AI Agents) with query-time field projection.',
      requiredScopes: ['okta:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, assignmentId: { type: 'string', description: 'Assignment id' }, appId: { type: 'string', description: 'Okta app id' }, userId: { type: 'string', description: 'Assigned user' }, scopes: { type: 'string', description: 'Granted scopes' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'okta.app_assignment.get',
      name: 'Get AppAssignment',
      description: 'Fetch one AppAssignment from Okta (incl. Okta for AI Agents) by id (field-level RBAC applies).',
      requiredScopes: ['okta:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Assignment id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'okta.agent_identity.list',
      name: 'List AgentIdentity',
      description: 'List AgentIdentity records from Okta (incl. Okta for AI Agents) with query-time field projection.',
      requiredScopes: ['okta:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii', 'credentials', 'confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, displayName: { type: 'string', description: 'Agent display name' }, ownerSubject: { type: 'string', description: 'Owning human' }, credentialType: { type: 'string', description: 'JIT/DPOP/STATIC' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'okta.agent_identity.get',
      name: 'Get AgentIdentity',
      description: 'Fetch one AgentIdentity from Okta (incl. Okta for AI Agents) by id (field-level RBAC applies).',
      requiredScopes: ['okta:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['pii', 'credentials', 'confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Okta agent identity id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'okta.users_without_mfa',
      name: 'UsersWithoutMfa',
      description: 'Run users without mfa over OktaUser data in Okta (incl. Okta for AI Agents); read-only analysis with query-time authorization.',
      requiredScopes: ['okta:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'okta.overprivileged_apps',
      name: 'OverprivilegedApps',
      description: 'Run overprivileged apps over AppAssignment data in Okta (incl. Okta for AI Agents); read-only analysis with query-time authorization.',
      requiredScopes: ['okta:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'okta.agents_with_static_keys',
      name: 'AgentsWithStaticKeys',
      description: 'Run agents with static keys over AgentIdentity data in Okta (incl. Okta for AI Agents); read-only analysis with query-time authorization.',
      requiredScopes: ['okta:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['pii', 'credentials', 'confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Okta (incl. Okta for AI Agents) entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'OktaUser':
      return ['login'];
    case 'AppAssignment':
      return ['scopes'];
    case 'AgentIdentity':
      return ['ownerSubject', 'credentialType', 'scopes'];
    default:
      return [];
  }
}
