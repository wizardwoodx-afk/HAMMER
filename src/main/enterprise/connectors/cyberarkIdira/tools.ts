/**
 * SelfImpulse Enterprise Agent Platform — Connector: CyberArk (Idira)
 *
 * Governed tool definitions (ToolSetEntry) for CyberArk (Idira).
 *
 * Category: Identity & NHI
 * Machine identity security: secrets, standing privilege elimination.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for CyberArk (Idira). */
export function buildCyberarkIdiraTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'cyberarkIdira.safe.list',
      name: 'List Safe',
      description: 'List Safe records from CyberArk (Idira) with query-time field projection.',
      requiredScopes: ['cyberarkIdira:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, safeId: { type: 'string', description: 'Safe id' }, name: { type: 'string', description: 'Safe name' }, memberCount: { type: 'number', description: 'Members' }, rotationPolicyDays: { type: 'number', description: 'Rotation cadence' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'cyberarkIdira.safe.get',
      name: 'Get Safe',
      description: 'Fetch one Safe from CyberArk (Idira) by id (field-level RBAC applies).',
      requiredScopes: ['cyberarkIdira:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Safe id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'cyberarkIdira.machine_account.list',
      name: 'List MachineAccount',
      description: 'List MachineAccount records from CyberArk (Idira) with query-time field projection.',
      requiredScopes: ['cyberarkIdira:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['credentials'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, accountId: { type: 'string', description: 'Account id' }, platform: { type: 'string', description: 'Target platform' }, secretType: { type: 'string', description: 'Password/Key/Cert' }, standingPrivilege: { type: 'boolean', description: 'Has standing access' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'cyberarkIdira.machine_account.get',
      name: 'Get MachineAccount',
      description: 'Fetch one MachineAccount from CyberArk (Idira) by id (field-level RBAC applies).',
      requiredScopes: ['cyberarkIdira:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['credentials'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Account id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'cyberarkIdira.non_compliant_safes',
      name: 'NonCompliantSafes',
      description: 'Run non compliant safes over Safe data in CyberArk (Idira); read-only analysis with query-time authorization.',
      requiredScopes: ['cyberarkIdira:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'cyberarkIdira.standing_privilege_list',
      name: 'StandingPrivilegeList',
      description: 'Run standing privilege list over MachineAccount data in CyberArk (Idira); read-only analysis with query-time authorization.',
      requiredScopes: ['cyberarkIdira:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['credentials'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for CyberArk (Idira) entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Safe':
      return [];
    case 'MachineAccount':
      return ['secretType'];
    default:
      return [];
  }
}
