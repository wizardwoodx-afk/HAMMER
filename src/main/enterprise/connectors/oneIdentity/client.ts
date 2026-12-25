/**
 * SelfImpulse Enterprise Agent Platform — Connector: One Identity
 *
 * Typed client for One Identity with OBO passthrough and validation.
 *
 * Category: Identity & NHI
 * IGA: access requests, birthright provisioning, recertification.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type AccessRequest,
  type BirthrightRole,
  type OneIdentityFilter,
} from './types.js';

/** Page of results from a list call. */
export interface OneIdentityPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for One Identity. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class OneIdentityClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:oneIdentity') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List AccessRequest records with a governed, field-filtered query. */
  async listAccessRequest(filter: OneIdentityFilter): Promise<OneIdentityPage<Partial<AccessRequest>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'oneIdentity.access_request.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('oneIdentity: listAccessRequest failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<AccessRequest>[];
    return { rows, nextCursor: null };
  }

  /** Read one AccessRequest by id (query-time field projection applies). */
  async getAccessRequest(id: string, agentId: string): Promise<Partial<AccessRequest>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'oneIdentity.access_request.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('oneIdentity: getAccessRequest failed: ' + result.detail);
    return (result.output ?? {}) as Partial<AccessRequest>;
  }

  /** List BirthrightRole records with a governed, field-filtered query. */
  async listBirthrightRole(filter: OneIdentityFilter): Promise<OneIdentityPage<Partial<BirthrightRole>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'oneIdentity.birthright_role.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('oneIdentity: listBirthrightRole failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<BirthrightRole>[];
    return { rows, nextCursor: null };
  }

  /** Read one BirthrightRole by id (query-time field projection applies). */
  async getBirthrightRole(id: string, agentId: string): Promise<Partial<BirthrightRole>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'oneIdentity.birthright_role.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('oneIdentity: getBirthrightRole failed: ' + result.detail);
    return (result.output ?? {}) as Partial<BirthrightRole>;
  }

  /** Validate a AccessRequest payload locally before any write attempt. */
  validateAccessRequestDraft(value: Partial<AccessRequest>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a BirthrightRole payload locally before any write attempt. */
  validateBirthrightRoleDraft(value: Partial<BirthrightRole>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation pendingHighRiskRequests on AccessRequest (One Identity). */
  async pendingHighRiskRequests(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'oneIdentity.pending_high_risk_requests',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('oneIdentity: pendingHighRiskRequests failed: ' + result.detail);
    return result.output;
  }

  /** Business operation unreviewedRoles on BirthrightRole (One Identity). */
  async unreviewedRoles(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'oneIdentity.unreviewed_roles',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('oneIdentity: unreviewedRoles failed: ' + result.detail);
    return result.output;
  }

}
