/**
 * SelfImpulse Enterprise Agent Platform — Connector: Cakewalk (agent access governance)
 *
 * Governed tool definitions (ToolSetEntry) for Cakewalk (agent access governance).
 *
 * Category: Identity & NHI
 * Agent access governance: agent-to-app authorization policies and anomaly detection.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Cakewalk (agent access governance). */
export function buildCakewalkTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'cakewalk.agent_policy.list',
      name: 'List AgentPolicy',
      description: 'List AgentPolicy records from Cakewalk (agent access governance) with query-time field projection.',
      requiredScopes: ['cakewalk:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, policyId: { type: 'string', description: 'Policy id' }, agentName: { type: 'string', description: 'Governing agent' }, allowedActions: { type: 'string', description: 'Permitted actions' }, deniedActions: { type: 'string', description: 'Denied actions' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'cakewalk.agent_policy.get',
      name: 'Get AgentPolicy',
      description: 'Fetch one AgentPolicy from Cakewalk (agent access governance) by id (field-level RBAC applies).',
      requiredScopes: ['cakewalk:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Policy id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'cakewalk.access_event.list',
      name: 'List AccessEvent',
      description: 'List AccessEvent records from Cakewalk (agent access governance) with query-time field projection.',
      requiredScopes: ['cakewalk:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, eventId: { type: 'string', description: 'Event id' }, agentName: { type: 'string', description: 'Acting agent' }, action: { type: 'string', description: 'Action attempted' }, decision: { type: 'string', description: 'Allow/Deny' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'cakewalk.access_event.get',
      name: 'Get AccessEvent',
      description: 'Fetch one AccessEvent from Cakewalk (agent access governance) by id (field-level RBAC applies).',
      requiredScopes: ['cakewalk:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Event id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'cakewalk.policies_with_anomalies',
      name: 'PoliciesWithAnomalies',
      description: 'Run policies with anomalies over AgentPolicy data in Cakewalk (agent access governance); read-only analysis with query-time authorization.',
      requiredScopes: ['cakewalk:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'cakewalk.deny_bursts',
      name: 'DenyBursts',
      description: 'Run deny bursts over AccessEvent data in Cakewalk (agent access governance); read-only analysis with query-time authorization.',
      requiredScopes: ['cakewalk:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Cakewalk (agent access governance) entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'AgentPolicy':
      return ['allowedActions', 'deniedActions'];
    case 'AccessEvent':
      return [];
    default:
      return [];
  }
}
