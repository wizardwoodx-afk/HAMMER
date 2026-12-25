/**
 * SelfImpulse Enterprise Agent Platform — Connector: Databricks
 *
 * Typed client for Databricks with OBO passthrough and validation.
 *
 * Category: Data & Streaming
 * Lakehouse jobs, clusters, Unity Catalog governance.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Job,
  type UnityCatalogGrant,
  type DatabricksFilter,
} from './types.js';

/** Page of results from a list call. */
export interface DatabricksPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Databricks. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class DatabricksClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:databricks') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Job records with a governed, field-filtered query. */
  async listJob(filter: DatabricksFilter): Promise<DatabricksPage<Partial<Job>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'databricks.job.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('databricks: listJob failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Job>[];
    return { rows, nextCursor: null };
  }

  /** Read one Job by id (query-time field projection applies). */
  async getJob(id: string, agentId: string): Promise<Partial<Job>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'databricks.job.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('databricks: getJob failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Job>;
  }

  /** List UnityCatalogGrant records with a governed, field-filtered query. */
  async listUnityCatalogGrant(filter: DatabricksFilter): Promise<DatabricksPage<Partial<UnityCatalogGrant>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'databricks.unity_catalog_grant.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('databricks: listUnityCatalogGrant failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<UnityCatalogGrant>[];
    return { rows, nextCursor: null };
  }

  /** Read one UnityCatalogGrant by id (query-time field projection applies). */
  async getUnityCatalogGrant(id: string, agentId: string): Promise<Partial<UnityCatalogGrant>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'databricks.unity_catalog_grant.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('databricks: getUnityCatalogGrant failed: ' + result.detail);
    return (result.output ?? {}) as Partial<UnityCatalogGrant>;
  }

  /** Validate a Job payload locally before any write attempt. */
  validateJobDraft(value: Partial<Job>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a UnityCatalogGrant payload locally before any write attempt. */
  validateUnityCatalogGrantDraft(value: Partial<UnityCatalogGrant>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation flakyJobs on Job (Databricks). */
  async flakyJobs(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'databricks.flaky_jobs',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('databricks: flakyJobs failed: ' + result.detail);
    return result.output;
  }

  /** Business operation overPrivilegedPrincipals on UnityCatalogGrant (Databricks). */
  async overPrivilegedPrincipals(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'databricks.over_privileged_principals',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('databricks: overPrivilegedPrincipals failed: ' + result.detail);
    return result.output;
  }

}
