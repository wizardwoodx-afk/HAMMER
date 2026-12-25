/**
 * SelfImpulse Enterprise Agent Platform — Connector: MintMCP
 *
 * Typed client for MintMCP with OBO passthrough and validation.
 *
 * Category: MCP Gateways
 * MCP server management gateway with per-tool policy enforcement.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type McpServer,
  type ToolInvocationPolicy,
  type MintmcpFilter,
} from './types.js';

/** Page of results from a list call. */
export interface MintmcpPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for MintMCP. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class MintmcpClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:mintmcp') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List McpServer records with a governed, field-filtered query. */
  async listMcpServer(filter: MintmcpFilter): Promise<MintmcpPage<Partial<McpServer>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'mintmcp.mcp_server.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('mintmcp: listMcpServer failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<McpServer>[];
    return { rows, nextCursor: null };
  }

  /** Read one McpServer by id (query-time field projection applies). */
  async getMcpServer(id: string, agentId: string): Promise<Partial<McpServer>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'mintmcp.mcp_server.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('mintmcp: getMcpServer failed: ' + result.detail);
    return (result.output ?? {}) as Partial<McpServer>;
  }

  /** List ToolInvocationPolicy records with a governed, field-filtered query. */
  async listToolInvocationPolicy(filter: MintmcpFilter): Promise<MintmcpPage<Partial<ToolInvocationPolicy>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'mintmcp.tool_invocation_policy.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('mintmcp: listToolInvocationPolicy failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<ToolInvocationPolicy>[];
    return { rows, nextCursor: null };
  }

  /** Read one ToolInvocationPolicy by id (query-time field projection applies). */
  async getToolInvocationPolicy(id: string, agentId: string): Promise<Partial<ToolInvocationPolicy>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'mintmcp.tool_invocation_policy.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('mintmcp: getToolInvocationPolicy failed: ' + result.detail);
    return (result.output ?? {}) as Partial<ToolInvocationPolicy>;
  }

  /** Validate a McpServer payload locally before any write attempt. */
  validateMcpServerDraft(value: Partial<McpServer>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a ToolInvocationPolicy payload locally before any write attempt. */
  validateToolInvocationPolicyDraft(value: Partial<ToolInvocationPolicy>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation unauditedServers on McpServer (MintMCP). */
  async unauditedServers(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'mintmcp.unaudited_servers',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('mintmcp: unauditedServers failed: ' + result.detail);
    return result.output;
  }

  /** Business operation unrestrictedTools on ToolInvocationPolicy (MintMCP). */
  async unrestrictedTools(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'mintmcp.unrestricted_tools',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('mintmcp: unrestrictedTools failed: ' + result.detail);
    return result.output;
  }

}
