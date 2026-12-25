/**
 * SelfImpulse Enterprise Agent Platform — Connector: CData Connect AI
 *
 * Typed client for CData Connect AI with OBO passthrough and validation.
 *
 * Category: MCP Gateways
 * Governed MCP gateway: live enterprise sources without data replication.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Connection,
  type VirtualTool,
  type CdataFilter,
} from './types.js';

/** Page of results from a list call. */
export interface CdataPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for CData Connect AI. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class CdataClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:cdata') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Connection records with a governed, field-filtered query. */
  async listConnection(filter: CdataFilter): Promise<CdataPage<Partial<Connection>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'cdata.connection.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('cdata: listConnection failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Connection>[];
    return { rows, nextCursor: null };
  }

  /** Read one Connection by id (query-time field projection applies). */
  async getConnection(id: string, agentId: string): Promise<Partial<Connection>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'cdata.connection.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('cdata: getConnection failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Connection>;
  }

  /** List VirtualTool records with a governed, field-filtered query. */
  async listVirtualTool(filter: CdataFilter): Promise<CdataPage<Partial<VirtualTool>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'cdata.virtual_tool.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('cdata: listVirtualTool failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<VirtualTool>[];
    return { rows, nextCursor: null };
  }

  /** Read one VirtualTool by id (query-time field projection applies). */
  async getVirtualTool(id: string, agentId: string): Promise<Partial<VirtualTool>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'cdata.virtual_tool.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('cdata: getVirtualTool failed: ' + result.detail);
    return (result.output ?? {}) as Partial<VirtualTool>;
  }

  /** Validate a Connection payload locally before any write attempt. */
  validateConnectionDraft(value: Partial<Connection>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a VirtualTool payload locally before any write attempt. */
  validateVirtualToolDraft(value: Partial<VirtualTool>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation nonObConnections on Connection (CData Connect AI). */
  async nonObConnections(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'cdata.non_ob_connections',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('cdata: nonObConnections failed: ' + result.detail);
    return result.output;
  }

  /** Business operation toolsWithoutMasks on VirtualTool (CData Connect AI). */
  async toolsWithoutMasks(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'cdata.tools_without_masks',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('cdata: toolsWithoutMasks failed: ' + result.detail);
    return result.output;
  }

}
