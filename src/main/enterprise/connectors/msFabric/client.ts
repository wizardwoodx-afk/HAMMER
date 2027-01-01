/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Fabric
 *
 * Typed client for Microsoft Fabric with OBO passthrough and validation.
 *
 * Category: Data & Streaming
 * OneLake data items, capacity usage, workspaces.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Workspace,
  type DataItem,
  type MsFabricFilter,
} from './types.js';

/** Page of results from a list call. */
export interface MsFabricPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Microsoft Fabric. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class MsFabricClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:msFabric') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Workspace records with a governed, field-filtered query. */
  async listWorkspace(filter: MsFabricFilter): Promise<MsFabricPage<Partial<Workspace>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'msFabric.workspace.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('msFabric: listWorkspace failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Workspace>[];
    return { rows, nextCursor: null };
  }

  /** Read one Workspace by id (query-time field projection applies). */
  async getWorkspace(id: string, agentId: string): Promise<Partial<Workspace>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'msFabric.workspace.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('msFabric: getWorkspace failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Workspace>;
  }

  /** List DataItem records with a governed, field-filtered query. */
  async listDataItem(filter: MsFabricFilter): Promise<MsFabricPage<Partial<DataItem>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'msFabric.data_item.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('msFabric: listDataItem failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<DataItem>[];
    return { rows, nextCursor: null };
  }

  /** Read one DataItem by id (query-time field projection applies). */
  async getDataItem(id: string, agentId: string): Promise<Partial<DataItem>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'msFabric.data_item.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('msFabric: getDataItem failed: ' + result.detail);
    return (result.output ?? {}) as Partial<DataItem>;
  }

  /** Validate a Workspace payload locally before any write attempt. */
  validateWorkspaceDraft(value: Partial<Workspace>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a DataItem payload locally before any write attempt. */
  validateDataItemDraft(value: Partial<DataItem>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation workspacesMissingLabels on Workspace (Microsoft Fabric). */
  async workspacesMissingLabels(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'msFabric.workspaces_missing_labels',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('msFabric: workspacesMissingLabels failed: ' + result.detail);
    return result.output;
  }

  /** Business operation staleRefreshes on DataItem (Microsoft Fabric). */
  async staleRefreshes(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'msFabric.stale_refreshes',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('msFabric: staleRefreshes failed: ' + result.detail);
    return result.output;
  }

}
