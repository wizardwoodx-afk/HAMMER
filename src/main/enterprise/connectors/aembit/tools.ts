/**
 * SelfImpulse Enterprise Agent Platform — Connector: Aembit
 *
 * Governed tool definitions (ToolSetEntry) for Aembit.
 *
 * Category: Identity & NHI
 * Workload identity and access management: client-side policy enforcement for agents.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Aembit. */
export function buildAembitTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'aembit.workload.list',
      name: 'List Workload',
      description: 'List Workload records from Aembit with query-time field projection.',
      requiredScopes: ['aembit:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, workloadId: { type: 'string', description: 'Workload id' }, name: { type: 'string', description: 'Workload name' }, identityType: { type: 'string', description: 'Client/Server' }, trustPolicy: { type: 'string', description: 'Trust policy id' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'aembit.workload.get',
      name: 'Get Workload',
      description: 'Fetch one Workload from Aembit by id (field-level RBAC applies).',
      requiredScopes: ['aembit:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Workload id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'aembit.access_policy.list',
      name: 'List AccessPolicy',
      description: 'List AccessPolicy records from Aembit with query-time field projection.',
      requiredScopes: ['aembit:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, policyId: { type: 'string', description: 'Policy id' }, name: { type: 'string', description: 'Policy name' }, allowedWorkloads: { type: 'string', description: 'Client workloads' }, targetResource: { type: 'string', description: 'Protected resource' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'aembit.access_policy.get',
      name: 'Get AccessPolicy',
      description: 'Fetch one AccessPolicy from Aembit by id (field-level RBAC applies).',
      requiredScopes: ['aembit:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Policy id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'aembit.unattested_workloads',
      name: 'UnattestedWorkloads',
      description: 'Run unattested workloads over Workload data in Aembit; read-only analysis with query-time authorization.',
      requiredScopes: ['aembit:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'aembit.policies_in_monitor_mode',
      name: 'PoliciesInMonitorMode',
      description: 'Run policies in monitor mode over AccessPolicy data in Aembit; read-only analysis with query-time authorization.',
      requiredScopes: ['aembit:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Aembit entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'Workload':
      return [];
    case 'AccessPolicy':
      return ['conditions'];
    default:
      return [];
  }
}
