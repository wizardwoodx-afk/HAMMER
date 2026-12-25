/**
 * SelfImpulse Enterprise Agent Platform — Connector: MintMCP
 *
 * Governed tool definitions (ToolSetEntry) for MintMCP.
 *
 * Category: MCP Gateways
 * MCP server management gateway with per-tool policy enforcement.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolSetEntry } from '../../core/types.js';

/** Build the governed tool set for MintMCP. */
export function buildMintmcpTools(): readonly ToolSetEntry[] {
  const tools: ToolSetEntry[] = [
    {
      toolId: 'mintmcp.mcp_server.list',
      name: 'List McpServer',
      description: 'List McpServer records from MintMCP with query-time field projection.',
      requiredScopes: ['mintmcp:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, serverId: { type: 'string', description: 'Server id' }, name: { type: 'string', description: 'Server name' }, transport: { type: 'string', description: 'stdio/http/sse' }, toolCount: { type: 'number', description: 'Exposed tools' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'mintmcp.mcp_server.get',
      name: 'Get McpServer',
      description: 'Fetch one McpServer from MintMCP by id (field-level RBAC applies).',
      requiredScopes: ['mintmcp:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Server id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'mintmcp.tool_invocation_policy.list',
      name: 'List ToolInvocationPolicy',
      description: 'List ToolInvocationPolicy records from MintMCP with query-time field projection.',
      requiredScopes: ['mintmcp:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, limit: { type: 'number', description: 'Maximum rows (1-500)' }, cursor: { type: 'string', description: 'Pagination cursor' }, policyId: { type: 'string', description: 'Policy id' }, toolPattern: { type: 'string', description: 'Tool glob' }, ratePerMinute: { type: 'number', description: 'Rate cap' }, approvalTier: { type: 'string', description: 'Required tier' } }, required: ['agentId', 'limit'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'mintmcp.tool_invocation_policy.get',
      name: 'Get ToolInvocationPolicy',
      description: 'Fetch one ToolInvocationPolicy from MintMCP by id (field-level RBAC applies).',
      requiredScopes: ['mintmcp:read'],
      riskTier: 'low',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, id: { type: 'string', description: 'Policy id' } }, required: ['agentId', 'id'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'mintmcp.unaudited_servers',
      name: 'UnauditedServers',
      description: 'Run unaudited servers over McpServer data in MintMCP; read-only analysis with query-time authorization.',
      requiredScopes: ['mintmcp:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['confidential'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
    {
      toolId: 'mintmcp.unrestricted_tools',
      name: 'UnrestrictedTools',
      description: 'Run unrestricted tools over ToolInvocationPolicy data in MintMCP; read-only analysis with query-time authorization.',
      requiredScopes: ['mintmcp:analyze'],
      riskTier: 'medium',
      readOnly: true,
      emitsDataClasses: ['internal'],
      inputSchema: { type: 'object', properties: { agentId: { type: 'string', description: 'Calling agent NHI' }, query: { type: 'string', description: 'Analysis parameters as JSON' } }, required: ['agentId', 'query'] },
      sideEffect: { kind: 'none', reversible: false },
    },
  ];
  return tools;
}

/** Field names carrying regulated data for MintMCP entities. */
export function sensitiveFieldNames(entityName: string): readonly string[] {
  switch (entityName) {
    case 'McpServer':
      return ['requiresApproval'];
    case 'ToolInvocationPolicy':
      return [];
    default:
      return [];
  }
}
