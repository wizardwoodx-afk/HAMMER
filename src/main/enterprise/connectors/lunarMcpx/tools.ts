/**
 * SelfImpulse Enterprise Agent Platform — Connector: Lunar.dev MCPX
 *
 * Governed tool definitions (ToolSetEntry) for Lunar.dev MCPX.
 *
 * Category: MCP Gateways
 * MCP traffic management: rate limits, quotas, abuse detection.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for Lunar.dev MCPX. */
export function buildLunarMcpxTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'lunarMcpx.traffic_policy.list',
      name: 'List TrafficPolicy',
      description: 'List TrafficPolicy records from Lunar.dev MCPX with query-time field projection.',
      requiredScopes: ['lunarMcpx:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, policyId: { type: 'string', description: 'Policy id' }, toolPattern: { type: 'string', description: 'Applies to' }, quotaPerDay: { type: 'number', description: 'Daily quota' }, burst: { type: 'number', description: 'Burst size' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'lunarMcpx.traffic_policy.get',
      name: 'Get TrafficPolicy',
      description: 'Fetch one TrafficPolicy from Lunar.dev MCPX by id (field-level RBAC applies).',
      requiredScopes: ['lunarMcpx:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Policy id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'lunarMcpx.abuse_signal.list',
      name: 'List AbuseSignal',
      description: 'List AbuseSignal records from Lunar.dev MCPX with query-time field projection.',
      requiredScopes: ['lunarMcpx:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, signalId: { type: 'string', description: 'Signal id' }, pattern: { type: 'string', description: 'Detected pattern' }, firstSeen: { type: 'string', description: 'Start' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'lunarMcpx.abuse_signal.get',
      name: 'Get AbuseSignal',
      description: 'Fetch one AbuseSignal from Lunar.dev MCPX by id (field-level RBAC applies).',
      requiredScopes: ['lunarMcpx:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Signal id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'lunarMcpx.tools_without_quota',
      name: 'ToolsWithoutQuota',
      description: 'Run tools without quota over TrafficPolicy data in Lunar.dev MCPX; read-only analysis with query-time authorization.',
      requiredScopes: ['lunarMcpx:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'lunarMcpx.repeat_offenders',
      name: 'RepeatOffenders',
      description: 'Run repeat offenders over AbuseSignal data in Lunar.dev MCPX; read-only analysis with query-time authorization.',
      requiredScopes: ['lunarMcpx:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for Lunar.dev MCPX entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'TrafficPolicy':
      return [];
    case 'AbuseSignal':
      return ['pattern'];
    default:
      return [];
  }
}
