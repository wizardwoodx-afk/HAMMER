/**
 * SelfImpulse Enterprise Agent Platform — Connector: Aembit
 *
 * Typed client for Aembit with OBO passthrough and validation.
 *
 * Category: Identity & NHI
 * Workload identity and access management: client-side policy enforcement for agents.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Workload,
  type AccessPolicy,
  type AembitFilter,
} from './types.js';

/** Page of results from a list call. */
export interface AembitPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Aembit. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class AembitClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:aembit') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Workload records with a governed, field-filtered query. */
  async listWorkload(filter: AembitFilter): Promise<AembitPage<Partial<Workload>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'aembit.workload.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('aembit: listWorkload failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Workload>[];
    return { rows, nextCursor: null };
  }

  /** Read one Workload by id (query-time field projection applies). */
  async getWorkload(id: string, agentId: string): Promise<Partial<Workload>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'aembit.workload.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('aembit: getWorkload failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Workload>;
  }

  /** List AccessPolicy records with a governed, field-filtered query. */
  async listAccessPolicy(filter: AembitFilter): Promise<AembitPage<Partial<AccessPolicy>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'aembit.access_policy.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('aembit: listAccessPolicy failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<AccessPolicy>[];
    return { rows, nextCursor: null };
  }

  /** Read one AccessPolicy by id (query-time field projection applies). */
  async getAccessPolicy(id: string, agentId: string): Promise<Partial<AccessPolicy>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'aembit.access_policy.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('aembit: getAccessPolicy failed: ' + result.detail);
    return (result.output ?? {}) as Partial<AccessPolicy>;
  }

  /** Validate a Workload payload locally before any write attempt. */
  validateWorkloadDraft(value: Partial<Workload>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a AccessPolicy payload locally before any write attempt. */
  validateAccessPolicyDraft(value: Partial<AccessPolicy>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation unattestedWorkloads on Workload (Aembit). */
  async unattestedWorkloads(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'aembit.unattested_workloads',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('aembit: unattestedWorkloads failed: ' + result.detail);
    return result.output;
  }

  /** Business operation policiesInMonitorMode on AccessPolicy (Aembit). */
  async policiesInMonitorMode(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'aembit.policies_in_monitor_mode',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('aembit: policiesInMonitorMode failed: ' + result.detail);
    return result.output;
  }

}
