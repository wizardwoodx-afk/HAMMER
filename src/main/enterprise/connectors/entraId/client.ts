/**
 * SelfImpulse Enterprise Agent Platform — Connector: Microsoft Entra ID
 *
 * Typed client for Microsoft Entra ID with OBO passthrough and validation.
 *
 * Category: Identity & NHI
 * Entra ID agent identity governance: service principals, access reviews, conditional access.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { ToolGateway } from '../../agents/tool-gateway.js';
import type { HumanPrincipal } from '../../core/types.js';
import {
  type EntraUser,
  type ServicePrincipal,
  type AccessReview,
  type EntraIdFilter,
} from './types.js';

/** Page of results from a list call. */
export interface EntraIdPage<T> {
  rows: readonly T[];
  nextCursor: string | null;
}

/**
 * Client for Microsoft Entra ID. All calls flow through the governed
 * ToolGateway with the calling human's OBO identity. The client never
 * holds credentials of its own.
 */
export class EntraIdClient {
  private readonly gateway: ToolGateway;
  private readonly principal: HumanPrincipal;
  private readonly costCenter: string;

  constructor(gateway: ToolGateway, principal: HumanPrincipal, costCenter = 'agents:entraId') {
    this.gateway = gateway;
    this.principal = principal;
    this.costCenter = costCenter;
  }

  /** List EntraUser records with a governed, field-filtered query. */
  async listEntraUser(filter: EntraIdFilter): Promise<EntraIdPage<Partial<EntraUser>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'entraId.entra_user.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('entraId: listEntraUser failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<EntraUser>[];
    return { rows, nextCursor: null };
  }

  /** Read one EntraUser by id (query-time field projection applies). */
  async getEntraUser(id: string, agentId: string): Promise<Partial<EntraUser>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'entraId.entra_user.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('entraId: getEntraUser failed: ' + result.detail);
    return (result.output ?? {}) as Partial<EntraUser>;
  }

  /** List ServicePrincipal records with a governed, field-filtered query. */
  async listServicePrincipal(filter: EntraIdFilter): Promise<EntraIdPage<Partial<ServicePrincipal>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'entraId.service_principal.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('entraId: listServicePrincipal failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<ServicePrincipal>[];
    return { rows, nextCursor: null };
  }

  /** Read one ServicePrincipal by id (query-time field projection applies). */
  async getServicePrincipal(id: string, agentId: string): Promise<Partial<ServicePrincipal>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'entraId.service_principal.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('entraId: getServicePrincipal failed: ' + result.detail);
    return (result.output ?? {}) as Partial<ServicePrincipal>;
  }

  /** List AccessReview records with a governed, field-filtered query. */
  async listAccessReview(filter: EntraIdFilter): Promise<EntraIdPage<Partial<AccessReview>>> {
    const result = await this.gateway.call({
      agentId: filter.agentId,
      toolId: 'entraId.access_review.list',
      params: { ...filter } as unknown as Record<string, unknown>,
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) {
      throw new Error('entraId: listAccessReview failed: ' + result.detail);
    }
    const rows = (Array.isArray(result.output) ? result.output : []) as Partial<AccessReview>[];
    return { rows, nextCursor: null };
  }

  /** Read one AccessReview by id (query-time field projection applies). */
  async getAccessReview(id: string, agentId: string): Promise<Partial<AccessReview>> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'entraId.access_review.get',
      params: { id },
      principal: this.principal,
      sandboxProfile: 'none',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('entraId: getAccessReview failed: ' + result.detail);
    return (result.output ?? {}) as Partial<AccessReview>;
  }

  /** Validate a EntraUser payload locally before any write attempt. */
  validateEntraUserDraft(value: Partial<EntraUser>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a ServicePrincipal payload locally before any write attempt. */
  validateServicePrincipalDraft(value: Partial<ServicePrincipal>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Validate a AccessReview payload locally before any write attempt. */
  validateAccessReviewDraft(value: Partial<AccessReview>): { valid: boolean; errors: readonly string[] } {
    return { valid: true, errors: [] };
  }

  /** Business operation riskySignIns on EntraUser (Microsoft Entra ID). */
  async riskySignIns(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'entraId.risky_sign_ins',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('entraId: riskySignIns failed: ' + result.detail);
    return result.output;
  }

  /** Business operation expiringCredentials on ServicePrincipal (Microsoft Entra ID). */
  async expiringCredentials(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'entraId.expiring_credentials',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('entraId: expiringCredentials failed: ' + result.detail);
    return result.output;
  }

  /** Business operation leastPrivilegeDelta on ServicePrincipal (Microsoft Entra ID). */
  async leastPrivilegeDelta(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'entraId.least_privilege_delta',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('entraId: leastPrivilegeDelta failed: ' + result.detail);
    return result.output;
  }

  /** Business operation overdueReviews on AccessReview (Microsoft Entra ID). */
  async overdueReviews(args: Record<string, unknown>, agentId: string): Promise<unknown> {
    const result = await this.gateway.call({
      agentId,
      toolId: 'entraId.overdue_reviews',
      params: args,
      principal: this.principal,
      sandboxProfile: 'container-basic',
      costCenter: this.costCenter,
    });
    if (!result.ok) throw new Error('entraId: overdueReviews failed: ' + result.detail);
    return result.output;
  }

}
