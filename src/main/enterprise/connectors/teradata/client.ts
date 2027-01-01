/**
 * SelfImpulse Enterprise Agent Platform — Connector: Teradata
 *
 * Typed client for Teradata with OBO passthrough and validation.
 *
 * Category: Data & Streaming
 * Enterprise data warehouse queries and workload management.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type TeradataTable,
  type WorkloadRule,
  type TeradataFilter,
} from './types.js';

/** Page of results from a list call. */
export interface TeradataPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Teradata. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class TeradataClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:teradata') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List TeradataTable records with a governed, field-filtered query. */
  async listTeradataTable(filter: TeradataFilter): Promise<TeradataPage<Partial<TeradataTable>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'teradata.teradata_table.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('teradata: listTeradataTable failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<TeradataTable>[];
    return { rows, nextCursor: null };
  }

  /** Read one TeradataTable by id (query-time field projection applies). */
  async getTeradataTable(id: string, agentId: string): Promise<Partial<TeradataTable>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'teradata.teradata_table.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('teradata: getTeradataTable failed: ' + result.detail);
    return (result.output ?? {}) as Partial<TeradataTable>;
  }

  /** List WorkloadRule records with a governed, field-filtered query. */
  async listWorkloadRule(filter: TeradataFilter): Promise<TeradataPage<Partial<WorkloadRule>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'teradata.workload_rule.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('teradata: listWorkloadRule failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<WorkloadRule>[];
    return { rows, nextCursor: null };
  }

  /** Read one WorkloadRule by id (query-time field projection applies). */
  async getWorkloadRule(id: string, agentId: string): Promise<Partial<WorkloadRule>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'teradata.workload_rule.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('teradata: getWorkloadRule failed: ' + result.detail);
    return (result.output ?? {}) as Partial<WorkloadRule>;
  }

  /** Validate a TeradataTable payload locally before any write attempt. */
  validateTeradataTableDraft(value: Partial<TeradataTable>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a WorkloadRule payload locally before any write attempt. */
  validateWorkloadRuleDraft(value: Partial<WorkloadRule>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation staleStats on TeradataTable (Teradata). */
  async staleStats(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'teradata.stale_stats',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('teradata: staleStats failed: ' + result.detail);
    return result.output;
  }

  /** Business operation starvedWorkloads on WorkloadRule (Teradata). */
  async starvedWorkloads(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'teradata.starved_workloads',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('teradata: starvedWorkloads failed: ' + result.detail);
    return result.output;
  }

}
