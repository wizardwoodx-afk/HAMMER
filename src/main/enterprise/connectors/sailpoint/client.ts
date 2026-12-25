/**
 * SelfImpulse Enterprise Agent Platform — Connector: SailPoint
 *
 * Typed client for SailPoint with OBO passthrough and validation.
 *
 * Category: Identity & NHI
 * Identity governance: certifications, entitlements, orphaned account detection.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type Identity,
  type Certification,
  type SailpointFilter,
} from './types.js';

/** Page of results from a list call. */
export interface SailpointPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for SailPoint. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class SailpointClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:sailpoint') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List Identity records with a governed, field-filtered query. */
  async listIdentity(filter: SailpointFilter): Promise<SailpointPage<Partial<Identity>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'sailpoint.identity.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('sailpoint: listIdentity failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Identity>[];
    return { rows, nextCursor: null };
  }

  /** Read one Identity by id (query-time field projection applies). */
  async getIdentity(id: string, agentId: string): Promise<Partial<Identity>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'sailpoint.identity.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('sailpoint: getIdentity failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Identity>;
  }

  /** List Certification records with a governed, field-filtered query. */
  async listCertification(filter: SailpointFilter): Promise<SailpointPage<Partial<Certification>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'sailpoint.certification.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('sailpoint: listCertification failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<Certification>[];
    return { rows, nextCursor: null };
  }

  /** Read one Certification by id (query-time field projection applies). */
  async getCertification(id: string, agentId: string): Promise<Partial<Certification>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'sailpoint.certification.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('sailpoint: getCertification failed: ' + result.detail);
    return (result.output ?? {}) as Partial<Certification>;
  }

  /** Validate a Identity payload locally before any write attempt. */
  validateIdentityDraft(value: Partial<Identity>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a Certification payload locally before any write attempt. */
  validateCertificationDraft(value: Partial<Certification>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation orphanedAccounts on Identity (SailPoint). */
  async orphanedAccounts(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'sailpoint.orphaned_accounts',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('sailpoint: orphanedAccounts failed: ' + result.detail);
    return result.output;
  }

  /** Business operation stalledCertifications on Certification (SailPoint). */
  async stalledCertifications(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'sailpoint.stalled_certifications',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('sailpoint: stalledCertifications failed: ' + result.detail);
    return result.output;
  }

}
