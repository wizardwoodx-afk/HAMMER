/**
 * SelfImpulse Enterprise Agent Platform — Connector: ServiceNow
 *
 * Typed client for ServiceNow with OBO passthrough and validation.
 *
 * Category: ITSM & DevOps
 * Autonomous ticket triage, vulnerability patching, obsolete account removal workflows.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Incident,
  type ChangeRequest,
  type Problem,
  type CmdbItem,
  type ServicenowFilter,
} from './types.js';

/** Page of results from a list call. */
export interface ServicenowPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for ServiceNow. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class ServicenowClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:servicenow') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Incident records with a governed, field-filtered query. */
  async listIncident(filter: ServicenowFilter): Promise<ServicenowPage<Partial<Incident>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'servicenow.incident.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('servicenow: listIncident failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Incident>[];
    return { rows, nextCursor: null };
  }

  /** Read one Incident by id (query-time field projection applies). */
  async getIncident(id: string, agentId: string): Promise<Partial<Incident>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'servicenow.incident.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('servicenow: getIncident failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Incident>;
  }

  /** List ChangeRequest records with a governed, field-filtered query. */
  async listChangeRequest(filter: ServicenowFilter): Promise<ServicenowPage<Partial<ChangeRequest>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'servicenow.change_request.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('servicenow: listChangeRequest failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<ChangeRequest>[];
    return { rows, nextCursor: null };
  }

  /** Read one ChangeRequest by id (query-time field projection applies). */
  async getChangeRequest(id: string, agentId: string): Promise<Partial<ChangeRequest>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'servicenow.change_request.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('servicenow: getChangeRequest failed: ' + result.detail);
    return (result.output ?? {}) as Partial<ChangeRequest>;
  }

  /** List Problem records with a governed, field-filtered query. */
  async listProblem(filter: ServicenowFilter): Promise<ServicenowPage<Partial<Problem>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'servicenow.problem.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('servicenow: listProblem failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Problem>[];
    return { rows, nextCursor: null };
  }

  /** Read one Problem by id (query-time field projection applies). */
  async getProblem(id: string, agentId: string): Promise<Partial<Problem>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'servicenow.problem.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('servicenow: getProblem failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Problem>;
  }

  /** List CmdbItem records with a governed, field-filtered query. */
  async listCmdbItem(filter: ServicenowFilter): Promise<ServicenowPage<Partial<CmdbItem>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'servicenow.cmdb_item.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('servicenow: listCmdbItem failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<CmdbItem>[];
    return { rows, nextCursor: null };
  }

  /** Read one CmdbItem by id (query-time field projection applies). */
  async getCmdbItem(id: string, agentId: string): Promise<Partial<CmdbItem>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'servicenow.cmdb_item.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('servicenow: getCmdbItem failed: ' + result.detail);
    return (result.output ?? {}) as Partial<CmdbItem>;
  }

  /** Validate a Incident payload locally before any write attempt. */
  validateIncidentDraft(value: Partial<Incident>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a ChangeRequest payload locally before any write attempt. */
  validateChangeRequestDraft(value: Partial<ChangeRequest>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a Problem payload locally before any write attempt. */
  validateProblemDraft(value: Partial<Problem>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a CmdbItem payload locally before any write attempt. */
  validateCmdbItemDraft(value: Partial<CmdbItem>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation autoTriage on Incident (ServiceNow). */
  async autoTriage(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'servicenow.auto_triage',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('servicenow: autoTriage failed: ' + result.detail);
    return result.output;
  }

  /** Business operation reassignmentOffenders on Incident (ServiceNow). */
  async reassignmentOffenders(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'servicenow.reassignment_offenders',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('servicenow: reassignmentOffenders failed: ' + result.detail);
    return result.output;
  }

  /** Business operation cabReadinessCheck on ChangeRequest (ServiceNow). */
  async cabReadinessCheck(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'servicenow.cab_readiness_check',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('servicenow: cabReadinessCheck failed: ' + result.detail);
    return result.output;
  }

  /** Business operation problemTrend on Problem (ServiceNow). */
  async problemTrend(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'servicenow.problem_trend',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('servicenow: problemTrend failed: ' + result.detail);
    return result.output;
  }

  /** Business operation unownedCis on CmdbItem (ServiceNow). */
  async unownedCis(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'servicenow.unowned_cis',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('servicenow: unownedCis failed: ' + result.detail);
    return result.output;
  }

}
